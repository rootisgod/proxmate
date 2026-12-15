"""Follow lab approval, real guest waits and the final check job with simulated providers."""
import uuid
from urllib.parse import unquote

import pytest

import dashboard_backup
import guest_tasks
import lab_blueprints
import lab_checks
import lab_pack
import management
import operations
from test_api import service
from test_dashboard_backup import ADMIN, PREFIX, destination, export, preview
from test_guest_waits import due, status
from test_lab_maintenance import room, review, confirm, finish
from test_lab_power import lab
from test_lab_runs import existing_lab, existing_role, import_pack, LAB, linux, SOURCE
from test_simple_flow import simple_lab


@pytest.fixture
def training(simple_lab,room,monkeypatch):
    app,client,auth,inventory=simple_lab
    d=room
    inventory['next_id']=302
    d.checks=[]
    d.cleaned=[]
    d.answers={}
    d.error=''
    d.mac='02:00:00:00:10:01'

    class Host(operations.Proxmox):
        def call(self,method,path,**kwargs):
            if method=='DELETE' and '/storage/' in path:
                assert all(s['status']=='stopped' for s in d.statuses.values())
                volume=unquote(path.split('/')[-1])
                assert volume==d.answers[self.target] and not any(volume in str(cfg) for cfg in d.configs.values())
                self.action='delete-iso'
                if d.error=='synchronous':
                    self.wait('lab','UPID:delete-iso',None)
                    return None
                return 'UPID:delete-iso'
            vmid=int(path.split('/')[3])
            if method=='PUT':
                assert path.endswith('/config') and kwargs==dict(delete='sata1',digest='trusted')
                assert all(s['status']=='stopped' for s in d.statuses.values())
                self.action='eject'
                self.target=vmid
                if d.error=='synchronous':
                    self.wait('lab','UPID:eject',None)
                    return None
                return 'UPID:eject'
            if path.endswith('/agent/network-get-interfaces'):
                return {'result':[{'hardware-address':d.mac,'ip-addresses':[{'ip-address':f'192.0.2.{vmid-262}'}]}]}
            return super().call(method,path,**kwargs)

        def wait(self,node,upid,log):
            if upid in ('UPID:eject','UPID:delete-iso'):
                d.cleaned.append(self.action)
                if self.action=='eject' and d.error!='stuck': d.configs[self.target].pop('sata1')
                return
            return super().wait(node,upid,log)

    def provision(cfg,log):
        if d.error=='build': raise ValueError('Test build failure')
        vmid=cfg['vmid']
        resource=dict(node='lab',type='qemu',vmid=vmid,name=cfg['name'],status='running')
        inventory['resources'].append(resource)
        d.resources[vmid]=resource
        d.statuses[vmid]=dict(status='running')
        d.snapshots[vmid]={}
        d.configs[vmid]=dict(name=cfg['name'],smbios1='uuid='+str(uuid.uuid4()),digest='trusted',
                             scsi0=f'disks:vm-{vmid}-disk-0',net0='virtio='+d.mac)
        if cfg['kind']=='windows':
            volume='local:iso/proxmate-unattend-'+str(vmid)+'-'+uuid.uuid4().hex+'.iso'
            d.answers[vmid]=volume
            d.configs[vmid]['sata1']=volume+',media=cdrom'
            return dict(answer_volume=volume)
        return {}

    def access(cfg,identity,credential,previous,log):
        return dict(node='lab',vmid=cfg['vmid'],platform=credential['platform'],credential_id=credential['id'],
                    host=f"192.0.2.{cfg['vmid']-262}",fingerprint='SHA256:'+'a'*43)

    def check(connection,credential,steps,log):
        d.checks.append(steps)
        if d.error=='service':
            raise RuntimeError('Never leak this private guest reply')
        if d.error=='drift': d.configs[302]['scsi0']='other'

    monkeypatch.setattr(app.simple,'execute',type(app.simple).execute.__get__(app.simple))
    monkeypatch.setattr(operations,'execute',provision)
    monkeypatch.setattr(operations,'Proxmox',Host)
    monkeypatch.setattr(app.lifecycle,'probe_bootstrap',access)
    monkeypatch.setattr(guest_tasks,'run_guest',check)

    def post(path,data,code=200):
        response=client.post(path,headers=auth,json=data)
        assert response.status_code==code, response.json
        return response.json

    def initiate(capture=True,windows=False):
        spec=dict(os='windows',source=dict(kind='iso'),checks=['web']) if windows else linux(checks=['web'])
        pack=import_pack(client,auth,{'app':spec, 'db':linux(checks=['postgres'])})
        request=dict(pack_id=pack,baseline=capture)
        if windows:
            request.update(bindings=dict(app=dict(source=SOURCE,edition=7)),
                           secrets=dict(app=dict(password='PrivateFixture#1496')))
        p=post(LAB+'/plan',request)
        assert not d.checks and not d.writes
        data=dict(plan_id=p['id'],confirmed=True)
        if capture:
            assert p['baseline']['snapshot'].startswith('clean-')
            post(LAB+'/run',data,400)
            data['baseline_confirmed']=True
        d.run=post(LAB+'/run',data,202)
        assert post(LAB+'/run',data,202)==d.run
        d.root=LAB+'/runs/'+d.run['id']
        d.base=d.root+'/maintenance'
        d.report=d.run['readiness']['id']
        assert d.run['readiness']['status']=='queued'
        assert d.run['machines'][0]['checks']==['login','web']
        with app.db() as con:
            assert con.execute('SELECT count(*) FROM job_dependencies WHERE job_id=?',(d.report,)).fetchone()[0]==2
        return d.run

    def builds():
        for i in range(4):
            due(app)
            assert app.run_next_job()
        for m in d.run['machines']:
            job=status(app,m['job_id'])
            assert job['status']=='succeeded',job
        assert status(app,d.report)['status']=='queued' and not d.checks
        assert not d.writes
    d.initiate=initiate
    d.builds=builds
    d.post=post
    d.get=lambda: client.get(d.root,headers=auth).json
    return d


def test_guest_checks_are_fixed_and_catalogued(simple_lab):
    _,client,auth,_=simple_lab
    catalog=client.get(LAB+'/features',headers=auth).json
    for check in catalog['checks']:
        for os in ('windows','linux'):
            if check['platform'] in ('both',os):
                for step in lab_checks.steps(check['id'],os):
                    assert step['changed_when'] is False and not step.get('delegate_to')
                    if check['id']=='web':
                        args=next(v for k,v in step.items() if k.startswith('ansible.'))
                        assert args['url']=='http://127.0.0.1/' and not args['use_proxy'] and args['follow_redirects']=='none'
    for checks in (['domain'],['http://example.test'],['service:--version'],['service:a/b'],['web','web'],
                   ['service:x|echo'],[{}],'web',None,['service:'+str(i) for i in range(9)]):
        with pytest.raises(ValueError): lab_pack.write_pack(dict(version=1,name='Demo',machines=dict(web=linux(checks=checks))),{})
    assert lab_checks.steps('service:nginx','linux')[0]['ansible.builtin.command']['argv'][-1]=='nginx'
    assert 'Get-Service' in str(lab_checks.steps('service:Spooler','windows'))


def test_only_new_working_machines_allow_automatic_checkpoint(simple_lab):
    _,client,h,_=simple_lab
    for machine in (linux(settings={'purpose':'template'}),existing_role()):
        pack=import_pack(client,h,dict(app=machine),version=2)
        for choice in (True,1,'yes'):
            assert client.post(LAB+'/plan',headers=h,json=dict(pack_id=pack,baseline=choice)).status_code==400
        with pytest.raises(ValueError):
            lab_pack.write_pack(dict(version=2,name='Demo',machines=dict(app=dict(machine,checks=['login']))),{})


@pytest.mark.parametrize('windows',[True,False,'synchronous'])
def test_approved_baseline_supports_a_reviewed_reset(training,windows):
    d=training
    d.initiate(windows=windows)
    d.builds()
    if windows=='synchronous': d.error=windows
    d.app.recover_worker_state()
    assert d.app.run_next_job() and not d.app.run_next_job()
    job=status(d.app,d.report)
    assert job['status']=='succeeded',job
    result=d.get()
    assert result['readiness']['checkpoint_saved'] and not result['readiness']['stale']
    assert len(result['readiness']['results'])==4
    assert all(c['status']=='passed' for c in result['readiness']['results'])
    assert all(s not in str(result) for s in ('credential_id','PrivateFixture','answer_volume','machine_identity'))
    assert d.writes==[(303,'shutdown'),(302,'shutdown'),(302,'snapshot'),(303,'snapshot'),(302,'start'),(303,'start')]
    assert d.cleaned==(['eject','delete-iso'] if windows else [])
    assert len(d.guest_calls)==2 and all(call[-1] for call in d.guest_calls)
    d.guest_calls.clear()
    p=review(d,'reset-lab',checkpoint_id=result['baseline']['checkpoint_id'])
    finish(d,confirm(d,p),'succeeded')
    assert d.get()['readiness']['stale']
    d.post(d.root+'/readiness/plan',{},409)
    assert all(not d.app.manager.get('connections','lab:'+str(i)).get('verified_at') for i in (302,303))


@pytest.mark.parametrize('case',['login','identity','connection','disk','answer','stuck','service','drift','snapshot','protected','boot','optical'])
def test_failed_readiness_or_changed_machine_never_saves_a_restore_point(training,case):
    d=training
    d.initiate(windows=True)
    d.builds()
    d.error=case
    if case=='login':
        key=d.app.manager.get('connections','lab:302')['credential_id']
        cred=d.app.manager.get('credentials',key)
        d.app.manager.put('credentials',dict(cred,updated=0))
    if case=='connection':
        conn=d.app.manager.get('connections','lab:302')
        d.app.manager.put('connections',dict(conn,updated=0))
    if case=='identity': d.configs[302]['smbios1']='uuid='+str(uuid.uuid4())
    if case=='disk': d.configs[303]['scsi0']='other'
    if case=='boot': d.configs[302]['boot']='order=net0'
    if case=='optical': d.configs[302]['ide0']='local:iso/other.iso,media=cdrom'
    if case=='answer': d.configs[302]['sata1']='local:iso/proxmate-unattend-302-'+'a'*32+'.iso,media=cdrom'
    if case=='snapshot': d.snapshots[303]['old']=dict(name='old',snaptime=2)
    if case=='protected': d.configs[303]['protection']=1
    assert d.app.run_next_job()
    job=status(d.app,d.report)
    assert job['status']=='failed' and 'private guest reply' not in job['log'], job
    assert not d.get()['readiness']['checkpoint_saved'] and not d.app.manager.all('lab-checkpoints')
    assert not d.writes or case=='stuck' and d.writes==[(303,'shutdown'),(302,'shutdown')]
    assert 'delete-iso' not in d.cleaned
    if case in ('login','identity','connection'):
        assert [r['status'] for r in d.get()['readiness']['results']]==['failed','skipped','passed','passed']


def test_blocked_when_build_fails_and_never_captured_on_a_recheck(training):
    d=training
    d.initiate()
    d.error='build'
    while d.app.run_next_job(): pass
    assert d.get()['readiness']['status']=='blocked' and not d.checks and not d.writes
    d.post(d.root+'/readiness/plan',{},409)


def test_repeat_checks_pin_login_and_never_recapture(training):
    d=training
    d.initiate()
    d.builds()
    d.error='service'
    assert d.app.run_next_job() and d.get()['readiness']['status']=='failed'
    results=d.get()['readiness']['results']
    assert '127.0.0.1' in results[1]['hint'] and 'pg_isready' in results[3]['hint']
    assert 'hint' not in results[0] and 'private guest reply' not in str(results)
    d.error=''
    base=d.root+'/readiness'
    d.post(base+'/plan',{'baseline':True},400)
    p=d.post(base+'/plan',{})
    assert len(p['machines'])==2 and all('credential_name' in t for t in p['machines'])
    d.post(base+'/run',dict(plan_id=p['id'],confirmed=False),400)
    data=dict(plan_id=p['id'],confirmed=True)
    job=d.post(base+'/run',data,202)
    assert d.post(base+'/run',data,202)==job
    assert d.app.run_next_job() and not d.app.run_next_job()
    assert d.get()['readiness']['status']=='succeeded' and not d.get()['readiness']['checkpoint_saved']
    assert not d.writes
    p=d.post(base+'/plan',{})
    conn=d.app.manager.get('connections','lab:302')
    d.app.manager.put('connections',dict(conn,updated=0))
    d.post(base+'/run',dict(plan_id=p['id'],confirmed=True),409)


def test_readiness_and_baseline_survive_recovery_but_not_portable_import(training,tmp_path,monkeypatch):
    d=training
    d.initiate()
    d.builds()
    assert d.app.run_next_job()
    review=d.post(d.root+'/readiness/plan',dict(mode='experience'))
    job=d.post(d.root+'/readiness/run',dict(plan_id=review['id'],confirmed=True),202)
    assert d.app.run_next_job()
    expected=d.get()
    assert expected['experience']['status']=='succeeded'
    assert expected['readiness']['checkpoint_saved']
    upload=export(d.client,d.auth,'full')
    portable,_=dashboard_backup.open_archive(export(d.client,d.auth,'portable'))
    assert all(word not in str(portable) for word in ('lab-reports',d.report,expected['baseline']['checkpoint_id'],expected['id'],job['id']))
    key=d.app.app.secret_key
    other,c,h=destination(tmp_path,monkeypatch)
    assert key!=other.app.secret_key
    proof=preview(c,h,upload)
    response=c.post(PREFIX+'restore',headers=h,json=dict(**upload,review=proof['review'],confirmed=True,admin_password=ADMIN))
    assert response.status_code==200,response.json
    assert other.manager.get('lab-reports',d.report)['results']==expected['readiness']['results']
    assert other.manager.get('lab-reports',job['id'])['results']==expected['experience']['results']
    assert not other.server.read()['connected'] and not other.run_next_job()
    assert other.manager.get('lab-checkpoints',expected['baseline']['checkpoint_id'])['run_id']==expected['id']

def test_company_uses_one_domain_through_all_builds_checks_cleanup_and_reset(training):
    d=training
    design=next(b['design'] for b in lab_blueprints.catalog() if b['id']=='ad-company')
    pack=d.post(LAB+'/packs',design,201)
    secret='Fixture-setup-#123!'
    request=dict(pack_id=pack['id'],baseline=True,bindings={},secrets={},
                 values=dict(domain='orchard.example.test',employees='10',company='Orchard'))
    for machine in pack['machines']:
        key=machine['key']
        request['bindings'][key]=dict(source=SOURCE,edition=7)
        if machine.get('dns_sources'): request['bindings'][key]['dns_from']='dc01'
        request['secrets'][key]=dict(password=secret,inputs={p['key']:secret for p in machine['secret_inputs']})
    request['bindings']['dc01']['name']='primary'
    request['bindings']['files01']['name']='data'
    request['bindings']['desk01']['rdp']=True
    plan=d.post(LAB+'/plan',request)
    assert [m['key'] for m in plan['machines'] if m['plan'].get('rdp')]==['desk01']
    d.run=d.post(LAB+'/run',dict(plan_id=plan['id'],confirmed=True,risk_confirmed=True,baseline_confirmed=True),202)
    d.root=LAB+'/runs/'+d.run['id']
    d.base=d.root+'/maintenance'
    for _ in range(9):
        due(d.app)
        assert d.app.run_next_job(),[(m['key'],m['status']) for m in d.get()['machines']]
    assert not d.app.run_next_job()
    result=d.get()
    report=result['readiness']
    assert result['status']==report['status']=='succeeded',status(d.app,report['id'])
    assert report['checkpoint_saved'] and len(report['results'])==11
    workspace=d.post(d.root+'/workspace',{})
    assert workspace['practice']==dict(company='Orchard',employees=10,domain='orchard.example.test',
                                       controller='dc01',files='data')
    assert secret not in str(workspace)
    assert [m['key'] for m in result['machines'] if m.get('rdp')]==['desk01']
    assert all(row['status']=='passed' for row in report['results'])
    assert secret not in str(result)
    assert len(d.answers)==4 and d.cleaned==['eject','delete-iso']*4
    applied=[step for _,_,steps,probe in d.guest_calls if not probe for step in steps]
    members=[s['vars'] for s in applied if s.get('register')=='member_preflight']
    assert len(members)==3
    assert all((m['domain_name'],m['controller_name'],m['controller_address'])==
               ('orchard.example.test','primary','192.0.2.40') for m in members)
    contexts=[s['ansible.windows.win_powershell']['parameters'] for s in applied
              if 'Company' in s.get('ansible.windows.win_powershell',{}).get('parameters',{})]
    assert len(contexts)==3 and all(c['Company']=='Orchard' for c in contexts)
    assert contexts[0]['FilesHost']=='data' and contexts[0]['Employees']==10
    path=d.root+'/readiness'
    plan=d.post(path+'/plan',dict(mode='experience'))
    scenarios=plan['scenarios']
    assert any(t['key']=='desk01' and t['check']=='domain-path' and t['peer']=='dc01' for t in scenarios)
    assert any(t['key']=='desk01' and t['check']=='intranet' and t['peer']=='web01' for t in scenarios)
    assert any(t['key']=='desk01' and t['check']=='file-path' and t['peer']=='files01' for t in scenarios)
    assert {'policy','employee','permissions','desktop'}<={t['check'] for t in scenarios}
    assert secret not in str(plan)
    d.checks.clear()
    job=d.post(path+'/run',dict(plan_id=plan['id'],confirmed=True),202)
    assert d.app.run_next_job() and not d.app.run_next_job()
    experience=d.get()['experience']
    assert experience['id']==job['id'] and experience['status']=='succeeded' and not experience['stale']
    assert len(experience['results'])==len(scenarios)
    probes={step['name']:step['ansible.windows.win_powershell'] for steps in d.checks for step in steps}
    page=probes['Read the company intranet']
    assert page['parameters']==dict(Address='192.0.2.42',Fqdn='web01.orchard.example.test',
                                    Company='Orchard',Domain='orchard.example.test',Files='')
    assert 'Resolve-DnsName' in page['script'] and 'AllowAutoRedirect = $false' in page['script']
    assert 'Orchard' not in page['script'] and secret not in str(probes)
    assert d.get()['readiness']==report and len(d.cleaned)==8
    point=result['baseline']['checkpoint_id']
    d.guest_calls.clear()  # From this point the restore must not run guest commands.
    assert d.writes[:4]==[(vmid,'shutdown') for vmid in (305,304,303,302)]
    reset=review(d,'reset-lab',checkpoint_id=point)
    finish(d,confirm(d,reset),'succeeded')
    assert d.get()['readiness']['stale']
    assert d.get()['experience']['stale']
    assert d.writes[-4:]==[(vmid,'start') for vmid in (302,303,304,305)]

def test_recheck_rejects_login_replaced_after_confirmation_before_guest_access(training):
    d=training
    d.initiate(capture=False)
    d.builds()
    assert d.app.run_next_job()
    d.guest_calls.clear()
    d.checks.clear()
    path=d.root+'/readiness'
    plan=d.post(path+'/plan',{})
    d.post(path+'/run',dict(plan_id=plan['id'],confirmed=True),202)
    connection=d.app.manager.get('connections','lab:302')
    d.app.manager.put('connections',dict(connection,updated=connection['updated']+1))
    assert d.app.run_next_job()
    observed=d.get()['readiness']
    assert observed['status']=='failed'
    assert [r['status'] for r in observed['results']]==['failed','skipped','passed','passed']
    assert len(d.guest_calls)==len(d.checks)==1 and d.guest_calls[0][0]['vmid']==303
    assert not d.writes

@pytest.mark.parametrize('fault',['none','http','changed','credential','ip','login'])
def test_client_access_is_a_separate_pinned_review_that_never_runs_against_a_changed_target(training,fault):
    d=training
    d.initiate(capture=False)
    d.builds()
    assert d.app.run_next_job()
    before=d.get()['readiness']
    d.guest_calls.clear()
    d.checks.clear()
    path=d.root+'/readiness'
    d.post(path+'/plan',dict(mode='experience',host='elsewhere'),400)
    d.post(path+'/plan',dict(mode='invalid'),400)
    plan=d.post(path+'/plan',dict(mode='experience'))
    assert [s['check'] for s in plan['scenarios']]==['login','login','page']
    assert plan['scenarios'][2]['key']=='db' and plan['scenarios'][2]['peer']=='app'
    assert not d.checks and not d.guest_calls
    body=dict(plan_id=plan['id'],confirmed=True)
    d.post(path+'/run',dict(body,confirmed=False),400)
    if fault=='credential':
        item=d.app.manager.get('connections','lab:302')
        d.app.manager.put('connections',dict(item,updated=item['updated']+1))
        d.post(path+'/run',body,409)
        assert not d.app.run_next_job()
        return
    job=d.post(path+'/run',body,202)
    assert d.post(path+'/run',body,202)==job
    if fault=='http':d.error='service'
    if fault=='changed':d.configs[302]['vmgenid']=str(uuid.uuid4())
    if fault=='ip':d.mac='02:00:00:00:99:99'
    if fault=='login':
        item=d.app.manager.get('connections','lab:303')
        d.app.manager.put('connections',dict(item,updated=item['updated']+1))
    assert d.app.run_next_job() and not d.app.run_next_job()
    result=d.get()
    report=result['experience']
    assert result['readiness']==before
    assert result['status']=='succeeded' and report['status']==('succeeded' if fault=='none' else 'failed')
    assert not d.writes
    assert 'Never leak' not in str(report)+str(status(d.app,job['id']))
    if fault in ('changed','ip','login'):
        assert not d.checks and report['results'][-1]['status']=='skipped'
    else:
        step,=d.checks[0]
        call=step['ansible.builtin.uri']
        assert call['url']=='http://192.0.2.40/' and call['follow_redirects']=='none' and not call['use_proxy']
        assert report['results'][-1]['status']==('passed' if fault=='none' else 'failed')
    if fault=='none':
        d.guest_calls.clear()
        finish(d,confirm(d,review(d,'checkpoint')),'succeeded')
        assert d.get()['experience']['stale']
        assert d.get()['readiness']==before

def test_domain_and_iis_steps_offer_peer_tests_without_scheduling_setup_checks(training):
    d=training
    design=next(b['design'] for b in lab_blueprints.catalog() if b['id']=='ad-office')
    design['machines']=[r for r in design['machines'] if r['key']!='files01']
    for role in design['machines']:
        role.pop('checks',None)
    pack=d.post(LAB+'/packs',design,201)
    secret='Fixture-setup-#123!'
    request=dict(pack_id=pack['id'],bindings={},secrets={},values=dict(domain='spring.example.test'))
    for role in pack['machines']:
        key=role['key']
        request['bindings'][key]=dict(source=SOURCE,edition=7)
        request['secrets'][key]=dict(password=secret,inputs={p['key']:secret for p in role['secret_inputs']})
    plan=d.post(LAB+'/plan',request)
    d.run=d.post(LAB+'/run',dict(plan_id=plan['id'],confirmed=True,risk_confirmed=True),202)
    d.root=LAB+'/runs/'+d.run['id']
    for _ in range(4):
        due(d.app)
        assert d.app.run_next_job()
    run=d.get()
    assert not d.app.run_next_job() and run['status']=='succeeded' and 'readiness' not in run
    assert [m['services'] for m in run['machines']]==[['domain'],['member','web']]
    assert not any(m.get('checks') for m in run['machines'])
    web=d.post(d.root+'/workspace',{})['machines'][1]
    assert d.client.get(web['website'],headers=d.auth).location=='http://192.0.2.41/'
    plan=d.post(d.root+'/readiness/plan',dict(mode='experience'))
    assert [(t['key'],t['check'],t.get('peer')) for t in plan['scenarios']]==[
        ('dc01','login',None),('web01','login',None),('dc01','domain',None),
        ('web01','domain-path','dc01'),('dc01','page','web01')]
    d.post(d.root+'/readiness/run',dict(plan_id=plan['id'],confirmed=True),202)
    assert d.app.run_next_job() and d.get()['experience']['status']=='succeeded'
    assert 'readiness' not in d.get()
