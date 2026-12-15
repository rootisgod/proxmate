"""A deployment-owned, single-node Proxmox Simple zone. Never apply someone else's edits."""
import ipaddress
import json
import re
import time
from contextlib import contextmanager

from werkzeug.exceptions import Conflict

import diagnostics
import operations

ROOT='cluster/sdn'
# No operator text is passed to a shell. Check the actual attached node and any unapplied
# host edits before asking PVE for the independent SDN lock.
HOST_INFO="""set -e
test ! -e /etc/network/interfaces.new
pvesh usage /cluster/sdn/lock --command create >/dev/null 2>&1 || exit 42
hostname -s
printf '%s\\n' "$SSH_CONNECTION"
ip -j -4 route show table main
"""
BRIDGE_INFO = 'hostname -s && ip -j address show type bridge'
RELOAD_SECONDS = 30


@contextmanager
def connection():
    try:
        with operations.proxmox_session() as client:
            yield client
    except Conflict:
        raise
    except Exception as exc:
        diagnostics.event('lab.network_unavailable',**diagnostics.failure(exc))
        raise Conflict('Could not verify this network. Check Proxmox SDN permissions and the pinned SSH connection.') from None


def read_host(ssh,command):
    _,stream,_=ssh.exec_command(command,timeout=12)
    result=stream.read(131073)
    if len(result)>131072:
        raise Conflict('The node network report is too large to verify.')
    status=stream.channel.recv_exit_status()
    if status==42:
        raise Conflict('This node cannot confirm support for SDN locking. Use a dedicated bridge or check the Proxmox version and SSH permissions.')
    if status!=0:
        raise Conflict('Cannot verify node networking. Check pending changes and SSH permissions in Proxmox.')
    return result.decode()


def local(client,node):
    members=client.call('GET','cluster/status')
    nodes=[m for m in members if m['type']=='node']
    clusters=[m for m in members if m['type']=='cluster']
    message='Use a dedicated bridge unless Proxmox has exactly one configured node with quorum.'
    if len(nodes)!=1 or nodes[0]['name']!=node or len(clusters)>1:
        raise Conflict(message)
    if clusters:
        # SDN apply reloads the whole cluster. A missing peer must not turn a
        # multi-node configuration into a one-node approval.
        cluster=clusters[0]
        if (cluster.get('nodes')!=1 or cluster.get('quorate')!=1 or nodes[0].get('local')!=1
                or nodes[0].get('online')!=1):
            raise Conflict(message)
        configured=client.call('GET','cluster/config/nodes')
        if [peer.get('name') for peer in configured]!=[node]:
            raise Conflict(message)
    with client.ssh() as ssh:
        result=read_host(ssh,HOST_INFO)
    hostname,connection_info,table=result.split('\n',2)
    if hostname!=node:
        raise Conflict('SSH reaches a different node. Select the connected node.')
    peer,_,via,_=connection_info.split()
    routes=[ipaddress.IPv4Network(item['dst'],strict=False) for item in json.loads(table)
            if item.get('dst') not in (None,'default','0.0.0.0/0')]
    return str(ipaddress.IPv4Address(peer)),str(ipaddress.IPv4Address(via)),routes


def configuration(client):
    zones=client.call('GET',ROOT+'/zones',pending=1)
    vnets=client.call('GET',ROOT+'/vnets',pending=1)
    networks=[]
    for vnet in vnets:
        networks.extend(client.call('GET',ROOT+'/vnets/'+vnet['vnet']+'/subnets',pending=1))
    if any(row.get('state') in ('new','changed','deleted') or row.get('pending') for row in zones+vnets+networks):
        raise Conflict('Proxmox has pending SDN changes. Resolve them before reviewing this network.')
    return zones,vnets,networks


def known(networks):
    for row in networks:
        _,address,bits=row['subnet'].split('-',2)
        if ':' not in address:
            yield ipaddress.IPv4Network(address+'/'+bits)


def suggest(node):
    with connection() as client:
        peer,via,routes=local(client,node)
        _,_,subnets=configuration(client)
        in_use=routes+list(known(subnets))
        for block in (77,89,136,201):
            for i in range(40,240):
                net=ipaddress.IPv4Network(f'10.{block}.{i}.0/24')
                if not any(net.overlaps(n) for n in in_use):
                    return dict(management=peer,via=via,subnet=str(net))
    raise Conflict('Choose an unused private subnet manually.')


def check_new(client, network):
    peer,via,routes=local(client,network['node'])
    if peer!=network['management'] or network.get('via',via)!=via:
        raise Conflict('The Proxmate source or node address changed. Refresh the private network suggestion.')
    zones,vnets,subnets=configuration(client)
    net=ipaddress.IPv4Network(network['subnet'])
    if (any(net.overlaps(n) for n in routes+list(known(subnets))) or
            any(z['zone']==network['zone'] for z in zones) or any(v['vnet']==network['bridge'] for v in vnets) or
            any(i['iface']==network['bridge'] for i in client.call('GET','nodes/'+network['node']+'/network'))):
        raise Conflict('This subnet or network name is already in use. Select a different range and review again.')
    return via


def preflight(network):
    with connection() as client:
        return check_new(client,network)


def subnet_id(network):
    return network['zone']+'-'+network['subnet'].replace('/','-')


def check_bridge(client,network,*,removed=False,wait=False):
    """The SDN commit task launches a separate reload. Check the kernel, not only SDN configuration."""
    prefix=ipaddress.IPv4Network(network['subnet']).prefixlen
    end=time.monotonic()+(RELOAD_SECONDS if wait else 0)
    with client.ssh() as ssh:
        while True:
            node,details=read_host(ssh,BRIDGE_INFO).split('\n',1)
            if node!=network['node']:
                raise Conflict('SSH reaches a different node. Select the connected node.')
            bridges=[b for b in json.loads(details) if b['ifname']==network['bridge']]
            if removed and not bridges:
                return
            if not removed and len(bridges)==1 and 'UP' in bridges[0]['flags']:
                ips=[(a['local'],a['prefixlen']) for a in bridges[0]['addr_info'] if a['family']=='inet']
                if ips==[(network['gateway'],prefix)]:
                    return
            if time.monotonic()>=end:
                raise Conflict('The node does not match the reviewed private network. Check the Proxmox network reload and bridge.')
            time.sleep(1)


def verify(client, network):
    bridge=network['bridge']
    zone=client.call('GET',ROOT+'/zones/'+network['zone'],running=1)
    vnet=client.call('GET',ROOT+'/vnets/'+bridge,running=1)
    subnets=client.call('GET',ROOT+'/vnets/'+bridge+'/subnets',running=1)
    if (zone.get('zone')!=network['zone'] or zone.get('type')!='simple' or zone.get('nodes')!=network['node']
            or any(zone.get(key) for key in ('dhcp','route','dns','dnszone','reversedns','mtu','ipam','ct-zone'))
            or int(zone.get('dedicated-vrf',0)) or vnet.get('alias')!=network['alias'] or vnet.get('zone')!=network['zone']
            or vnet.get('vnet')!=bridge or vnet.get('tag') or int(vnet.get('isolate-ports',0))
            or int(vnet.get('vlanaware',0)) or len(subnets)!=1
            or subnets[0].get('subnet')!=subnet_id(network) or subnets[0].get('gateway')!=network['gateway']
            or int(subnets[0].get('snat',0))!=int(network['internet'])
            or any(subnets[0].get(key) for key in ('dhcp-range','dhcp-dns-server','dnszoneprefix'))):
        raise Conflict('The private network changed. Inspect its zone, VNet and subnet in Proxmox.')


def check_empty(client, network):
    local(client,network['node'])
    _,vnets,_=configuration(client)
    verify(client,network)
    if [v['vnet'] for v in vnets if v['zone']==network['zone']]!=[network['bridge']]:
        raise Conflict('The lab zone contains another VNet. Keep this network.')
    for vm in client.resources():
        if vm.get('type') not in ('qemu','lxc'):
            continue
        path=f"nodes/{vm['node']}/{vm['type']}/{vm['vmid']}/config"
        # A pending NIC change can hide a still-active attachment in the default response.
        for current in (0,1):
            cfg=client.call('GET',path,current=current)
            if any(re.fullmatch('net[0-9]+',key) and 'bridge='+network['bridge'] in str(value).split(',')
                   for key,value in cfg.items()):
                raise Conflict('A VM or container is still attached to the lab network. Keep this network.')


def apply(client,network,log,*,remove=False):
    """No unlocked fallback. Never roll back a submission with an uncertain commit outcome."""
    check=check_empty if remove else check_new
    check(client,network)
    try:
        token=client.call('POST',ROOT+'/lock',**{'allow-pending':0})
    except Exception:
        raise Conflict('No network changes made. Check pending SDN changes and support for the Proxmox SDN lock API.') from None
    if not isinstance(token,str) or not token:
        raise Conflict('No SDN lock token was returned. Check Proxmox before trying again.')
    locked={'lock-token':token}
    bridge=network['bridge']
    path=ROOT+'/vnets/'+bridge+'/subnets'
    try:
        check(client,network)
        if remove:
            client.call('DELETE',path+'/'+subnet_id(network),**locked)
            client.call('DELETE',ROOT+'/vnets/'+bridge,**locked)
            client.call('DELETE',ROOT+'/zones/'+network['zone'],**locked)
        else:
            client.call('POST',ROOT+'/zones',zone=network['zone'],type='simple',nodes=network['node'],**locked)
            client.call('POST',ROOT+'/vnets',vnet=bridge,type='vnet',zone=network['zone'],alias=network['alias'],**locked)
            client.call('POST',path,type='subnet',subnet=network['subnet'],gateway=network['gateway'],
                        snat=int(network['internet']),**locked)
        local(client,network['node'])
    except Exception:
        try:
            client.call('POST',ROOT+'/rollback',**locked,**{'release-lock':1})
        except Exception:
            raise Conflict('Network staging stopped. Check the SDN lock and pending edits in Proxmox before retrying.') from None
        raise Conflict('Network staging stopped. The locked SDN edits were rolled back.') from None
    try:
        ticket=client.call('PUT',ROOT,**locked,**{'release-lock':1})
        if not operations.is_task_id(ticket):
            raise ValueError
        client.wait(network['node'],ticket,log)
    except Exception:
        raise Conflict('Network apply could not be confirmed. Check the Proxmox SDN task and lock before retrying.') from None
    if remove:
        if (any(v['vnet']==bridge for v in client.call('GET',ROOT+'/vnets',running=1))
                or any(z['zone']==network['zone'] for z in client.call('GET',ROOT+'/zones',running=1))):
            raise Conflict('Check Proxmox. Private network removal could not be confirmed.')
    else:
        verify(client,network)
    check_bridge(client,network,removed=remove,wait=True)
    log(('Removed' if remove else 'Created')+' private network '+bridge+' · '+network['subnet']+'.')


def execute(manager,run,payload,job_id,log):
    network=run.get('network')
    if (not network or network['mode']!='isolated' or payload['network']!=network or network.get('removed_at')
            or payload['server_id']!=run['server_id'] or run['id']!=payload['lab_run_id']):
        raise Conflict('The network no longer matches this deployment.')
    removing=payload.get('remove',False)
    if removing:
        if run.get('network_cleanup')!=job_id:
            raise Conflict('Check the original network removal job.')
        require_unused(run)
    elif run['network_job']!=job_id:
        raise Conflict('Check the original network job.')
    with connection() as client:
        apply(client,network,log,remove=removing)
    if removing:
        record=manager.get('lab-runs',run['id'])
        record['network']['removed_at']=time.time()
        manager.put('lab-runs',record)


def require_unused(run):
    if (run.get('network',{}).get('mode')!='isolated' or run['network'].get('removed_at')
            or run.get('network_status')!='succeeded' or run['status'] in ('running','waiting','queued')
            or any(m['owned'] and m['key'] not in run.get('removed',[]) for m in run['machines'])):
        raise Conflict('Remove all recorded machines before removing a private network.')
