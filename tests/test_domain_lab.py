"""The Windows pair uses the public pack, guided build and guest task APIs."""
import base64
import copy
import json
import os
import subprocess
import uuid

import pytest

import guest_tasks
import lab_pack
import management
import operations
from vm_config import machine_identity
from test_api import service
from test_simple_flow import simple_lab, settings


FOREST = 'lab.example.test'
MEMBER = 'windows-domain-member'
JOIN = {'domain_name': FOREST, 'join_user': 'LabJoin'}
SECRET = 'Example only {{ 4*7 }} #123!'
LABS = '/api/simple/labs'


def test_join_is_one_reviewed_guest_with_an_input_only_password(simple_lab):
    app, c, h, _ = simple_lab
    task = {'id': MEMBER, 'params': {**JOIN, 'join_password': SECRET}}
    draft = {**settings(), 'count': 1, 'tasks': [task]}
    def plan(**overrides):
        return c.post('/api/simple/plan', headers=h, json={**draft, **overrides})
    for change in ({'count': 2}, {'purpose': 'template'}, {'tasks': [task, task]},
                   {'tasks': [task, {'id': 'windows-domain-controller',
                                     'params': {'domain_name': FOREST, 'dsrm_password': SECRET}}]}):
        assert plan(**change).status_code == 400
    for key, value in [('join_password', 'short'), ('join_password', 'has\ncontrol chars'),
                       ('domain_name', 'local'), ('domain_name', '192.0.2.1'),
                       ('join_user', 'name@other.domain'), ('join_user', 'a b'), ('join_user', 'user\\admin')]:
        response = plan(tasks=[{'id': MEMBER, 'params': {**task['params'], key: value}}])
        assert response.status_code == 400 and SECRET not in response.text
    response = plan()
    assert response.status_code == 200, response.json
    assert response.json['dangerous'] and response.json['tasks'][0]['params'] == JOIN
    assert SECRET not in response.text
    frozen = app.manager.load_plan(response.json['id'])
    assert SECRET not in repr(frozen['recipe'])
    steps = guest_tasks.compile_task(**frozen['tasks'][0])
    preflight, join, verify = steps
    assert 'Resolve-DnsName' in preflight['ansible.windows.win_powershell']['script']
    assert join['microsoft.ad.membership']['state'] == 'domain'
    assert join['microsoft.ad.membership']['reboot'] and join['no_log']
    assert join['vars']['join_user'] == JOIN['join_user']
    assert base64.b64decode(join['vars']['join_encoded']).decode() == SECRET and SECRET not in repr(steps)
    assert 'join_encoded' not in repr([preflight, verify])
    assert 'Test-ComputerSecureChannel' in verify['ansible.windows.win_powershell']['script']
    saved = c.post('/api/simple/recipes', headers=h, json={'plan_id': response.json['id'], 'name': 'Member'})
    assert saved.status_code == 201 and SECRET not in saved.text
    assert saved.json['join_user'] == 'LabJoin' and saved.json['domain_name'] == FOREST
    repeat = dict(name='member02', reuse={'recipe_id': saved.json['id']}, password='New-Member#1234')
    assert c.post('/api/simple/plan', json=repeat, headers=h).status_code == 400
    fresh = c.post('/api/simple/plan', json=dict(repeat, join_password='New-Join#1234', domain_name='new.example.test'), headers=h)
    assert fresh.status_code == 200 and 'New-Join' not in fresh.text
    assert fresh.json['tasks'][0]['params'] == {**JOIN, 'domain_name': 'new.example.test'}
    assert c.get('/api/jobs', headers=h).json == []


@pytest.mark.parametrize('automatic', [False, True])
def test_domain_lab_starter_transfers_to_empty_dashboard_with_fresh_logins(simple_lab, tmp_path, monkeypatch, automatic):
    _, source, auth, _ = simple_lab
    catalog = {i['id']: i for i in source.get('/api/manage/tasks', headers=auth).json}
    assert catalog[MEMBER]['input_types']['join_password']['type'] == 'password'
    task = {'id': MEMBER, 'params': JOIN} if automatic else {'id': 'example-win-join', 'params': {'domain': FOREST}}
    def vm(name, step, after):
        return dict(key=name, os='windows', source={'kind': 'iso'}, after=after, tasks=[step])
    draft = dict(name='Windows domain lab', machines=[
        vm('dc01', {'id': 'windows-domain-controller', 'params': {'domain_name': FOREST}}, []),
        vm('member01', task, ['dc01'])])
    if automatic:
        for key, value in [('join_password', SECRET), ('join_user', 'foreign@another.example'), ('domain_name', 'bad')]:
            rejected = copy.deepcopy(draft)
            rejected['machines'][1]['tasks'][0]['params'][key] = value
            response = source.post(LABS + '/packs', headers=auth, json=rejected)
            assert response.status_code == 400 and SECRET not in response.text
        assert not source.get(LABS + '/packs', headers=auth).json
    saved = source.post(LABS + '/packs', headers=auth, json=draft)
    assert saved.status_code == 201, saved.json
    archive = source.get(LABS + '/packs/' + saved.json['id'] + '/export', headers=auth).data
    manifest, files = lab_pack.read_pack(archive)
    assert manifest['version'] == 1 and lab_pack.ordered_vms(manifest) == ['dc01', 'member01']
    assert not source.get('/api/jobs', headers=auth).json
    choice, = manifest['machines']['member01']['tasks']
    if automatic:
        assert choice == {'run': MEMBER, 'version': 1, 'with': {**JOIN, 'join_password': {'prompt': 'join_password'}}}
    else:
        assert choice['with'] == {'domain': FOREST}
        assert files[choice['file']] == catalog['example-win-join']['body']
    second = tmp_path / 'second'
    second.mkdir()
    from test_simple_flow import simple_lab as fixture
    app, dest, h, _ = fixture.__wrapped__(service.__wrapped__(second, monkeypatch), monkeypatch)
    def post(url, body):
        return dest.post(LABS + url, json=body, headers=h)
    imported = post('/import', {'archive': base64.b64encode(archive).decode()})
    assert imported.status_code == 200
    assert not app.manager.all('tasks') and not app.manager.all('credentials')
    member = imported.json['machines'][1]
    if automatic:
        assert member['dns_sources'] == ['dc01']
        assert 'example_id' not in member['editable_tasks'][0]
    else:
        assert 'dns_sources' not in member
        assert member['editable_tasks'][0]['example_id'] == 'example-win-join'
    request = dict(pack_id=imported.json['id'], bindings={
        key: dict(name=key, source='local:iso/server.iso', edition=7, edition_identity='media-v1')
        for key in ['dc01', 'member01']}, secrets={
            'dc01': dict(password='DC-Admin#1234', inputs={'dsrm_password': 'Restore-Guest#1234'}),
            'member01': dict(password='Member-Admin#1234')})
    if automatic:
        assert post('/plan', request).status_code == 400
        request['secrets']['member01']['inputs'] = {'join_password': SECRET}
    plan = post('/plan', request)
    assert plan.status_code == 200, plan.json
    assert plan.json['dangerous'] is True and plan.json['machines'][1]['after'] == ['dc01']
    assert 'dns_from' not in plan.json['machines'][1]['plan']
    confirm = dict(plan_id=plan.json['id'], confirmed=True)
    assert post('/run', confirm).status_code == 400
    assert not dest.get('/api/jobs', headers=h).json
    run = post('/run', dict(confirm, risk_confirmed=True))
    assert run.status_code == 202
    assert post('/run', dict(confirm, risk_confirmed=True)).json == run.json
    dc, member = [m['job_id'] for m in run.json['machines']]
    controller,joined = run.json['machines']
    assert controller['services']==['domain'] and controller['expected_domain']==FOREST
    assert 'readiness' not in run.json
    if automatic:
        assert joined['services']==['member'] and joined['expected_domain']==FOREST
    else:
        assert 'services' not in joined
    with app.db() as con:
        assert tuple(con.execute('SELECT * FROM job_dependencies').fetchone()) == (member, dc)
        payload = app.decode_payload(con.execute('SELECT payload FROM jobs WHERE id=?', (member,)).fetchone()[0])
    selection, = payload['plan']['tasks']
    assert 'lab_dns' not in selection
    if automatic:
        assert selection['params']['join_password'] == SECRET
        assert SECRET not in repr(payload['plan']['recipe'])
    else:
        assert selection['item']['body'] == catalog['example-win-join']['body']
        assert 'Get-Credential' in selection['item']['body']
    public = json.dumps([imported.json, manifest, files, plan.json, run.json, dest.get('/api/jobs', headers=h).json])
    assert all(value not in public for value in [SECRET, 'Restore-Guest#1234', 'DC-Admin#1234', 'Member-Admin#1234'])


def dns_lab(client, headers, *, domain=FOREST, after=('dc01',)):
    guide = client.get('/static/llms.txt').text
    example = guide.split('### Windows domain lab', 1)[1].split('```json', 1)[1].split('```', 1)[0]
    draft = json.loads(example)
    member = draft['machines'][1]
    assert member['tasks'][0] == {'id': MEMBER, 'params': JOIN}
    member['after'] = list(after)
    member['tasks'][0]['params']['domain_name'] = domain
    saved = client.post(LABS + '/packs', json=draft, headers=headers)
    assert saved.status_code == 201, saved.json
    request = dict(pack_id=saved.json['id'], bindings={
        key: dict(name=key, source='local:iso/server.iso', edition=7, edition_identity='media-v1')
        for key in ('dc01', 'member01')}, secrets={
            'dc01': dict(password='Admin-Controller#123', inputs={'dsrm_password': 'Restore-Only#123'}),
            'member01': dict(password='Admin-Member#123', inputs={'join_password': SECRET})})
    request['bindings']['member01']['dns_from'] = 'dc01'
    return saved.json, request


@pytest.mark.parametrize('mismatch', ['no dependency', 'different domain', 'not a key', 'foreign', 'self', 'controller'])
def test_member_dns_binding_requires_a_matching_direct_controller(simple_lab, mismatch):
    _, client, headers, _ = simple_lab
    saved, request = dns_lab(client, headers, after=[] if mismatch == 'no dependency' else ['dc01'],
                             domain='other.example.test' if mismatch == 'different domain' else FOREST)
    if mismatch in ['no dependency', 'different domain']:
        assert 'dns_sources' not in saved['machines'][1]
    else:
        value = {'not a key': ['dc01'], 'foreign': '192.0.2.50', 'self': 'member01', 'controller': 'member01'}
        request['bindings']['dc01' if mismatch == 'controller' else 'member01']['dns_from'] = value[mismatch]
    result = client.post(LABS + '/plan', json=request, headers=headers)
    assert result.status_code == 400 and 'controller' in result.text and SECRET not in result.text
    assert client.get('/api/jobs', headers=headers).json == []


@pytest.mark.parametrize('case', ['ok', 'moved', 'replaced', 'changed during discovery', 'wrong address', 'wrong adapter',
                                  'rotated connection', 'stopped', 'retry'])
def test_domain_member_dns_at_execution_and_recovery(simple_lab, monkeypatch, case):
    app, client, headers, _ = simple_lab
    saved, request = dns_lab(client, headers)
    request['bindings']['dc01']['name'] = 'primary'
    plan = client.post(LABS + '/plan', json=request, headers=headers)
    assert plan.status_code == 200 and SECRET not in plan.text, plan.json
    reviewed = plan.json['machines'][1]['plan']
    assert reviewed['dns_from'] == 'dc01' and 'DNS' in reviewed['tasks'][0]['name']
    assert {k: reviewed['machines'][0][k] for k in ('cores','memory','disk')} == dict(cores=2, memory=4096, disk=64)
    assert not client.get('/api/jobs', headers=headers).json
    run = client.post(LABS + '/run', headers=headers, json={
        'plan_id': plan.json['id'], 'confirmed': True, 'risk_confirmed': True}).json
    controller, member = run['machines']
    assert member['dns_from'] == 'dc01'
    assert 'dns_from' not in repr(saved['manifest'])
    mac = '02:00:00:00:10:01'
    configs = {m['vmid']: dict(name=m['name'], smbios1='uuid=' + str(uuid.uuid4()), net0='virtio=' + mac)
               for m in run['machines']}
    hosts = {controller['vmid']: '192.0.2.15', member['vmid']: '192.0.2.16'}
    calls = []

    class Host:
        def resources(self):
            result = [dict(type='qemu', node=m['node'], vmid=m['vmid'], name=m['name'], status='running')
                      for m in run['machines']]
            if case == 'moved':
                result[0]['node'] = 'other'
            if case == 'stopped':
                result[0]['status'] = 'stopped'
            return result

        def call(self, method, path):
            assert method == 'GET'
            vmid = int(path.split('/')[3])
            if path.endswith('/config'):
                return configs[vmid]
            assert path.endswith('/agent/network-get-interfaces') and vmid == controller['vmid']
            if case == 'changed during discovery':
                configs[vmid] = dict(configs[vmid], smbios1='uuid=' + str(uuid.uuid4()))
            address = '192.0.2.99' if case == 'wrong address' else hosts[vmid]
            return {'result': [{'hardware-address': '02:00:00:00:20:01' if case == 'wrong adapter' else mac,
                                'ip-addresses': [{'ip-address': address}]}]}

    def finish(plan, log, job_id):
        cfg = plan['config']
        credential = app.manager.get('credentials', cfg['bootstrap']['credential_id'])
        vmid = cfg['vmid']
        identity = machine_identity(configs[vmid])
        app.manager.put('builds', dict(id=job_id, created=1, node='lab', vmid=vmid, machine_identity=identity, tasks=[],
                                       bootstrap_verified=True, connection_revision=15))
        app.manager.put('connections', dict(id='lab:' + str(vmid), node='lab', vmid=vmid, platform='windows',
            credential_id=credential['id'], host=hosts[vmid], port=5986, verify_tls=True, machine_identity=identity,
            credential_revision=credential['updated'], updated=16 if job_id == controller['job_id'] and case == 'rotated connection' else 15))
        if job_id == controller['job_id']:
            if case == 'replaced':
                configs[vmid]['smbios1'] = 'uuid=' + str(uuid.uuid4())
            return
        assert 'lab_dns' not in repr(plan['recipe'])
        app.simple.finish_build(plan, log, job_id)

    def run_guest(binding, credential, tasks, log):
        calls.append(tasks)
        if case == 'retry' and len(calls) == 1:
            raise ValueError('Test interrupted join')

    monkeypatch.setattr(operations, 'Proxmox', Host)
    monkeypatch.setattr(app.simple, 'execute', finish)
    monkeypatch.setattr(management, 'verify_guest_access', lambda p, t, b, *args, **kwargs: b)
    monkeypatch.setattr(management, 'run_guest', run_guest)
    assert app.run_next_job() and app.run_next_job() and not app.run_next_job()
    status = client.get(LABS + '/runs/' + run['id'], headers=headers).json
    log = client.get(member['url'], headers=headers).json['log']
    assert SECRET not in log and 'Admin-Member#123' not in log
    if case == 'ok':
        assert status['status'] == 'succeeded', log
    else:
        assert status['status'] == 'failed'
        if case != 'retry':
            assert not calls and 'controller' in log.lower(), log
            return
        reviewed = client.post('/api/simple/recovery/plan', headers=headers, json={
            'job_id': member['job_id'], 'target': 'lab:' + str(member['vmid'])})
        assert reviewed.status_code == 200 and 'DNS' in reviewed.text and SECRET not in reviewed.text
        configs[controller['vmid']]['smbios1'] = 'uuid=' + str(uuid.uuid4())
        confirmed = client.post('/api/manage/run', headers=headers, json={
            'plan_id': reviewed.json['id'], 'confirmed': True, 'risk_confirmed': True})
        assert confirmed.status_code == 202 and app.run_next_job()
        assert len(calls) == 1
    preflight, join, verify = calls[0]
    assert preflight['vars'] == dict(domain_name=FOREST, controller_name='primary', controller_address='192.0.2.15')
    assert 'join_encoded' not in repr([preflight, verify])
    assert join['no_log'] and SECRET not in repr(calls)


@pytest.mark.skipif(os.name != 'nt', reason='Windows PowerShell required')
def test_member_powershell_handles_new_and_existing_members_and_ambiguous_networks(tmp_path):
    item = next(t for t in guest_tasks.BUILTINS if t['id'] == MEMBER)
    preflight, _, verify = guest_tasks.compile_task(item, dict(JOIN, join_password=SECRET))
    before = preflight['ansible.windows.win_powershell']['script']
    after = verify['ansible.windows.win_powershell']['script']
    harness = tmp_path / 'membership.ps1'
    harness.write_text("$ErrorActionPreference='Stop'\nfunction Invoke-Preflight {\n" + before +
                       "\n}\nfunction Test-Membership {\n" + after + "\n}\n" + r"""
$Ansible = @{}
$computer = @{ DomainRole=2; PartOfDomain=$false; Domain='WORKGROUP' }
$domain = 'lab.example.test'
$source = '192.0.2.15'
$target = "primary.$domain."
$writes = 0
$secure = $true
$adapters = 1
$dns = [PSCustomObject]@{ServerAddresses=@('192.0.2.1')}
function Get-CimInstance { $computer }
function Get-NetIPConfiguration {
    foreach ($i in 1..$adapters) {
        [PSCustomObject]@{NetAdapter=@{Status='Up'}; IPv4Address='192.0.2.16';InterfaceIndex=$i}
    }
}
function Get-DnsClientServerAddress {
    param($InterfaceIndex,$AddressFamily)
    if ($InterfaceIndex -ne 1 -or $AddressFamily -ne 'IPv4') { throw 'Unexpected adapter' }
    $dns
}
function Set-DnsClientServerAddress {
    param($InputObject,$ServerAddresses)
    if ($InputObject -ne $dns -or $ServerAddresses -ne $source) { throw 'Unexpected DNS change' }
    $script:writes++
    $InputObject.ServerAddresses = @($ServerAddresses)
}
function Clear-DnsClientCache {}
function Resolve-DnsName {
    param($Name,$Type,[switch]$DnsOnly,$Server)
    if (!$DnsOnly -or $Type -ne 'SRV' -or $Name -ne "_ldap._tcp.dc._msdcs.$domain.") { throw 'Unexpected query' }
    if ($Server -and $Server -ne $source) { throw 'Wrong controller' }
    if ($target) { [PSCustomObject]@{Type='SRV';NameTarget=$target} }
}
function Test-ComputerSecureChannel { $secure }
function Assert-Rejected($action, $pattern) {
    try { & $action } catch {
        if ($_.Exception.Message -match $pattern) { return }
        throw
    }
    throw "Accepted case that should fail: $pattern"
}
Invoke-Preflight $domain
if ($writes -or $Ansible.Changed -or $Ansible.Result -ne 'standalone') { throw 'Unexpected default DNS change' }
$target = ''
Assert-Rejected { Invoke-Preflight $domain } 'no controller'
$target = "other.$domain."
Assert-Rejected { Invoke-Preflight $domain $source 'primary' } 'does not advertise'
$target = "PRIMARY.$domain."
$adapters = 2
Assert-Rejected { Invoke-Preflight $domain $source 'primary' } 'one active'
if ($writes) { throw 'Changed DNS without a matching controller and one adapter' }
$adapters = 1
Invoke-Preflight $domain $source 'primary'
if (!$Ansible.Changed -or $writes -ne 1) { throw 'Missing DNS change' }
Invoke-Preflight $domain $source 'primary'
if ($Ansible.Changed -or $writes -ne 1) { throw 'Repeated DNS change' }
Assert-Rejected { Test-Membership $domain } 'not a member'
$computer.PartOfDomain = $true
$computer.Domain = 'other.example.test'
Assert-Rejected { Invoke-Preflight $domain $source 'primary' } 'another domain'
$computer.Domain = $domain
Invoke-Preflight $domain $source 'primary'
if ($Ansible.Result -ne 'member' -or $writes -ne 1) { throw 'Modified an existing member' }
Test-Membership $domain
$secure = $false
Assert-Rejected { Test-Membership $domain } 'secure channel'
$computer.DomainRole = 5
Assert-Rejected { Invoke-Preflight $domain } 'domain controller'
""", encoding='utf-8-sig')
    result = subprocess.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
                             '-File', str(harness)], cwd=tmp_path, capture_output=True, text=True, timeout=30)
    assert not result.returncode, result.stderr


@pytest.mark.parametrize('mode', ['portable', 'full'])
def test_domain_lab_recovery_preserves_the_local_boundary(simple_lab, tmp_path, monkeypatch, mode):
    from test_dashboard_backup import ADMIN, PREFIX, destination, export, preview
    import dashboard_backup

    app, source, h, _ = simple_lab
    old_key = app.app.secret_key
    _, request = dns_lab(source, h)
    plan = source.post(LABS + '/plan', json=request, headers=h).json
    server_id = app.server.current()['id']
    run = source.post(LABS + '/run', headers=h, json=dict(plan_id=plan['id'], confirmed=True, risk_confirmed=True)).json
    job = run['machines'][1]['job_id']
    with app.db() as con:
        payload = app.decode_payload(con.execute('SELECT payload FROM jobs WHERE id=?', (job,)).fetchone()[0])
        target = dict(node='lab', vmid=203, name='member01', identity='recorded-member')
        app.manager.progress.initialize(con, job, dict(tasks=payload['plan']['tasks'], targets=[target], snapshot_before=False), server_id)
    upload = export(source, h, mode)
    recovered, target, headers = destination(tmp_path, monkeypatch)
    assert old_key != recovered.app.secret_key
    checked = preview(target, headers, upload)
    assert SECRET not in json.dumps(checked)
    restore = dict(**upload, review=checked['review'], confirmed=True)
    if mode == 'portable':
        document, _ = dashboard_backup.open_archive(upload)
        assert all(text not in json.dumps(document) for text in [server_id, SECRET, 'Admin-Member', 'dns_from', job])
        restore['selected'] = [i['id'] for i in checked['items']]
    else:
        restore['admin_password'] = ADMIN
    response = target.post(PREFIX + 'restore', headers=headers, json=restore)
    assert response.status_code == 200, response.json
    if mode == 'portable':
        assert not recovered.manager.all('credentials') and not recovered.manager.all('lab-runs')
        assert not target.get('/api/jobs', headers=headers).json
        pack, = target.get(LABS + '/packs', headers=headers).json
        inspect = target.get(LABS + '/packs/' + pack['id'], headers=headers).json
        assert inspect['machines'][1]['dns_sources'] == ['dc01']
        assert inspect['machines'][1]['secret_inputs'][0]['key'] == 'join_password'
        assert 'dns_from' not in repr(inspect) and SECRET not in repr(inspect)
    else:
        assert not recovered.server.read()['connected']
        assert recovered.manager.get('lab-runs', run['id'])['machines'][1]['dns_from'] == 'dc01'
        with recovered.db() as con:
            entry = con.execute('SELECT settings FROM task_runs WHERE job_id=?', (job,)).fetchone()[0]
            task, = recovered.manager.decode(entry)['tasks']
            assert task['params']['join_password'] == SECRET and task['lab_dns']['controller'] == 'dc01'
            assert task['lab_dns']['run_id'] == run['id']
            assert not con.execute('SELECT * FROM plans').fetchall()
        assert not recovered.run_next_job()
