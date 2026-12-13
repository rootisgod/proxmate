"""On-demand home-lab checks. No guest logins, arbitrary endpoints or automatic repairs."""
from collections import Counter
import ipaddress
import math
from threading import BoundedSemaphore
import time

from cryptography.fernet import InvalidToken
from flask import jsonify, request

import activity
import backup_coverage
import diagnostics
import management
import network_map
import operations
import vm_snapshots


DAY=86400
WEEK=7*DAY
PRIORITY=('urgent','review','unknown','info')


def issue(section,level,title,detail,**destination):
    return dict(category=section,level=level,title=title,detail=detail,**destination)


def on_vm(vm,tab):
    return dict(node=vm['node'],vmid=vm['vmid'],name=vm['name'],tab=tab)


def capacity(resources):
    stores={}
    for row in resources:
        if row.get('type')!='storage' or not row.get('storage'):
            continue
        key=('shared' if row.get('shared') else row.get('node'),row['storage'])
        total,used=row.get('maxdisk'),row.get('disk')
        if (row.get('status') not in ('available','online') or
                not all(type(x) in (int,float) and math.isfinite(x) and x>=0 for x in (used,total)) or not total):
            continue
        item=dict(node=row['node'],storage=row['storage'],used=used,total=total,shared=bool(row.get('shared')),
                  percent=round(100*used/total,1))
        if key not in stores or item['percent']>stores[key]['percent']:
            stores[key]=item
    return sorted(stores.values(),key=lambda s:(-s['percent'],s['node'],s['storage']))


def storage_checks(stores):
    if not stores:
        yield issue('storage','unknown','No capacity data available','Check storage visibility and node status.',view='overview')
    for store in stores:
        pct=store['percent']
        if pct>=85:
            yield issue('storage','urgent' if pct>=95 else 'review',store['storage']+f' is {pct:g}% full',
                        'Check available space before building, snapshotting or expanding a VM.',
                        node=store['node'],view='overview')


def backup_checks(coverage, now):
    for node in coverage['nodes']:
        if node['status']=='complete':
            continue
        label='No backup storage configured' if node['status']=='unconfigured' else 'Incomplete backup visibility'
        skipped=[s['storage']+' ('+s['status']+')' for s in node['stores'] if s['status']!='checked']
        if skipped:
            detail='Could not check '+', '.join(skipped)+'. Other archives may exist.'
        elif node['status']=='unconfigured':
            detail='No enabled backup stores are visible to this account.'
        else:
            detail='Check node availability and backup storage permissions.'
        yield issue('backups','unknown',label,detail,
                    node=node['node'],view='machines')
    for vm in coverage['machines']:
        latest=vm['latest']
        if vm['status']=='missing':
            yield issue('backups','review','No backup found','No visible archive matches this VM ID. Check other backup locations.',
                        **on_vm(vm,'backups'))
        elif latest and latest['ctime']<=now-WEEK:
            days=int((now-latest['ctime'])/DAY)
            yield issue('backups','review',f'Latest visible backup is {days} days old',
                        'Check the archive on '+latest['storage']+' and confirm it belongs to this machine.',
                        **on_vm(vm,'backups'))


def network_checks(report):
    for warning in report['warnings']:
        yield issue('network','unknown','Network details incomplete',warning['detail'],node=warning['node'],view='topology')
    for conflict in report['conflicts']:
        peers=', '.join(p['name']+(f" (VM {p['vmid']})" if 'vmid' in p else '') for p in conflict['peers'])
        vlan='VLAN '+conflict['vlan'] if conflict['vlan'] else 'untagged'
        yield issue('network','urgent' if conflict['kind']=='ip' else 'review',
                    'Duplicate '+conflict['kind'].upper()+' · '+conflict['value'],
                    conflict['bridge']+' · '+vlan+' · '+peers,node=conflict['node'],view='topology')
    for bridge in report['bridges']:
        if bridge['active'] is False:
            yield issue('network','review',bridge['bridge']+' is down','Check the attached network adapters.',
                        node=bridge['node'],view='topology')


def access_checks(vm, details, binding):
    if vm['status']!='running':
        return
    if vm['networks'] and not any(p['connected'] for p in vm['networks']):
        yield issue('network','review','Every adapter is disconnected','Check whether this guest should be isolated.',
                    **on_vm(vm,'network'))
    if vm['agent']=='disabled':
        yield issue('access','review','Guest agent disabled','Enable the QEMU Guest Agent for guest addresses and setup checks.',
                    **on_vm(vm,'overview'))
    elif vm['agent']=='unavailable':
        yield issue('access','unknown','Guest agent did not respond','The agent may be starting or the account may lack access. Check the console.',
                    **on_vm(vm,'overview'))
    elif vm['agent']=='responding':
        addresses={ip for port in vm['networks'] for ip in port['addresses']} | set(vm['other_addresses'])
        if not addresses:
            yield issue('access','review','No guest IP reported','Check the network adapter, VLAN and DHCP before connecting.',
                        **on_vm(vm,'network'))
        elif binding and details['identity'] and binding.get('machine_identity')==details['identity']:
            try:
                host=str(ipaddress.ip_address(binding.get('host')))
            except ValueError:
                return  # Do not resolve saved DNS names or contact guest services here.
            if host not in addresses:
                yield issue('access','review','Saved IP no longer reported','Verify the current guest address before running scripts.',
                            **on_vm(vm,'overview'))


def guest_checks(vm, details, bindings, expiring, now):
    if not details:
        if vm['config_status']=='unavailable':
            yield issue('access','unknown','VM configuration unavailable','Could not check its adapters, agent or disks.',
                        **on_vm(vm,'overview'))
        return
    yield from access_checks(vm,details,bindings.get(management.target_id(vm)))
    drives=details['drives']
    loose=[d['slot'] for d in drives if d['kind']=='unused']
    if loose:
        yield issue('storage','review','Detached disk on storage',', '.join(loose)+'. Check its contents and backups before cleanup.',
                    **on_vm(vm,'hardware'))
    if vm['status']=='stopped':
        disks=[d for d in drives if d['kind']=='disk']
        provisioned=sum(d['size'] or 0 for d in disks)
        if disks:
            title=(f'{provisioned/1024**3:g} GiB configured on a stopped VM' if all(d['size'] for d in disks)
                   else 'Stopped VM with attached disks')
            yield issue('storage','info',title,'Actual storage use may differ. Keep it if the machine is still needed.',
                        **on_vm(vm,'hardware'))
    if details['snapshots'] is None:
        yield issue('snapshots','unknown','Snapshot list unavailable','Check storage and permissions before using a restore point.',
                    **on_vm(vm,'snapshots'))
        return
    old=[snap for snap in details['snapshots'] if snap['name']!='current' and not snap.get('snapstate')
         and type(snap.get('snaptime')) in (float,int) and 0<snap['snaptime']<=now-WEEK
         and (vm_snapshots.scope(vm,vm_snapshots.identity(snap)),details['identity']) not in expiring]
    if old:
        oldest=min(old,key=lambda s:s['snaptime'])
        days=int((now-oldest['snaptime'])/DAY)
        yield issue('snapshots','review',str(len(old))+' snapshot'+('s' if len(old)>1 else '')+' at least a week old',
                    f"Oldest is {oldest['name']} ({days} days). Check lab checkpoints before removing it.",**on_vm(vm,'snapshots'))


def timer_checks(timers, now):
    for timer in timers:
        temporary=timer['scope'].startswith('temporary/')
        if timer['enabled'] and temporary and timer['payload']['operation']=='delete':
            due=timer['due']
            yield issue('machines','urgent' if due-now<DAY else 'review','Temporary VM deletion scheduled',
                        timer['label']+'. Choose Keep VM in Schedules before it queues.',view='schedules',due=due)
        elif timer['enabled'] and timer['scope'].endswith('/expire-lab'):
            due=timer['due']
            yield issue('labs','urgent' if due-now<DAY else 'review','Lab deletion scheduled',
                        timer['label']+'. Cancel before it queues to keep these machines.',view='schedules',due=due)
        elif not timer['enabled'] and now-WEEK<=timer['due']<=now and str(timer.get('outcome','')).startswith('Missed'):
            section='machines' if temporary else 'labs' if timer['scope'].startswith('lab/') else 'snapshots'
            yield issue(section,'review','Missed maintenance window',
                        timer['label']+'. Check current state before scheduling again.',view='schedules')


def recent_failures(manager, server_id, now):
    with manager.db() as con:
        rows=activity.read_rows(con,activity.ATTENTION,None)
    for row in rows[:activity.PAGE_SIZE]:
        if row['updated']<now-WEEK:
            continue
        try:
            payload=manager.decode(row['payload'])
            if payload.get('server_id')!=server_id:
                continue
            job=activity.summary(row,lambda _:payload)
            target=job['target']
            label=target.get('name') or target.get('filename') or ''
            yield issue('jobs','review',job['display_name']+' · '+row['status'],
                        (str(label)+' · ' if label else '')+'Check the job log before retrying.',
                        job_id=job['id'],updated=job['updated'])
        except (InvalidToken,ValueError,AttributeError,KeyError,TypeError) as exc:
            diagnostics.event('health.job_unavailable',**diagnostics.failure(exc))


def assess(manager, server_id, now, resources, report, details, coverage):
    stores=capacity(resources)
    timers=[t for t in manager.all('maintenance-timers') if t['server_id']==server_id]
    expiring={(t['scope'],owner['machine']) for t in timers if (owner:=vm_snapshots.expiry_target(t,server_id))}
    bindings={b['id']:b for b in manager.all('connections')}
    issues=[*storage_checks(stores),*network_checks(report),*backup_checks(coverage,now),*timer_checks(timers,now)]
    for vm in report['machines']:
        issues.extend(guest_checks(vm,details.get(management.target_id(vm)),bindings,expiring,now))
    issues.extend(recent_failures(manager,server_id,now))
    issues.sort(key=lambda item:(PRIORITY.index(item['level']),item['category'],item.get('node',''),item.get('vmid',0)))
    counts=Counter(item['level'] for item in issues)
    return dict(findings=issues,storage=stores,counts={level:counts[level] for level in PRIORITY},
                coverage=dict(server_id=server_id,**coverage),
                backups=dict(Counter(vm['status'] for vm in coverage['machines'])))


def register(app, manager):
    scans=BoundedSemaphore(2)

    @app.post('/api/simple/topology')
    @app.post('/api/simple/maintenance')
    def lab_insights():
        if request.get_json()!={}:
            raise ValueError('Supply an empty JSON object. These checks read only the selected server.')
        if not scans.acquire(blocking=False):
            return jsonify(error='Two inventory checks are already running. Try again shortly.'),429
        try:
            server_id=operations.connection_provider.current()['id']
            health=request.path.endswith('/maintenance')
            with operations.proxmox_session() as client:
                resources=client.resources()
                report,details=network_map.collect(client,resources,health=health)
                if health:
                    backups=backup_coverage.coverage(client,resources)
            now=time.time()
            if health:
                report.update(assess(manager,server_id,now,resources,report,details,backups))
            return jsonify(server_id=server_id,checked_at=now,**report)
        except backup_coverage.READ_ERRORS as exc:
            diagnostics.event('inventory.check_unavailable',**diagnostics.failure(exc))
            return jsonify(error='Could not read the selected server. Refresh the inventory or check server access.'),502
        finally:
            scans.release()
