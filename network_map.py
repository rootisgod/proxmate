"""A read-only view of QEMU networking using Proxmox configuration and the guest agent."""
from collections import defaultdict
import ipaddress

from backup_coverage import READ_ERRORS
import diagnostics
import management
import operations
import vm_hardware
import vm_snapshots
from vm_config import configured_platform, stable_identity, vm_path


def observed_address(value):
    try:
        ip=ipaddress.ip_address(str(value))
    except ValueError:
        return None
    if ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_unspecified:
        return None
    return str(ip)


def address_key(address):
    ip=ipaddress.ip_address(address)
    return ip.version,int(ip)


def assign_addresses(ports, report):
    """Match by MAC only. VPNs, virtual adapters and unmatched interfaces stay separate."""
    interfaces=report.get('result')
    if not isinstance(interfaces,list):
        raise ValueError('No guest interface report')
    matches=defaultdict(list)
    for port in ports:
        if port['mac']:
            matches[port['mac']].append(port)
    other=set()
    for interface in interfaces:
        mac=str(interface.get('hardware-address','')).upper().replace('-',':')
        addresses={ip for row in interface.get('ip-addresses',[]) if (ip:=observed_address(row.get('ip-address')))}
        if len(matches[mac])==1:
            port=matches[mac][0]
            port['addresses']=sorted(set(port['addresses'])|addresses,key=address_key)
        else:
            other.update(addresses)
    return sorted(other,key=address_key)


def bridge_list(client, node):
    result=[]
    for row in client.call('GET','nodes/'+node+'/network'):
        if str(row.get('type','')).lower() not in ('bridge','ovsbridge'):
            continue
        addresses=[]
        for value in (row.get('cidr'),row.get('cidr6'),row.get('address'),row.get('address6')):
            address=observed_address(str(value).split('/')[0])
            if address and address not in addresses:
                addresses.append(address)
        result.append(dict(node=node,bridge=row['iface'],addresses=addresses,
                      active=vm_hardware.enabled(row['active']) if 'active' in row else None,
                      vlan_aware=vm_hardware.enabled(row['bridge_vlan_aware']) if 'bridge_vlan_aware' in row else None))
    return result


def identify_conflicts(machines, bridges):
    """One bridge on one node and VLAN is the narrowest observable broadcast domain."""
    seen=defaultdict(list)
    for bridge in bridges:
        for host in bridge['addresses']:
            key=(bridge['node'],bridge['bridge'],'','ip',host)
            seen[key].append((None,None))
    for vm in machines:
        for port in vm['networks']:
            if not port['bridge'] or not port['connected']:
                continue
            scope=(vm['node'],port['bridge'],port['vlan'])
            if port['mac']:
                seen[(*scope,'mac',port['mac'])].append((vm,port))
            if vm['status']=='running' and not port['trunks']:
                for address in port['addresses']:
                    seen[(*scope,'ip',address)].append((vm,port))
    conflicts=[]
    for (node,bridge,vlan,kind,value),members in sorted(seen.items()):
        if len(members)<2 or not any(vm for vm,_ in members):
            continue
        peers=[]
        for vm,port in members:
            if not vm:
                peers.append(dict(name='Host bridge '+bridge))
                continue
            peers.append(dict(name=vm['name'],vmid=vm['vmid'],slot=port['slot']))
            port['conflicts'].append(len(conflicts))
        conflicts.append(dict(node=node,bridge=bridge,vlan=vlan,kind=kind,value=value,peers=peers))
    return conflicts


def machine(client, guest, online, health):
    target=management.target(guest)
    vm=dict(**target,name=guest.get('name') or 'VM '+str(target['vmid']),status=guest.get('status','unknown'),
            platform=None,tags=[],networks=[],other_addresses=[],agent='unknown',config_status='offline')
    if target['node'] not in online:
        return vm,None
    path=vm_path(target)
    try:
        cfg=client.call('GET',path+'/config',current=1)
        if not isinstance(cfg,dict) or not cfg or cfg.get('template'):
            raise ValueError('No guest configuration')
        hardware=vm_hardware.summary(cfg)
    except READ_ERRORS as exc:
        diagnostics.event('network.config_unavailable',vmid=target['vmid'],**diagnostics.failure(exc))
        vm['config_status']='unavailable'
        return vm,None
    vm.update(platform=configured_platform(cfg),tags=hardware['tags'],config_status='checked',
              networks=[dict(p,addresses=[],conflicts=[]) for p in hardware['networks']])
    if vm['status']!='running':
        vm['agent']='stopped' if vm['status']=='stopped' else 'unknown'
    elif not hardware['agent_enabled']:
        vm['agent']='disabled'
    else:
        try:
            report=client.call('GET',path+'/agent/network-get-interfaces')
            vm['other_addresses']=assign_addresses(vm['networks'],report)
            vm['agent']='responding'
        except READ_ERRORS as exc:
            diagnostics.event('network.agent_unavailable',vmid=target['vmid'],**diagnostics.failure(exc))
            vm['agent']='unavailable'
    details=None
    if health:
        # Keep private details separate from the serializable network map.
        details=dict(identity=stable_identity(cfg),drives=hardware['drives'])
        try:
            details['snapshots']=vm_snapshots.inventory(client,target)
        except READ_ERRORS as exc:
            diagnostics.event('health.snapshots_unavailable',vmid=target['vmid'],**diagnostics.failure(exc))
            details['snapshots']=None
    return vm,details


def collect(client, resources, *, health):
    online={management.word(r['node'],'node') for r in resources if r.get('type')=='node' and r.get('status')=='online'}
    guests=[g for g in resources if g.get('type')=='qemu' and not g.get('template')]
    bridges,warnings=[],[]
    for node in sorted(online):
        try:
            bridges.extend(bridge_list(client,node))
        except READ_ERRORS as exc:
            diagnostics.event('network.bridges_unavailable',node=node,**diagnostics.failure(exc))
            warnings.append(dict(node=node,detail='Bridge settings unavailable. Showing guest settings only.'))
    nodes=sorted({r['node'] for r in resources if r.get('type') in ('qemu','node')})
    for node in nodes:
        if node not in online:
            warnings.append(dict(node=node,detail='Node offline or unavailable. Guest details were skipped.'))

    rows=operations.read_guest_inventory(client,guests,lambda reader,vm:machine(reader,vm,online,health))
    machines=[vm for vm,_ in rows]
    machines.sort(key=lambda vm:(vm['node'],vm['vmid']))
    conflicts=identify_conflicts(machines,bridges)
    report=dict(nodes=nodes,bridges=bridges,machines=machines,conflicts=conflicts,warnings=warnings)
    return report, {management.target_id(vm):details for vm,details in rows if details}
