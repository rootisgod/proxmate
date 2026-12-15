"""Practice company boundaries, approval, frozen settings and Windows scripts with local doubles."""
import os
from pathlib import Path
import subprocess

import pytest

import guest_tasks
import lab_blueprints
import lab_checks
import lab_experience
import lab_office
from test_api import service
from test_simple_flow import simple_lab


BASE = '/api/simple/labs/'
SECRET = 'Guest-login#784!'


def company():
    return next(b['design'] for b in lab_blueprints.catalog() if b['id'] == 'ad-company')


def test_company_freezes_settings_and_maps_drive_to_reviewed_server(simple_lab):
    app, client, auth, _ = simple_lab
    features = client.get(BASE+'features', headers=auth).json
    assert {t['id'] for t in features['tasks']} == set(lab_office.CATALOG)
    library = client.get('/api/manage/tasks', headers=auth).json
    assert not any(t['id'] in lab_office.CATALOG for t in library)
    pack = client.post(BASE+'packs', json=company(), headers=auth).json
    assert pack['values'] == {'domain':'lab.example.test','company':'Pinebrook Works','employees':'50'}
    payload = dict(pack_id=pack['id'],bindings={},secrets={},baseline=True,
                   values=dict(domain='studio.example.test',company='Day & Night',employees='25'))
    for role in pack['machines']:
        key = role['key']
        payload['bindings'][key] = dict(name='store01' if key=='files01' else key,source='local:iso/server.iso',
                                        edition=7,edition_identity='media-v1')
        payload['secrets'][key] = dict(password=SECRET,inputs={p['key']:SECRET for p in role['secret_inputs']})
    for overrides in ({'company':'{{ x }}'}, {'employees':'345'}, {'domain':'invalid'}):
        bad = dict(payload, values=overrides)
        assert client.post(BASE+'plan', json=bad, headers=auth).status_code == 400
    wrong = dict(payload,bindings=dict(payload['bindings'],files01=dict(payload['bindings']['files01'],dns_from='web01')))
    assert client.post(BASE+'plan', json=wrong, headers=auth).status_code == 400
    review = client.post(BASE+'plan', json=payload, headers=auth)
    assert review.status_code == 200, review.json
    plan = review.json
    assert plan['machines'][1]['plan']['dns_from'] == 'dc01'
    assert all(row['plan']['expected_domain']=='studio.example.test' for row in plan['machines'])
    assert SECRET not in review.text
    confirm = dict(plan_id=plan['id'],confirmed=True,baseline_confirmed=True)
    assert client.post(BASE+'run', json=confirm, headers=auth).status_code == 400
    assert not client.get('/api/jobs', headers=auth).json
    run = client.post(BASE+'run', json=dict(confirm,risk_confirmed=True), headers=auth)
    assert run.status_code == 202, run.json
    assert SECRET not in run.text
    with app.db() as db:
        for role in run.json['machines']:
            assert role['expected_domain']=='studio.example.test'
            check = 'domain' if role['key']=='dc01' else 'member'
            probe, = lab_checks.steps(check,'windows',expected_domain=role['expected_domain'])
            assert probe['ansible.windows.win_powershell']['parameters']=={'ExpectedDomain':'studio.example.test'}
            record = db.execute('SELECT payload FROM jobs WHERE id=?',(role['job_id'],)).fetchone()
            job = app.decode_payload(record[0])['plan']
            for step in job['tasks']:
                item,params = step['item'], step['params']
                if item['id'] in guest_tasks.DOMAIN_CHANGES:
                    assert params['domain_name']=='studio.example.test'
                if item['id'] not in lab_office.CATALOG:
                    continue
                task, = guest_tasks.compile_task(item, params)
                module = task['ansible.windows.win_powershell']
                assert SECRET not in str(module)
                assert module['script']==lab_office.CATALOG[item['id']]['body']
                data = dict(Company='Day & Night',DomainName='studio.example.test',ComputerName=role['name'])
                if item['id']==lab_office.DIRECTORY:
                    data.update(Employees=25,FilesHost='store01')
                assert module['parameters']==data


@pytest.mark.parametrize('case', ['existing','template','late','no-directory','unrelated','missing-feature','duplicate','rename'])
def test_company_rejects_unrelated_targets_and_misordered_setup(simple_lab,case):
    _, client, auth, _ = simple_lab
    draft = company()
    dc, files, web, desk = draft['machines']
    if case == 'existing':
        files.update(source={'kind':'existing'}, settings={})
    if case == 'template':
        dc['settings']['purpose'] = 'template'
    if case == 'late':
        dc['tasks'].reverse()
    if case == 'no-directory':
        dc['tasks'].pop()
    if case == 'unrelated':
        files['after'] = []
    if case == 'missing-feature':
        web['tasks'].pop(1)
    if case == 'duplicate':
        web['tasks'].append(web['tasks'][-1])
    if case == 'rename':
        files['tasks'][0] = dict(id='windows-domain-member',params={'domain_name':'other.test','join_user':'Admin'})
    response = client.post(BASE+'packs',json=draft,headers=auth)
    assert response.status_code == 400, response.json
    assert not client.get(BASE+'packs', headers=auth).json
    assert not client.get('/api/jobs', headers=auth).json


@pytest.mark.skipif(os.name != 'nt',reason='Windows PowerShell required')
def test_company_powershell_with_mock_directory_and_smb(tmp_path):
    for ident, task in lab_office.CATALOG.items():
        body = task['body']
        if ident == lab_office.SHARES:
            # Never change a real ACL or resolve an account. Exercise the rule construction on fake SIDs.
            body = body.replace(r'C:\ProxmatePractice',str(tmp_path/'team'))
            body = body.replace('$principal.Translate([Security.Principal.SecurityIdentifier])',
                                "[Security.Principal.SecurityIdentifier]::new((Get-TestSid $team))")
            body = body.replace('$groups[$team].Translate([Security.Principal.NTAccount]).Value', '"LAB\\PM-$team"')
            body = body.replace('[IO.Directory]::CreateDirectory($Path,$acl)', '(New-TestFolder $Path $acl)')
        if ident == lab_office.SITE:
            body = body.replace(r'C:\inetpub',str(tmp_path/'inetpub'))
        (tmp_path/(ident+'.ps1')).write_text(body,encoding='utf-8-sig')
    for check in ('directory','shares'):
        body = lab_checks.WINDOWS[check].replace(r'C:\ProxmatePractice',str(tmp_path/'team'))
        (tmp_path/(check+'.ps1')).write_text(body,encoding='utf-8-sig')
    for check in ('member','domain'):
        task, = lab_checks.steps(check, 'windows', expected_domain='lab.example.test')
        (tmp_path/(check+'.ps1')).write_text(task['ansible.windows.win_powershell']['script'],encoding='utf-8-sig')
    for key in lab_experience.WINDOWS:
        case=dict(check=key,label=key,peer='service')
        practice=dict(domain='lab.example.test',company='Day & Night',files='store')
        role=dict(platform='windows',expected_domain=practice['domain'],name='dc01')
        step,=lab_experience.steps(case,role,role,'192.0.2.10',practice)
        body=step['ansible.windows.win_powershell']['script']
        if key=='permissions':
            body=body.replace(r'C:\ProxmatePractice',str(tmp_path/'team'))
            # Substitute only principal translation. Use the in-memory ACL created by the real setup step.
            translate='.Translate([Security.Principal.SecurityIdentifier]).Value'
            body=body.replace('[Security.Principal.NTAccount]::new($Domain,"PM-$team")'+translate,
                              "(Get-TestSid $team)").replace('[Security.Principal.NTAccount]::new($ace.AccountName)'+translate,
                                                           "(Get-TestSid ($ace.AccountName.Split('-')[-1]))")
            assert 'Translate(' not in body
        if key=='page':
            body=body.replace('[Net.HttpWebRequest]::Create("http://$Address/")','(New-TestRequest "http://$Address/")')
            assert 'HttpWebRequest' not in body
        if key=='file-path':
            body=body.replace('[Net.Sockets.TcpClient]::new()','(New-TestClient)')
            assert 'TcpClient' not in body
        (tmp_path/('test-'+key+'.ps1')).write_text(body,encoding='utf-8-sig')
    harness = Path(__file__).with_name('practice_company_check.ps1').resolve()
    result = subprocess.run(['powershell.exe','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',str(harness)],
                            cwd=tmp_path,capture_output=True,text=True,timeout=45)
    assert result.returncode == 0, result.stderr
