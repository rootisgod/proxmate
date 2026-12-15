"""One local address plan for new lab machines. Portable packs contain no placement."""
import ipaddress
import time
import uuid

from werkzeug.exceptions import Conflict

import lab_checks
import lab_sdn
import management


PRIVATE = tuple(ipaddress.IPv4Network(s) for s in ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16'))


def ip(value, label):
    try:
        if not isinstance(value,str):
            raise ValueError
        result=ipaddress.IPv4Address(value)
        if (result.is_multicast or result.is_unspecified or result.is_loopback or result.is_link_local
                or result.is_reserved or not int(value.split('.')[0])):
            raise ValueError
        return result
    except ValueError:
        raise ValueError(f'Enter a usable IPv4 address for {label}.') from None


def subnet(value):
    try:
        if not isinstance(value,str) or '/' not in value:
            raise ValueError
        net=ipaddress.IPv4Network(value)
        if 16<=net.prefixlen<=28 and any(net.subnet_of(p) for p in PRIVATE):
            return net
    except ValueError:
        pass
    raise ValueError('Choose a private IPv4 network, /16 to /28, such as 10.77.40.0/24.')


def check_reservations(manager,con,server_id,network):
    if not network.get('addresses'):
        return
    proposed=set(network['addresses'].values())
    net=subnet(network['subnet'])
    for row in con.execute("SELECT kind,value FROM records WHERE kind IN ('connections','lab-runs')"):
        saved=manager.decode(row['value'])
        if row['kind']=='connections':
            if saved.get('host') in proposed:
                raise Conflict('A proposed address already has a guest connection. Choose another address range.')
            continue
        if saved['server_id']!=server_id:
            continue
        other=saved.get('network',{})
        if not other.get('addresses') or other.get('removed_at'):
            continue
        if other['mode']=='isolated':
            job=con.execute('SELECT status FROM jobs WHERE id=?',(saved['network_job'],)).fetchone()
            if job and job['status'] in ('failed','interrupted'):
                continue  # Live SDN state is checked separately before any new network is created.
            if net.overlaps(subnet(other['subnet'])):
                raise Conflict('This subnet overlaps a private lab network. Choose a different subnet.')
        if saved.get('retired_at'):
            continue
        reserved={address for key,address in other['addresses'].items() if key not in saved.get('removed',[])}
        if network['mode']=='isolated' and reserved and net.overlaps(subnet(other['subnet'])):
            raise Conflict('The private subnet overlaps an existing lab address plan. Choose a different subnet.')
        if proposed.intersection(reserved):
            raise Conflict('Another deployment reserved one of these addresses. Choose a different range.')


def check_local(network,inventory):
    net=subnet(network['subnet'])
    assigned=set(network['addresses'].values())
    for info in inventory['details'].values():
        for iface in info.get('network',[]):
            try:
                addr=ipaddress.IPv4Interface(iface.get('cidr') or iface['address']+'/'+str(iface['netmask']))
            except (KeyError,TypeError,ValueError):
                continue
            if str(addr.ip) in assigned:
                raise ValueError('One of the planned addresses belongs to a Proxmox host.')
            if network['mode']=='isolated' and addr.network.overlaps(net):
                raise ValueError('The private subnet overlaps a Proxmox interface. Choose a different subnet.')


def configure(manager, settings, reviews, summaries, inventory, ident, server_id):
    if not isinstance(settings,dict):
        raise ValueError('Supply the lab network settings as an object.')
    mode=settings.get('mode','existing')
    if mode=='existing' and not set(settings)-{'mode'}:
        return None
    allowed={'mode','subnet','first','dns'}
    if mode not in ('isolated','dedicated') or set(settings)-allowed-(
            {'management','internet'} if mode=='isolated' else {'bridge','gateway'}):
        raise ValueError('Choose an existing, dedicated or isolated lab network and its expected fields.')
    pairs=[(r,s['plan']) for r,s in zip(reviews,summaries,strict=True) if r['mode']=='create']
    if not pairs:
        raise ValueError('Lab network settings apply to new machines only.')
    configs={r['key']:r['build']['configs'][0] for r,_ in pairs}
    if any(cfg.get('source_kind')=='template' or row['build']['purpose']=='template'
           for row,_ in pairs for cfg in row['build']['configs']):
        raise ValueError('Use the original network settings for template builds and clones.')
    isolated=mode=='isolated'
    network=dict(mode=mode)
    if isolated:
        if len({c['node'] for c in configs.values()})!=1:
            raise ValueError('Place all private lab machines on the same Proxmox node.')
        if type(settings.get('internet',False)) is not bool:
            raise ValueError('Choose whether to allow outbound access.')
        management=ip(settings.get('management'),'the Proxmate host')
        if not any(management in private for private in PRIVATE):
            raise ValueError('Use the private LAN address of the Proxmate host.')
        network.update(node=next(iter(configs.values()))['node'],internet=settings.get('internet',False),
                       management=str(management),bridge='pm'+ident[:6],zone='pz'+ident[:6],alias='Proxmate '+ident)
    else:
        bridge=settings.get('bridge')
        if not isinstance(bridge,str) or not bridge or any(c['bridge']!=bridge for c in configs.values()):
            raise ValueError('Choose the same dedicated bridge for all new machines.')
        network.update(bridge=bridge)
        if set(settings)=={'mode','bridge'}:
            return network
    if any(c['kind'] not in ('windows','linux-cloud') for c in configs.values()):
        raise ValueError('Fixed addresses support fresh Windows ISO and Ubuntu cloud builds. Use DHCP for other installers.')
    linux=any(c['kind']=='linux-cloud' for c in configs.values())
    if isolated and linux and not network['internet']:
        raise ValueError('Ubuntu cloud setup installs packages. Enable outbound access or use an existing network.')
    net=subnet(settings.get('subnet'))
    gateway=net[1] if isolated else ip(settings.get('gateway'),'the gateway')
    if gateway not in net or gateway in (net.network_address,net.broadcast_address):
        raise ValueError('Choose a gateway inside the selected subnet.')
    if isolated and management in net:
        raise ValueError('Use a subnet separate from the Proxmate host.')
    dns=str(ip(settings['dns'],'DNS')) if settings.get('dns') else ''
    if linux and not dns:
        raise ValueError('Enter a DNS server for Ubuntu package downloads.')
    if isolated and not network['internet'] and dns:
        raise ValueError('Leave external DNS empty for an offline network.')
    start=ip(settings['first'],'the first guest') if 'first' in settings else net[10]
    end=int(start)+len(configs)-1
    if (start not in net or start==net.network_address or end>=int(net.broadcast_address)
            or int(start)<=int(gateway)<=end or dns and int(start)<=int(ipaddress.IPv4Address(dns))<=end):
        raise ValueError('Choose consecutive addresses inside the subnet, away from the gateway, DNS and broadcast addresses.')
    controllers={r['key'] for r,_ in pairs if 'domain' in lab_checks.services(r)}
    order=sorted(configs,key=lambda k:k not in controllers)
    network.update(subnet=str(net),gateway=str(gateway),dns=dns,addresses={k:str(start+i) for i,k in enumerate(order)})
    check_local(network,inventory)
    with manager.db() as con:
        check_reservations(manager,con,server_id,network)
    if isolated:
        network['via']=lab_sdn.preflight(network)
    for row,summary in pairs:
        key=row['key']
        cfg=configs[key]
        address=network['addresses'][key]
        fixed=dict(address=address+'/'+str(net.prefixlen),gateway=str(gateway),dns=dns)
        if isolated and not network['internet']:
            fixed['route']=network['management']+'/32'
        if isolated and cfg['kind']=='windows':
            cfg['bootstrap']['management_cidr']=summary['management_cidr']=network['management']+'/32'
        cfg['bootstrap'].update(host=address,fixed=fixed)
        if cfg['kind']=='linux-cloud':
            cfg.update(network_mode='static',address=fixed['address'],gateway=fixed['gateway'],dns=dns)
        cfg['bridge']=summary['machines'][0]['bridge']=network['bridge']
        row['address']=summary['address']=address
    return network


def queue(manager,con,run):
    network=run.get('network')
    if not network:
        return
    check_reservations(manager,con,run['server_id'],network)
    if network['mode']!='isolated':
        return
    job=run['network_job']=uuid.uuid4().hex
    now=time.time()
    payload=dict(action='lab-network',server_id=run['server_id'],lab_run_id=run['id'],network=network,name=run['name'])
    con.execute('INSERT INTO jobs VALUES (?,?,?,?,?,?,?)',(job,'lab-network','queued',now,now,
                manager.encode(payload),'Queued the separately approved private network.'))
    con.execute('INSERT INTO lab_jobs VALUES (?,?)',(job,run['id']))
    con.executemany('INSERT INTO job_dependencies VALUES (?,?)',[(r['job_id'],job) for r in run['machines']])


def before_build(run, cfg):
    network=run.get('network')
    if not network:
        return
    role=next((r for r in run['machines'] if r['mode']=='create' and r['vmid']==cfg['vmid']),None)
    if (not role or cfg['bridge']!=network['bridge']
            or role.get('address') and role['address']!=cfg['bootstrap'].get('host')):
        raise Conflict('The planned network changed. Review the lab again.')
    if network['mode']=='isolated':
        if network.get('removed_at') or run.get('network_status')!='succeeded':
            raise Conflict('The private lab network is not ready.')
        with lab_sdn.connection() as client:
            lab_sdn.verify(client,network)
            lab_sdn.check_bridge(client,network)


def removal_review(manager,run):
    lab_sdn.require_unused(run)
    network=run['network']
    with lab_sdn.connection() as client:
        lab_sdn.check_empty(client,network)
    ident,now=uuid.uuid4().hex,time.time()
    plan=dict(action='lab-network',server_id=run['server_id'],lab_run_id=run['id'],name=run['name'],
              network=network,remove=True)
    with manager.db() as con:
        con.execute('INSERT INTO plans VALUES (?,?,?)',(ident,now,manager.encode(plan)))
    return dict(id=ident,server_id=run['server_id'],run_id=run['id'],network=network,confirmation=network['bridge'],
                expires=now+management.REVIEW_SECONDS)


def removal_confirm(manager,run,data):
    ident=management.word(data.get('plan_id'),'network removal review')
    network=run.get('network',{})
    if (network.get('mode')!='isolated' or data.get('confirmed') is not True
            or data.get('confirmation')!=network['bridge']):
        raise ValueError('Confirm by entering the private network name.')
    job=dict(id=ident,url='/api/jobs/'+ident)
    with manager.db() as con:
        con.execute('BEGIN IMMEDIATE')
        row=con.execute("SELECT value FROM records WHERE kind='lab-runs' AND id=?",(run['id'],)).fetchone()
        stored=manager.decode(row['value'])
        if stored.get('network_cleanup')==ident:
            return job
        lab_sdn.require_unused(run)
        plan=manager.load_plan(ident)
        if (plan.get('action')!='lab-network' or plan.get('remove') is not True or plan['network']!=network
                or stored['network']!=network or plan['server_id']!=run['server_id'] or plan['lab_run_id']!=run['id']):
            raise ValueError('Review this deployment’s private network again.')
        if con.execute("SELECT 1 FROM jobs WHERE id=? AND status IN ('queued','running','waiting')",
                       (stored.get('network_cleanup'),)).fetchone():
            raise Conflict('Network removal is already in progress.')
        now=time.time()
        con.execute('INSERT INTO jobs VALUES (?,?,?,?,?,?,?)',(ident,'lab-network','queued',now,now,
                    manager.encode(plan),'Queued the removal of the empty private network.'))
        con.execute('INSERT INTO lab_jobs VALUES (?,?)',(ident,run['id']))
        stored['network_cleanup']=ident
        con.execute("UPDATE records SET value=? WHERE kind='lab-runs' AND id=?",(manager.encode(stored),run['id']))
    return job
