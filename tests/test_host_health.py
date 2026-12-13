"""The map and health report use only the authenticated, selected server's read APIs."""
import threading
import time
from types import SimpleNamespace

import pytest

import maintenance_timers
import operations
from test_api import service
from test_backup_coverage import catalogue
from vm_config import machine_identity


MAP='/api/simple/topology'
HEALTH='/api/simple/maintenance'
DAY=86400


@pytest.fixture
def cluster(catalogue,monkeypatch):
    d=catalogue
    d.now=time.time()
    d.fail=set()
    d.calls=[]
    d.configs={}
    d.reports={}
    d.nodes={'west':[dict(iface='vmbr0',type='bridge',address='192.0.2.1',cidr='192.0.2.1/24',
                          active=1,bridge_vlan_aware=1,comments='private text'),
                     dict(iface='vmbr2',type='bridge',active=1)],
             'east':[dict(iface='vmbr0',type='OVSBridge',active=1)]}
    d.stores['east'][1]['shared']=1
    d.resources.extend([
        dict(type='storage',node='west',storage='archive',maxdisk=200*2**30,disk=194*2**30,status='available',shared=1),
        dict(type='storage',node='east',storage='archive',maxdisk=200*2**30,disk=194*2**30,status='available',shared=1),
        dict(type='storage',node='east',storage='local',maxdisk=250*2**30,disk=110*2**30,status='available')])
    for item in d.resources:
        if item.get('type')!='qemu' or item.get('template'):continue
        num=item['vmid']
        item['status']='stopped' if num==104 else 'running'
        item['name']={101:'dc01',102:'member01',103:'dev-web',104:'old-ubuntu'}[num]
        mac='BC:24:11:22:33:'+str(num)[-2:]
        d.configs[num]=dict(name=item['name'],vmgenid='id-'+str(num),ostype='win11' if num<103 else 'l26',
            agent='enabled=1',tags='ad;training' if num<103 else 'dev',scsi0='local:vm-disk-0,size=32G',
            cicustom='sensitive-user-data',description='private text',net0='virtio='+mac+',bridge=vmbr0,tag=20,firewall=1')
        d.reports[num]=[dict(name='eth0',**{'hardware-address':mac.lower(),'ip-addresses':[
            {'ip-address':addr} for addr in ['10.0.20.10','127.0.0.1','fe80::a','::1','169.254.1.2','bad IP']]})]
    d.configs[103]['net1']='virtio=BC:24:11:22:33:70,bridge=vmbr0,tag=42,link_down=1'
    d.configs[104]['unused0']='local:private-disk-name'
    d.reports[101].append({'name':'tunnel','ip-addresses':[{'ip-address':'10.8.0.1'}]})
    d.snapshots={101:[dict(name='baseline',snaptime=d.now-14*DAY,description='sensitive snapshot text')]}
    class Reader(operations.Proxmox):
        def __init__(self):
            super().__init__()
            self.owner=threading.get_ident()
        def resources(self):
            if 'resources' in d.fail:raise RuntimeError('sensitive API error')
            return super().resources()
        def call(self,method,path,**args):
            assert self.owner==threading.get_ident() and method=='GET'
            assert d.app.server.machine_requests
            d.calls.append(path)
            if path in d.fail:raise RuntimeError('sensitive API error')
            parts=path.split('/')
            if 'storage' in parts:return super().call(method,path,**args)
            if parts[2]=='network':return d.nodes[parts[1]]
            vmid=int(parts[3])
            assert vmid not in (105,106)
            if parts[-1]=='config':
                assert args=={'current':1}
                return d.configs[vmid]
            if parts[-1]=='network-get-interfaces':
                assert vmid!=104
                return dict(result=d.reports[vmid])
            if parts[-1]=='snapshot':return d.snapshots.get(vmid,[])+[dict(name='current')]
            pytest.fail(path)
    monkeypatch.setattr(operations,'Proxmox',Reader)
    return d


def read(d,path):
    response=d.client.post(path,json={},headers=d.auth)
    assert response.status_code==200,response.json
    assert not any(value in response.text for value in ['sensitive','private','secret','identity','cicustom','vmgenid','ticket','credential_id'])
    assert response.json['server_id']==d.app.server.current()['id'] and not d.app.server.machine_requests
    return response.json


def test_map_matches_by_mac_groups_conflicts_by_node_bridge_and_tag(cluster):
    d=cluster
    result=read(d,MAP)
    assert len(result['machines'])==4 and len(result['bridges'])==3
    assert d.events==['resources','closed']
    assert not any('snapshot' in path or 'storage' in path for path in d.calls)
    conflict,=result['conflicts']
    assert (conflict['node'],conflict['bridge'],conflict['vlan'],conflict['kind'])==('west','vmbr0','20','ip')
    assert [peer['vmid'] for peer in conflict['peers']]==[101,102]
    guest=next(vm for vm in result['machines'] if vm['vmid']==101)
    assert guest['other_addresses']==['10.8.0.1'] and guest['tags']==['ad','training']
    nic,=guest['networks']
    assert nic['addresses']==['10.0.20.10'] and nic['conflicts']==[0] and nic['firewall']
    for config in ('tag=21','link_down=1','trunks=1;20'):
        d.configs[102]['net0']='virtio=BC:24:11:22:33:02,bridge=vmbr0,'+config
        assert not read(d,MAP)['conflicts']
    assert not d.app.run_next_job()


def test_map_flags_host_and_duplicate_mac_without_claiming_unmatched_guest_ips(cluster):
    d=cluster
    d.configs[101]['net0']=d.configs[102]['net0']=d.configs[101]['net0'].replace(',tag=20','')
    d.reports[101][0]['ip-addresses'].append({'ip-address':'192.0.2.1'})
    report=read(d,MAP)
    assert {c['kind'] for c in report['conflicts']}=={'ip','mac'}
    assert any('vmid' not in p for c in report['conflicts'] for p in c['peers'])
    other=next(vm for vm in report['machines'] if vm['vmid']==102)
    assert other['other_addresses']==['10.0.20.10'] and not other['networks'][0]['addresses']


def test_health_storage_backup_age_snapshot_and_credential_signals(cluster):
    d=cluster
    d.app.manager.put('connections',dict(id='west:101',host='10.0.20.9',machine_identity=machine_identity(d.configs[101])))
    d.app.manager.put('connections',dict(id='west:102',host='10.0.20.8',machine_identity='old'))
    d.configs[103]['agent']='0'
    report=read(d,HEALTH)
    assert d.events.count('resources')==1 and len(report['storage'])==2
    assert report['backups']==dict(found=2,missing=2)
    assert sum(report['counts'].values())==len(report['findings'])
    titles=[i['title'] for i in report['findings']]
    assert titles.count('Saved IP no longer reported')==1 and 'Guest agent disabled' in titles
    assert titles.count('No backup found')==2 and 'Detached disk on storage' in titles
    assert '32 GiB configured on a stopped VM' in titles
    assert any('a week old' in t for t in titles) and report['counts']['urgent']==2
    assert not d.app.run_next_job()


def test_offline_and_incomplete_checks_report_gaps_instead_of_guessing(cluster):
    d=cluster
    d.volumes['west','local']=RuntimeError('sensitive API error')
    d.fail.update(['nodes/west/network','nodes/west/qemu/101/agent/network-get-interfaces','nodes/west/qemu/102/config'])
    d.resources[1]['status']='offline'
    d.fail.add('nodes/west/qemu/101/snapshot')
    report=read(d,HEALTH)
    assert not any(t['title']=='No backup found' for t in report['findings'])
    assert any('local (unavailable)' in f['detail'] for f in report['findings'] if f['category']=='backups')
    coverage=report['coverage']
    assert coverage['server_id']==report['server_id'] and coverage['checked_at']<=report['checked_at']
    assert [n['status'] for n in coverage['nodes']]==['partial','unavailable']
    assert all(m['status'] in ('unknown','found') for m in coverage['machines'])
    assert report['counts']['unknown']>=6 and len(report['warnings'])==2
    assert all(not path.startswith('nodes/east/') for path in d.calls)
    assert not report['conflicts']


def test_health_does_not_resolve_saved_dns_or_return_job_secrets(cluster,monkeypatch):
    d=cluster
    d.app.manager.put('connections',dict(id='west:101',host='internal.example',machine_identity=machine_identity(d.configs[101])))
    server=d.app.server.current()['id']
    with d.app.db() as con:
        for ident,age in [(server,0),('old',1),(server,10)]:
            job=dict(action='simple',server_id=ident,plan=dict(config=dict(node='west',name='dc01',vmid=101,password='secret')))
            con.execute('INSERT INTO jobs VALUES (?,?,?,?,?,?,?)',(str(age),'simple','failed',d.now-age*DAY,d.now-age*DAY,
                        d.app.encode_payload(job),'sensitive job log'))
        maintenance_timers.arm(d.app.manager,con,scope='lab/demo/expire-lab',label='Delete disposable lab',due=d.now+7200,
                               payload=dict(action='lab-maintenance',lab_run_id='demo',plan=dict(direction='expire-lab')))
    monkeypatch.setattr('socket.getaddrinfo',lambda *args:pytest.fail('DNS not needed'))
    report=read(d,HEALTH)
    assert [t['job_id'] for t in report['findings'] if 'job_id' in t]==['0']
    assert any(t['category']=='labs' and t['level']=='urgent' for t in report['findings'])


def test_concurrent_reads_bound_sessions_and_close_every_reader(cluster):
    d=cluster
    for vmid in range(301,312):
        d.resources.append(dict(type='qemu',node='west',vmid=vmid,status='stopped',name=str(vmid)))
        d.configs[vmid]=dict(d.configs[104],name=str(vmid))
    report=read(d,MAP)
    assert len(report['machines'])==15
    assert d.events.count('closed')==3


@pytest.mark.parametrize('path',[MAP,HEALTH])
def test_map_and_health_require_selection_and_reject_untrusted_endpoints(cluster,path):
    d=cluster
    assert d.client.post(path,json={}).status_code==401
    assert d.client.post(path,json={},headers={**d.auth,'X-Proxmate-Server':'other'}).status_code==409
    assert d.client.post(path,json={'host':'other.invalid'},headers=d.auth).status_code==400
    assert not d.calls
    d.fail.add('resources')
    response=d.client.post(path,json={},headers=d.auth)
    assert response.status_code==502 and 'sensitive' not in response.text and d.events[-1]=='closed'
    assert not d.app.server.machine_requests and not d.app.run_next_job()
