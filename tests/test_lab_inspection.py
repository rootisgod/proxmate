from types import SimpleNamespace

import pytest

import operations
from test_api import service
from test_lab_runs import LAB, approve_existing, existing_input, existing_lab, existing_role, import_pack, linux
from test_simple_flow import simple_lab
from vm_config import machine_identity


@pytest.fixture
def deployed(existing_lab, monkeypatch):
    app, client, auth, existing, vm, guest_calls = existing_lab
    pack = import_pack(client, auth, {'web': linux(), 'tools': existing_role(after=['web'])}, version=2)
    review = client.post(LAB+'/plan', json=existing_input(pack), headers=auth).json
    run = approve_existing(client, auth, review['id']).json
    created = run['machines'][0]
    cfg = dict(name='web', smbios1='uuid=53754248-a2d5-4727-9b39-87406a883241')
    identity = machine_identity(cfg)

    def build(plan, log, job_id):
        credential = app.manager.get('credentials', plan['config']['bootstrap']['credential_id'])
        app.manager.put('builds', dict(id=job_id, node='lab', vmid=202, machine_identity=identity))
        binding = dict(id='lab:202', node='lab', vmid=202, platform='linux', credential_id=credential['id'],
                       host='192.0.2.10', machine_identity=identity, verified_at=1200,
                       credential_revision=credential['updated'], updated=1201)
        app.manager.put('connections', binding)
        app.manager.put('connections', dict(binding, id='other:999', vmid=999, node='other'))

    monkeypatch.setattr(app.simple, 'execute', build)
    assert app.run_next_job() and app.run_next_job() and not app.run_next_job()
    guest_calls.clear()
    machines = {202:dict(node='lab', vmid=202, type='qemu', name='web', status='stopped'), 201:vm}
    configs = {202:cfg, 201:existing}
    events = []

    class Reader:
        def __init__(self):
            self.session = SimpleNamespace(close=lambda:events.append('closed'))

        def resources(self):
            events.append('inventory')
            assert app.server.machine_requests
            return list(machines.values())

        def call(self, method, path):
            assert method == 'GET' and path.endswith('/config')
            events.append(path)
            config = configs[int(path.split('/')[3])]
            if isinstance(config, Exception):
                raise config
            return config

    monkeypatch.setattr(operations, 'Proxmox', Reader)
    url = LAB+'/runs/'+run['id']
    return SimpleNamespace(app=app, client=client, auth=auth, url=url, machines=machines,
                           configs=configs, events=events, calls=guest_calls, run=run, created=created)


def inspect(d):
    response = d.client.post(d.url+'/inspect', json={}, headers=d.auth)
    assert response.status_code == 200, response.json
    assert all(text not in response.text for text in ('Fresh password', '192.0.2.', 'credential_id', 'vmgenid', 'private_key'))
    assert response.json['id'] == d.run['id'] and response.json['checked_at'] > 0
    return response.json['machines']


def test_read_only_preview_distinguishes_created_and_existing_roles_and_protects_shared_login(deployed):
    d = deployed
    before = d.client.get(d.url, headers=d.auth).json
    assert not d.events and before['status'] == 'succeeded'
    created, existing = inspect(d)
    assert created['key'] == 'web' and created['identity'] == 'matched' and created['cleanup'] == 'review'
    assert created['power'] == 'stopped' and created['verified_at'] == 1200
    assert created['credential_use'] == 'shared' and 'console_url' not in created
    assert existing['identity'] == 'matched' and existing['power'] == 'running'
    assert existing['cleanup'] == 'existing' and existing['verified_at'] is None
    assert existing['key'] == 'tools' and existing['console_url'].startswith(d.url+'/console?')
    assert d.events == ['inventory','nodes/lab/qemu/202/config','nodes/lab/qemu/201/config','closed']
    assert d.client.get(d.url, headers=d.auth).json == before
    assert len(d.client.get('/api/jobs', headers=d.auth).json) == 2 and not d.calls
    assert all(j['lab_run_id'] == d.run['id'] for j in d.client.get('/api/activity', headers=d.auth).json['jobs'])
    opened = d.client.get(existing['console_url'], headers=d.auth)
    assert opened.status_code == 302 and 'vmid=201' in opened.location and 'node=lab' in opened.location
    d.configs[201]['scsi0'] = 'replacement'
    assert d.client.get(existing['console_url'], headers=d.auth).status_code == 409
    assert inspect(d)[1]['identity'] == 'changed'
    assert not d.calls and not d.app.server.machine_requests


@pytest.mark.parametrize('case, expected', [
    ('reused','changed'), ('empty','unavailable'), ('missing','missing'), ('moved','moved'),
    ('container','changed'), ('failure','unavailable'), ('no-build','unrecorded'), ('wrong-run','unrecorded')
])
def test_never_identifies_an_unverified_vm_as_the_deployed_machine(deployed, case, expected):
    d = deployed
    if case == 'reused': d.configs[202]['vmgenid'] = '3237b2fa-0380-4d9e-9e00-b5d67fec8c63'
    if case == 'empty': d.configs[202].pop('smbios1')
    if case == 'missing': del d.machines[202]
    if case == 'moved': d.machines[202]['node'] = 'other'
    if case == 'container': d.machines[202]['type'] = 'lxc'
    if case == 'failure': d.configs[202] = RuntimeError('never echo this upstream response')
    if case == 'no-build':
        with d.app.db() as con:
            con.execute("DELETE FROM records WHERE kind='builds' AND id=?", (d.created['job_id'],))
    if case == 'wrong-run':
        with d.app.db() as con:
            job_id = d.created['job_id']
            payload = d.app.decode_payload(con.execute('SELECT payload FROM jobs WHERE id=?',(job_id,)).fetchone()[0])
            con.execute('UPDATE jobs SET payload=? WHERE id=?', (d.app.encode_payload(dict(payload,lab_run_id='other')),job_id))
    created, existing = inspect(d)
    assert created == dict(key='web', identity=expected, cleanup='unverified')
    assert existing['identity'] == 'matched' and not d.calls
    assert not d.app.server.machine_requests


def test_preview_rechecks_current_login_power_protection_and_queue_before_manual_review(deployed):
    d = deployed
    binding = d.app.manager.get('connections','lab:202')
    credential = d.app.manager.get('credentials',binding['credential_id'])
    d.app.manager.put('credentials',dict(credential,updated=credential['updated']+1))
    d.machines[202]['status'] = 'running'
    created = inspect(d)[0]
    assert created['verified_at'] is None and created['cleanup'] == 'running'
    assert d.client.get(created['console_url'], headers=d.auth).status_code == 302
    d.configs[202]['template'] = 1
    assert d.client.get(created['console_url'], headers=d.auth).status_code == 409
    assert inspect(d)[0]['cleanup'] == 'template'
    d.configs[202].pop('template')
    d.machines[202]['status'] = 'stopped'
    for key, value in [('protection',1), ('lock','backup'), ('name','reassigned')]:
        original = dict(d.configs[202])
        d.configs[202][key] = value
        assert inspect(d)[0]['cleanup'] == 'protected'
        d.configs[202] = original
    d.client.post('/api/jobs', headers=d.auth, json=dict(action='start',node='lab',vmid=202))
    assert inspect(d)[0]['cleanup'] == 'busy'
    assert not d.calls


def test_inspection_refuses_wrong_server_unrelated_console_and_unknown_fields(deployed):
    d = deployed
    path = d.url+'/inspect'
    assert d.client.post(path, json={}).status_code == 401
    assert d.client.post(path, headers={**d.auth,'X-Proxmate-Server':'old'},json={}).status_code == 409
    assert d.client.post(path, headers=d.auth, json={'delete':True}).status_code == 400
    assert d.client.get(d.url+'/console?job_id=other', headers=d.auth).status_code == 404
    with d.app.db() as con:
        d.app.server.write(con,dict(d.app.server.read(),id='replacement'))
    assert d.client.post(path, headers=d.auth, json={}).status_code == 404
    assert not d.events and not d.calls


def test_inspection_uses_current_queue_and_credentials_after_slow_host_reads(deployed, monkeypatch):
    d = deployed
    original = operations.Proxmox.call
    def read_and_queue(client, method, path):
        config = original(client, method, path)
        if '201/config' in path:
            submitted = d.app.app.test_client().post('/api/jobs', headers=d.auth,
                                                    json=dict(action='start', node='lab', vmid=202))
            assert submitted.status_code == 202
            link = d.app.manager.get('connections','lab:202')
            login = d.app.manager.get('credentials',link['credential_id'])
            d.app.manager.put('credentials', dict(login, updated=login['updated']+1))
        return config

    monkeypatch.setattr(operations.Proxmox, 'call', read_and_queue)
    created = inspect(d)[0]
    assert created['cleanup'] == 'busy' and created['verified_at'] is None
    assert not d.calls and d.events[-1] == 'closed'


def test_inspection_protects_conflicting_inventory_and_renamed_or_locked_vms(deployed):
    d = deployed
    guest = d.machines[202]
    guest['lock'] = 'backup'
    assert inspect(d)[0]['cleanup'] == 'protected'
    del guest['lock']
    guest['name'] = 'unrelated'
    assert inspect(d)[0]['cleanup'] == 'protected'
    d.configs[202]['name'] = 'renamed'
    created = inspect(d)[0]
    assert created['current_name'] == 'renamed' and created['cleanup'] == 'protected'
    del d.configs[202]['name']
    guest['name'] = 'web'
    assert inspect(d)[0]['cleanup'] == 'protected'


def test_restored_deployment_requires_reconnection_before_a_fresh_check(deployed, tmp_path, monkeypatch):
    from test_dashboard_backup import ADMIN, PREFIX, destination, export, preview
    d = deployed
    upload = export(d.client, d.auth, 'full')
    key = d.app.app.secret_key
    app, client, auth = destination(tmp_path, monkeypatch)
    assert app.app.secret_key != key
    reviewed = preview(client, auth, upload)
    restored = client.post(PREFIX+'restore', headers=auth, json=dict(**upload, review=reviewed['review'],
                                                                   confirmed=True, admin_password=ADMIN))
    assert restored.status_code == 200
    assert client.post(d.url+'/inspect', headers=auth, json={}).status_code == 409
    assert not d.events
    before = app.server.read()
    monkeypatch.setattr(app.server, 'probe', lambda config: None)
    settings = {key:before[key] for key in ('url','username','ssh_user','ssh_fingerprint','verify_tls')}
    connected = client.post('/api/server/connect', headers=auth, json=dict(settings, expected_id=before['id']))
    assert connected.status_code == 200 and connected.json['id'] == d.run['server_id']
    d.client, d.auth = client, auth
    created, existing = inspect(d)
    assert created['identity'] == existing['identity'] == 'matched'
    assert created['credential_use'] == 'shared' and existing['cleanup'] == 'existing'
    assert not d.calls and not app.run_next_job()
