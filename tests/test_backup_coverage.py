from types import SimpleNamespace

import pytest

import operations
from test_api import service


PATH = '/api/simple/backup-coverage'


@pytest.fixture
def catalogue(service, monkeypatch):
    app, client = service
    events = []
    auth = {'Authorization':'Bearer '+app.API_TOKEN}
    resources = [dict(type='node',node=node,status='online') for node in ('west','east')]
    resources += [dict(type='qemu', node=node, vmid=vmid, name=f'web-{vmid}')
                  for node, vmid in [('west',101), ('west',102), ('east',103), ('east',104)]]
    resources += [dict(type='qemu',node='west',vmid=105,template=1), dict(type='lxc',node='east',vmid=106)]
    shared = dict(storage='archive',active=1,content='backup',shared=1)
    local = dict(storage='local',active=1,content='iso,backup')
    stores = {'west':[local,shared,dict(storage='system',active=1,content='images')], 'east':[local,shared]}
    volumes = {
        ('west','local'):[dict(volid='local:backup/vzdump-qemu-101-first.vma.zst',ctime=900,size=10,notes='secret'),
                          dict(volid='local:backup/vzdump-lxc-102-unrelated.tar.gz',ctime=1200,vmid=102),
                          dict(volid='local:backup/vzdump-qemu-103-other-node.vma.zst',ctime=1100)],
        ('east','local'):[],
        ('west','archive'):[dict(volid='archive:backup/vm/101/2026-12-10T13:00:00Z',ctime=1000,size=20),
                            dict(volid='archive:backup/vm/104/2026-12-10T13:05:00Z',ctime=1100)],
    }

    class Reader:
        def __init__(self):
            self.session = SimpleNamespace(close=lambda:events.append('closed'))

        def resources(self):
            assert app.server.machine_requests
            events.append('resources')
            return resources

        def call(self, method, path, **kwargs):
            assert method == 'GET' and kwargs['content'] == 'backup'
            events.append(path)
            _, node, route, *tail = path.split('/')
            assert route == 'storage'
            result = volumes[(node,tail[0])] if tail else stores[node]
            if isinstance(result, Exception):
                raise result
            return result

    monkeypatch.setattr(operations,'Proxmox',Reader)
    return SimpleNamespace(app=app,client=client,auth=auth,resources=resources,events=events,stores=stores,volumes=volumes)


def scan(c):
    response=c.client.post(PATH,headers=c.auth,json={})
    assert response.status_code==200, response.json
    assert c.events[-1]=='closed' and not c.app.server.machine_requests
    assert 'secret' not in response.text and 'volid' not in response.text
    assert response.json['server_id']==c.app.server.current()['id'] and response.json['checked_at']>0
    assert not c.client.get('/api/jobs',headers=c.auth).json
    return {row['vmid']:row for row in response.json['machines']}, response.json['nodes']


def test_scan_reads_once_per_store_and_matches_only_qemu_archives_on_accessible_storage(catalogue):
    c=catalogue
    machines, nodes=scan(c)
    assert set(machines)=={101,102,103,104}
    assert machines[101]['latest']==dict(ctime=1000,storage='archive',size=20)
    assert machines[101]['count']==2 and machines[104]['count']==1
    assert machines[102]['status']==machines[103]['status']=='missing'
    assert machines[103]['latest'] is None and machines[104]['latest']['size'] is None
    assert all(n['status']=='complete' for n in nodes)
    assert sum('/archive/content' in path for path in c.events)==1
    assert sum('/local/content' in path for path in c.events)==2
    assert not any('/system/' in path for path in c.events)


@pytest.mark.parametrize('problem', ['offline','timeout','invalid','no-store','no-node'])
def test_incomplete_scans_never_report_missing_backups_as_certain(catalogue, problem):
    c=catalogue
    if problem=='offline': c.stores['west'][0]=dict(c.stores['west'][0],active=0)
    if problem=='timeout': c.volumes[('west','local')]=RuntimeError('secret upstream error')
    if problem=='invalid': c.volumes[('west','local')]=[dict(volid='local:backup/vzdump-qemu-102-date.vma',ctime='invalid')]
    if problem=='no-store': c.stores['west']=[]
    if problem=='no-node': c.resources[0]['status']='offline'
    c.volumes[('east','archive')]=c.volumes[('west','archive')]
    machines,nodes=scan(c)
    assert machines[102]['status']=='unknown'
    assert machines[103]['status']=='missing'
    assert machines[104]['status']=='found'
    if problem not in ('no-store','no-node'):
        assert machines[101]['status']=='found'
        assert next(n for n in nodes if n['node']=='west')['status']=='partial'


def test_backup_scan_requires_auth_correct_server_and_no_mutations(catalogue):
    c=catalogue
    assert c.client.post(PATH,json={}).status_code==401
    assert c.client.post(PATH,json={},headers=dict(c.auth,**{'X-Proxmate-Server':'stale'})).status_code==409
    assert c.client.post(PATH,json={'backup':True},headers=c.auth).status_code==400
    assert not c.events


@pytest.mark.parametrize('value', [None, {}, [None], [dict(content=None)], [dict(content='backup',active=1,storage='../bad')]])
def test_malformed_storage_list_isolated_to_the_unreadable_node(catalogue, value):
    c = catalogue
    c.stores['east'] = value
    machines, nodes = scan(c)
    assert machines[101]['status']=='found' and machines[103]['status']=='unknown'
    assert nodes[1]['status']=='unavailable'


def test_malformed_archive_metadata_does_not_create_a_false_missing_result(catalogue):
    c = catalogue
    c.volumes[('west','local')] = [dict(vmid=102,content='backup',ctime=200)]
    machines, nodes = scan(c)
    assert machines[101]['status']=='found' and machines[102]['status']=='unknown'
    assert nodes[0]['status']=='partial'
