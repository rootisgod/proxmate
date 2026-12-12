import concurrent.futures
import json

import pytest

from test_api import service


@pytest.fixture
def history(service):
    app, client = service
    auth = {'Authorization': 'Bearer ' + app.API_TOKEN}
    statuses = ['waiting', 'queued', 'running', 'blocked', 'interrupted', 'failed', 'cancelled']
    with app.db() as con:
        for i in range(110):
            payload = dict(action='start', node='pve', vmid=300+i)
            encoded = json.dumps(payload) if i == 0 else app.encode_payload(payload)
            # A group of jobs created in one tick straddles the page boundary.
            con.execute('INSERT INTO jobs VALUES (?,?,?,?,?,?,?)',
                        (f'job-{i:03}', 'start', statuses[i] if i < len(statuses) else 'succeeded',
                         i//12, i+1, encoded, 'sensitive log'))
    return app, client, auth


def test_activity_includes_the_whole_queue_without_changing_legacy_history(history):
    app, client, auth = history
    assert client.get('/api/activity').status_code == 401
    legacy = client.get('/api/jobs?summary=1', headers=auth).json
    assert len(legacy) == 100 and all('log' not in j for j in legacy)

    def read():
        return app.app.test_client().get('/api/activity', headers=auth)

    with concurrent.futures.ThreadPoolExecutor(1) as pool, app.server.lock:
        response = pool.submit(read).result(timeout=3)
    assert response.status_code == 200
    assert 'sensitive log' not in response.text and response.cache_control.no_store
    first = response.json
    assert first['counts'] == dict(all=110, active=3, attention=3)
    assert len(first['jobs']) == 100 and first['next_before'] == 'job-010'
    assert [j['status'] for j in first['older_active']] == ['running', 'queued', 'waiting']
    assert first['older_active'][-1]['target'] == dict(node='pve', vmid=300)
    # A new submission between reads must not shift an old job into both pages.
    assert client.post('/api/jobs', json=dict(action='start', node='pve', vmid=501), headers=auth).status_code == 202
    second = client.get('/api/activity?before='+first['next_before'], headers=auth).json
    assert second['next_before'] is None and second['older_active'] == []
    assert [j['id'] for j in first['jobs'] + second['jobs']] == [f'job-{i:03}' for i in reversed(range(110))]
    assert second['counts']['active'] == 4
    attention = client.get('/api/activity?filter=attention', headers=auth).json
    assert [row['status'] for row in attention['jobs']] == ['failed', 'interrupted', 'blocked']
    active = client.get('/api/activity?filter=active', headers=auth).json
    assert len(active['jobs']) == 4 and not active['older_active']


def test_unchanged_poll_skips_decryption_and_rechecks_on_progress(history, monkeypatch):
    app, client, auth = history
    result = client.get('/api/activity', headers=auth)
    conditional = {**auth, 'If-None-Match': result.headers['ETag']}
    with monkeypatch.context() as patch:
        patch.setattr(app.manager, 'decode', lambda value: pytest.fail('Unchanged poll decrypted a payload'))
        unchanged = client.get('/api/activity', headers=conditional)
        assert unchanged.status_code == 304 and not unchanged.data
    with app.db() as con:
        con.execute("UPDATE jobs SET updated=1234 WHERE id='job-000'")
    updated = client.get('/api/activity', headers=conditional)
    assert updated.status_code == 200 and updated.headers['ETag'] != conditional['If-None-Match']
    assert updated.json['older_active'][-1]['updated'] == 1234
    assert client.get('/api/activity?filter=attention', headers=conditional).status_code == 200


def test_activity_search_uses_only_public_fields_and_scans_beyond_first_page(history):
    app, client, auth = history
    targets = [dict(node='north', vmid=813, name='Web-01', connection={'host':'hidden.example.com'}),
               dict(node='south', vmid=814, name='Files-02', credential_name='private login')]
    payload = dict(action='manage', server_id=app.server.current()['id'],
                   plan=dict(operation='tasks', targets=targets, tasks=[{'body':'private script'}]))
    with app.db() as con:
        con.execute('INSERT INTO jobs VALUES (?,?,?,?,?,?,?)',
                    ('batch-run', 'manage', 'failed', 0, 2, app.encode_payload(payload), 'sensitive log'))
    for query in ['FILES', '813', 'north', 'batch-run', 'TASKS', 'Run scripts']:
        result = client.get('/api/activity', query_string={'q':query, 'filter':'attention'}, headers=auth)
        assert result.status_code == 200
        job, = result.json['jobs']
        assert job['display_name'] == 'Run scripts'
        assert job['targets'] == [dict(name='Web-01', node='north', vmid=813), dict(name='Files-02', node='south', vmid=814)]
        assert 'hidden' not in result.text and 'private' not in result.text and 'sensitive' not in result.text
    for query in ('private', 'hidden', 'sensitive'):
        assert client.get('/api/activity?q='+query, headers=auth).json['jobs'] == []
    page = client.get('/api/activity?q=pve', headers=auth).json
    assert len(page['jobs']) == 100
    rest = client.get('/api/activity?q=pve&before='+page['next_before'], headers=auth).json
    assert len(rest['jobs']) == 10 and rest['next_before'] is None


def test_activity_explains_queued_and_waiting_jobs_without_exposing_checkpoint_data(history):
    app, client, auth = history
    with app.db() as con:
        con.executemany("INSERT INTO job_dependencies VALUES ('job-001', ?)", [('job-000',), ('job-002',), ('job-007',)])
        con.execute("""INSERT INTO job_waits VALUES ('job-000','private-server','pve',300,
                    'private-vm-identity',1,2,3600,100,0,'private guest output')""")
    first = client.get('/api/activity', headers=auth)
    assert 'private' not in first.text
    running, queued, waiting = first.json['older_active']
    assert 'wait_deadline' not in running and 'prerequisites_remaining' not in running
    assert queued['prerequisites_remaining'] == 2
    assert waiting['wait_deadline'] == 3600
    with app.db() as con:
        con.execute("UPDATE jobs SET status='succeeded' WHERE id='job-002'")
    result = client.get('/api/activity', headers={**auth, 'If-None-Match':first.headers['ETag']})
    assert result.json['older_active'][0]['prerequisites_remaining'] == 1


@pytest.mark.parametrize('bad_payload', ['encrypted:invalid', 'broken json', '{}'])
def test_one_unreadable_history_record_keeps_other_jobs_visible(history, bad_payload):
    app, client, auth = history
    with app.db() as con:
        con.execute("UPDATE jobs SET payload=? WHERE id='job-109'", (bad_payload,))
    response = client.get('/api/activity', headers=auth)
    assert response.status_code == 200 and 'sensitive log' not in response.text
    first, other = response.json['jobs'][:2]
    assert first['summary_unavailable'] and first['target'] == {}
    assert first['status'] == 'succeeded' and other['target']['vmid'] == 408
    assert len(client.get('/api/activity?q=Power+on', headers=auth).json['jobs']) == 100


@pytest.mark.parametrize('query', [{'filter':'bogus'}, {'before':'gone'}, {'q':'x'*129}])
def test_activity_rejects_invalid_filters(history, query):
    _, client, auth = history
    response = client.get('/api/activity', query_string=query, headers=auth)
    assert response.status_code == 400 and response.json['error']
