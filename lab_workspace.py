"""Live, read-only destinations for the machines in a recorded deployment."""
import ipaddress
import time
from urllib.parse import urlencode

import requests

import diagnostics
import lab_checks
import lab_inspection
import lab_membership
import lab_office
import machine
import management
import operations
from vm_config import configured_platform, reviewed_target_identity


def practice_company(manager, run):
    """Only public values from the original, approved directory step. The pack may have changed."""
    for role in run['machines']:
        if 'directory' not in lab_checks.services(role) or role['mode']!='create':
            continue
        with manager.db() as con:
            row=con.execute("""SELECT j.payload FROM jobs j JOIN lab_jobs l ON l.job_id=j.id
                               WHERE j.id=? AND j.action='simple' AND l.run_id=?""",
                            (role['job_id'],run['id'])).fetchone()
        if not row:
            continue
        job=manager.decode(row['payload'])
        if job.get('server_id')!=run['server_id'] or job.get('lab_run_id')!=run['id']:
            continue
        for step in job['plan']['tasks']:
            item=step['item']
            info=item.get('office')
            if item.get('id')==lab_office.DIRECTORY and info and info['ComputerName']==role['name']:
                return dict(company=info['Company'],employees=info['Employees'],domain=info['DomainName'],
                            files=info.get('FilesHost',''),controller=role['key'])


def address(client, role, live):
    """Do not pick a tunnel, unassociated interface or one of several possible addresses."""
    try:
        entries=machine.guest_addresses(client,role,live.config)
        addresses={ipaddress.IPv4Address(e['host']) for e in entries if e.get('vm_nic') and ':' not in e['host']}
    except (RuntimeError, requests.RequestException, ValueError, KeyError, TypeError, AttributeError) as exc:
        diagnostics.event('lab.address_unavailable',vmid=role['vmid'],**diagnostics.failure(exc))
        return None
    if len(addresses)==1:
        return str(addresses.pop())


def inspect(manager, run, roles):
    identities=lab_membership.recorded_identities(manager,run,roles)
    rows,matched=[],{}
    with operations.proxmox_session() as client:
        resources=client.resources()
        for role in roles:
            key=role['key']
            match,live=lab_inspection.check_identity(client,resources,role,identities.get(key))
            row=dict(key=key,job_id=role['job_id'],match=match)
            rows.append(row)
            if not live:
                continue
            matched[management.target_id(role)]=live
            cfg,guest=live.config,live.guest
            row.update(identity=live.identity,reviewed_identity=reviewed_target_identity(cfg),
                       power=guest.get('status') or 'unknown',name=cfg.get('name') or guest.get('name'),
                       platform=configured_platform(cfg) or role.get('platform'))
            if guest.get('template') or cfg.get('template'):
                row['template']=True
            elif guest.get('lock') or cfg.get('lock'):
                row['locked']=True
            elif row['power']=='running':
                host=address(client,role,live)
                if host and role.get('address',host)!=host:
                    row['address_changed']=True
                elif host:
                    row['address']=host
    busy,logins=lab_inspection.current_usage(manager,matched)
    for role,row in zip(roles,rows):
        if row['match']!='matched':
            continue
        row['busy']=role['vmid'] in busy
        if not row.get('address_changed'):
            row['verified_at']=logins.get(management.target_id(role),{}).get('verified_at')
        if (not row['busy'] and row.get('address') and 'web' in lab_checks.services(role)
                and role['status']=='succeeded' and row['name']==role['name']):
            row['website']='/api/simple/labs/runs/'+run['id']+'/website?'+urlencode({'job_id':role['job_id']})
    result=dict(id=run['id'],server_id=run['server_id'],checked_at=time.time(),machines=rows)
    practice=practice_company(manager,run)
    if practice:
        result['practice']=practice
    return result
