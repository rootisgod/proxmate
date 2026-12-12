import concurrent.futures
import json
from pathlib import Path
import uuid
from types import SimpleNamespace

import pytest

import dashboard_backup
import job_queue
import operations
from test_api import service
from test_dashboard_backup import ADMIN, PREFIX, destination, export, preview
from test_lab_runs import LAB, approve_existing, existing_input, existing_lab, existing_role, import_pack, linux
from test_simple_flow import simple_lab
from vm_config import machine_identity


@pytest.fixture
def lab(existing_lab, monkeypatch):
    app, client, auth, _, _, guest_calls = existing_lab
    pack = import_pack(client, auth, {
        'web': linux(after=['api']), 'api': linux(after=['db']), 'db': linux(),
        'tools': existing_role(after=['web'])
    }, version=2)
    review = client.post(LAB+'/plan', json=existing_input(pack), headers=auth).json
    run = approve_existing(client, auth, review['id']).json
    d = SimpleNamespace(app=app, client=client, auth=auth, run=run, url=LAB+'/runs/'+run['id']+'/power',
                        resources={}, configs={}, statuses={}, writes=[], waits=[], sessions=[], fail=None,
                        after_task=lambda:None, missing_ticket=False, guest_calls=guest_calls)

    def build(plan, log, job_id):
        cfg = plan['config']
        vmid = cfg['vmid']
        d.resources[vmid] = dict(node='lab', vmid=vmid, type='qemu', name=cfg['name'], status='stopped')
        config = dict(name=cfg['name'], smbios1='uuid='+str(uuid.uuid4()), scsi0=f'disks:vm-{vmid}-disk-0')
        d.configs[vmid] = config
        d.statuses[vmid] = dict(status='stopped')
        app.manager.put('builds', dict(id=job_id, node='lab', vmid=vmid, machine_identity=machine_identity(config)))

    monkeypatch.setattr(app.simple, 'execute', build)
    while app.run_next_job():
        pass
    assert list(d.configs) == [202,203,204] and len(guest_calls)
    guest_calls.clear()

    class PowerClient:
        def __init__(self):
            self.session = SimpleNamespace(close=lambda:d.sessions.append('closed'))

        def resources(self):
            return list(d.resources.values())

        def call(self, method, path, **params):
            vmid = int(path.split('/')[3])
            assert vmid != 201, 'Existing script target was contacted'
            if method == 'GET' and path.endswith('/config'):
                return d.configs[vmid]
            if method == 'GET' and path.endswith('/status/current'):
                return d.statuses[vmid]
            assert method == 'POST' and path.startswith(f'nodes/lab/qemu/{vmid}/status/')
            operation = path.split('/')[-1]
            assert operation in ('start', 'shutdown') and len(d.writes) == len(d.waits)
            assert params == ({'timeout':120, 'forceStop':0} if operation == 'shutdown' else {})
            d.writes.append((vmid, operation))
            return None if d.missing_ticket else f'UPID:{vmid}'

        def wait(self, node, upid, log):
            vmid, operation = d.writes[-1]
            assert node == 'lab' and upid == f'UPID:{vmid}'
            d.waits.append(vmid)
            if d.fail == vmid:
                raise RuntimeError('private server response')
            d.resources[vmid]['status'] = d.statuses[vmid]['status'] = 'running' if operation == 'start' else 'stopped'
            d.after_task()

    monkeypatch.setattr(operations, 'Proxmox', PowerClient)
    return d


def plan(d, operation='start', status=200):
    response = d.client.post(d.url+'/plan', json={'operation':operation}, headers=d.auth)
    assert response.status_code == status, response.json
    assert all(x not in response.text for x in ('uuid=', 'private server response', 'scsi0', 'credential', 'disks:'))
    return response.json


def confirm(d, review, status=202, client=None):
    response = (client or d.client).post(d.url+'/run', json=dict(plan_id=review['id'], confirmed=True), headers=d.auth)
    assert response.status_code == status, response.json
    return response.json


def finish(d, job, status):
    assert d.app.run_next_job() and not d.app.run_next_job()
    result = d.client.get(job['url'], headers=d.auth).json
    assert result['status'] == status, result
    assert 'private server response' not in result['log'] and not d.guest_calls
    return result


def test_review_confirm_in_dependency_order_then_reverse_with_idle_and_existing_machines(lab):
    d = lab
    d.resources[203]['status'] = d.statuses[203]['status'] = 'running'
    review = plan(d)
    assert review['run_id'] == d.run['id'] and review['server_id'] == d.run['server_id']
    assert review['operation'] == 'start' and review['name'] == 'Training room' and review['expires'] > 0
    assert [(r['key'],r['action']) for r in review['machines']] == [
        ('db','start'),('api','unchanged'),('web','start'),('tools','existing')]
    assert not d.writes and not d.app.run_next_job() and d.sessions == ['closed']
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        jobs = list(pool.map(lambda _:confirm(d, review, client=d.app.app.test_client()), range(3)))
    assert jobs[0] == jobs[1] == jobs[2] and not d.writes
    with d.app.db() as con:
        payload = con.execute('SELECT payload FROM jobs WHERE id=?',(jobs[0]['id'],)).fetchone()[0]
        assert job_queue.target_ids(d.app.decode_payload(payload)) == {202,203,204}
    result = finish(d, jobs[0], 'succeeded')
    assert result['action'] == 'lab-power' and result['operation'] == 'start'
    assert d.writes == [(202,'start'),(204,'start')] and d.sessions == ['closed','closed']
    activity = d.client.get('/api/activity?q=Training', headers=d.auth).json['jobs'][0]
    assert activity['lab_run_id'] == d.run['id'] and activity['display_name'] == 'Start lab'
    assert [t['vmid'] for t in activity['targets']] == [202,204]
    assert confirm(d, review) == jobs[0] and not d.app.run_next_job()
    idle = plan(d)
    assert idle['id'] is None and idle['expires'] is None and not d.app.run_next_job()
    shutdown = plan(d, 'shutdown')
    assert [r['key'] for r in shutdown['machines']] == ['tools','web','api','db']
    finish(d, confirm(d, shutdown), 'succeeded')
    assert d.writes[2:] == [(204,'shutdown'),(203,'shutdown'),(202,'shutdown')]
    assert d.client.get(LAB+'/runs', headers=d.auth).json[0]['status'] == 'succeeded'


def test_strict_operation_and_confirmation_and_plan_binding(lab):
    d = lab
    for data in ({}, {'operation':'stop'}, {'operation':'start','vmid':202}, {'operation':['start']}):
        assert d.client.post(d.url+'/plan', json=data, headers=d.auth).status_code == 400
    assert d.client.post(d.url+'/plan', json={'operation':'start'}, headers={**d.auth,'X-Proxmate-Server':'other'}).status_code == 409
    assert d.client.post(LAB+'/runs/missing/power/plan', json={'operation':'start'}, headers=d.auth).status_code == 404
    assert not d.sessions
    review = plan(d)
    body = dict(plan_id=review['id'], confirmed=True)
    for data in ({'plan_id':review['id']}, {**body, 'confirmed':1}, {**body, 'operation':'shutdown'}):
        assert d.client.post(d.url+'/run', json=data, headers=d.auth).status_code == 400
    for path in ('/api/manage/run', '/api/simple/run', LAB+'/run'):
        assert d.client.post(path, json=body, headers=d.auth).status_code == 400
    confirm(d, d.run, 400)
    with d.app.db() as con:
        con.execute('UPDATE plans SET created=0 WHERE id=?',(review['id'],))
    assert 'expired' in confirm(d, review, 400)['error']
    assert not d.app.run_next_job() and not d.writes


@pytest.mark.parametrize('case', ['missing','reused','renamed','moved','template','protected','locked','suspended','failed','unknown'])
def test_unsafe_role_blocks_the_whole_review(lab, case):
    d = lab
    if case == 'missing': del d.resources[204]
    if case == 'reused': d.configs[204]['vmgenid'] = str(uuid.uuid4())
    if case == 'renamed': d.configs[204]['name'] = 'another'
    if case == 'moved': d.resources[204]['node'] = 'other'
    if case == 'template': d.resources[204]['template'] = 1
    if case == 'protected': d.configs[204]['protection'] = 1
    if case == 'locked': d.configs[204]['lock'] = 'backup'
    if case == 'suspended': d.statuses[204].update(status='running', qmpstatus='paused')
    if case == 'unknown': d.statuses[204]['status'] = 'unknown'
    if case == 'failed':
        with d.app.db() as con:
            con.execute("UPDATE jobs SET status='failed' WHERE id=?", (d.run['machines'][2]['job_id'],))
    assert plan(d, status=409)['error']
    assert not d.writes and not d.app.run_next_job()


@pytest.mark.parametrize('case', ['identity','disk','state','ownership'])
def test_worker_preflights_all_roles_before_first_change(lab, case):
    d = lab
    job = confirm(d, plan(d))
    if case == 'identity': d.configs[204]['vmgenid'] = str(uuid.uuid4())
    if case == 'disk': d.configs[204]['scsi0'] = 'disks:replacement'
    if case == 'state': d.statuses[204]['status'] = 'running'
    if case == 'ownership':
        with d.app.db() as con:
            con.execute("DELETE FROM records WHERE kind='builds' AND id=?", (d.run['machines'][2]['job_id'],))
    finish(d, job, 'failed')
    assert not d.writes


@pytest.mark.parametrize('case,expected', [('later', [202]), ('failed', [202,203]), ('unchanged', [202])])
def test_worker_stops_after_first_failure_or_mid_run_change(lab, case, expected):
    d = lab
    job = confirm(d, plan(d))
    if case == 'later': d.after_task = lambda:d.configs[203].update(lock='backup')
    if case == 'failed': d.fail = 203
    if case == 'unchanged': d.after_task = lambda:d.statuses[202].update(status='stopped')
    finish(d, job, 'failed')
    assert d.waits == expected


def test_busy_jobs_checked_at_review_and_again_at_confirmation_and_no_automatic_replay(lab):
    d = lab
    first, second = plan(d), plan(d)
    job = confirm(d, first)
    assert 'busy' in confirm(d, second, 409)['error'].lower()
    assert 'busy' in plan(d, status=409)['error'].lower()
    d.app.recover_worker_state()
    assert d.client.get(job['url'], headers=d.auth).json['status'] == 'interrupted'
    assert confirm(d, first) == job and not d.app.run_next_job() and not d.writes


def test_missing_proxmox_task_ticket_stops_later_actions(lab):
    d = lab
    job = confirm(d, plan(d))
    d.missing_ticket = True
    result = finish(d, job, 'failed')
    assert d.writes == [(202,'start')] and not d.waits
    assert 'task ID' in result['log']


def test_power_confirmation_cannot_be_reassigned_to_another_deployment(lab,simple_lab):
    d = lab
    simple_lab[3]['next_id'] = 205
    review = plan(d)
    other = import_pack(d.client, d.auth, {'other':linux()})
    another = d.client.post(LAB+'/plan', json={'pack_id':other}, headers=d.auth)
    assert another.status_code == 200, another.json
    reply = d.client.post(LAB+'/run', json=dict(plan_id=another.json['id'], confirmed=True), headers=d.auth)
    assert reply.status_code == 202, reply.json
    path = LAB+'/runs/'+reply.json['id']+'/power/run'
    body = dict(plan_id=review['id'], confirmed=True)
    assert d.client.post(path, json=body, headers=d.auth).status_code == 400
    confirm(d, review)
    assert d.client.post(path, json=body, headers=d.auth).status_code == 400
    assert not d.writes


def test_agent_guide_power_review_and_recovery_keep_history_without_replaying_work(lab, tmp_path, monkeypatch):
    d = lab
    guide = (Path(d.app.app.static_folder)/'llms.txt').read_text(encoding='utf8')
    section = guide.split('### Start or shut down a successful deployment',1)[1]
    example = json.loads(section.split('```json',1)[1].split('```',1)[0])
    review = d.client.post(d.url+'/plan', json=example, headers=d.auth).json
    assert review['operation']=='start' and review['run_id']==d.run['id']
    assert not d.app.run_next_job() and not d.writes
    job = confirm(d, review)
    original_key = d.app.app.secret_key
    full = export(d.client, d.auth, 'full')
    portable, _ = dashboard_backup.open_archive(export(d.client, d.auth, 'portable'))
    assert job['id'] not in json.dumps(portable) and d.run['id'] not in json.dumps(portable)
    app, client, headers = destination(tmp_path, monkeypatch)
    assert app.app.secret_key != original_key
    before = preview(client, headers, full)
    assert before['counts']['unfinished jobs'] == 1
    response = client.post(PREFIX+'restore', headers=headers, json=dict(
        **full, review=before['review'], confirmed=True, admin_password=ADMIN))
    assert response.status_code==200, response.json
    restored = client.get(job['url'], headers=headers).json
    assert restored['status']=='interrupted' and restored['lab_run_id']==d.run['id']
    assert restored['operation']=='start' and len(restored['targets'])==3
    assert not app.server.read()['connected'] and not app.run_next_job()
    with app.db() as con:
        assert not con.execute('SELECT * FROM plans').fetchall()
