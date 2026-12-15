"""Exercise the deployed lab view, task successors, continuation and partial cleanup."""
import uuid
from types import SimpleNamespace

import pytest

import dashboard_backup
import management
import operations
from test_api import service
from test_dashboard_backup import ADMIN, PREFIX, destination, export, preview
from test_guest_waits import due
from test_lab_maintenance import room, review, confirm, finish
from test_lab_power import lab
from test_lab_readiness import training
from test_lab_runs import existing_lab, existing_input, existing_role, import_pack, LAB, linux
from test_simple_flow import simple_lab


@pytest.fixture
def broken(training, monkeypatch):
    d=training
    pack=import_pack(d.client,d.auth,{
        'data':linux(tasks=[{'run':'linux-package','version':1,'with':{'package':'curl'}}],checks=['login']),
        'web':linux(after=['data'],checks=['web']), 'app':linux(after=['web']),
        'other':linux()})
    plan=d.post(LAB+'/plan',dict(pack_id=pack,bindings={'web':{'name':'frontend'}}))
    d.run=d.post(LAB+'/run',dict(plan_id=plan['id'],confirmed=True,risk_confirmed=True),202)
    d.root=LAB+'/runs/'+d.run['id']
    d.base=d.root+'/maintenance'
    original=management.run_guest
    def fail(connection,credential,steps,log,*args,**kwargs):
        if any('ansible.builtin.package' in s for s in steps):
            raise RuntimeError('Fixture package failure')
        return original(connection,credential,steps,log,*args,**kwargs)
    monkeypatch.setattr(management,'run_guest',fail)
    def drain():
        for _ in range(18):
            due(d.app)
            if not d.app.run_next_job(): return
        pytest.fail('Queue did not drain')
    d.drain=drain
    drain()
    monkeypatch.setattr(management,'run_guest',original)
    d.guest_calls.clear()
    d.roles=lambda: {m['key']:m for m in d.get()['machines']}
    assert {k:r['status'] for k,r in d.roles().items()}==dict(data='failed',other='succeeded',web='blocked',app='blocked')
    return d


def repair(d):
    role=d.roles()['data']
    retry=role['retry']
    assert retry['remaining']==1 and retry['started']
    review=d.post('/api/simple/recovery/plan',dict(job_id=retry['job_id'],target=retry['target']))
    job=d.post('/api/manage/run',dict(plan_id=review['id'],confirmed=True,risk_confirmed=True),202)
    assert d.roles()['data']['status']=='queued'
    d.drain()
    after=d.roles()['data']
    assert after['status']=='succeeded' and after['job_id']==role['job_id']
    assert after['last_attempt']==job['id']
    assert d.client.get(role['url'],headers=d.auth).json['status']=='failed'
    assert d.get()['status']=='failed' and d.get()['can_continue']
    d.guest_calls.clear()


def test_repair_then_resume_only_unstarted_with_new_jobs_and_original_proof(broken):
    d=broken
    path=d.root+'/continue'
    d.post(path+'/plan',{},409)
    repair(d)
    before=d.roles()
    preview=d.post(path+'/plan',{})
    assert [m['key'] for m in preview['machines']]==['web','app']
    assert 'password' not in str(preview).lower() and not d.app.run_next_job()
    body=dict(plan_id=preview['id'],confirmed=True,risk_confirmed=True)
    d.post(path+'/run',dict(body,confirmed=False),400)
    resumed=d.post(path+'/run',body,202)
    assert d.post(path+'/run',body,202)==resumed
    for key,m in d.roles().items():
        if key in ('data','other'): assert m==before[key]
        else: assert m['job_id']!=before[key]['job_id'] and m['previous_jobs']==[before[key]['job_id']]
    d.drain()
    complete=d.get()
    assert complete['status']=='succeeded' and complete['readiness']['status']=='succeeded',complete
    assert len(d.resources)==7
    assert not d.writes and not d.app.run_next_job()
    assert d.client.get(before['app']['url'],headers=d.auth).json['status']=='blocked'


@pytest.mark.parametrize('case',['vmid','identity','credential','concurrent','drift'])
def test_continuation_rechecks_boundaries(broken,case):
    d=broken
    repair(d)
    path=d.root+'/continue'
    def change():
        db=d.roles()['data']['vmid']
        web=d.roles()['web']['vmid']
        if case=='vmid':
            d.resources[web]=dict(vmid=web,node='lab',name='replacement',type='qemu',status='running')
        elif case=='credential':
            with d.app.db() as con:
                payload=con.execute('SELECT payload FROM jobs WHERE id=?',(d.roles()['web']['job_id'],)).fetchone()[0]
            cred=d.app.manager.get('credentials',d.app.decode_payload(payload)['plan']['config']['bootstrap']['credential_id'])
            d.app.manager.put('credentials',dict(cred,updated=cred['updated']+1))
        else:
            d.configs[db]['smbios1']='uuid='+str(uuid.uuid4())
    if case in ('vmid','identity'):
        change()
        d.post(path+'/plan',{},409)
    else:
        a=d.post(path+'/plan',{})
        b=d.post(path+'/plan',{})
        def submit(p,status):
            d.post(path+'/run',dict(plan_id=p['id'],confirmed=True,risk_confirmed=True),status)
        if case=='credential':
            change()
            submit(a,409)
        else:
            submit(a,202)
            if case=='concurrent':
                submit(b,409)
                return
            change()
            d.drain()
            assert d.roles()['web']['status']=='failed' and not d.roles()['web']['owned']
    assert not d.app.run_next_job() and not d.writes


def test_partial_shutdown_and_cleanup_keep_successful(broken):
    d=broken
    rows=d.roles()
    db,other=[rows[k]['vmid'] for k in ('data','other')]
    p=review(d,'shutdown-partial')
    assert {m['key'] for m in p['machines'] if m['action']=='shutdown-partial'}=={'data','other'}
    finish(d,confirm(d,p),'succeeded')
    assert set(d.writes)=={(db,'shutdown'),(other,'shutdown')}
    p=review(d,'delete-partial',scope='failed')
    assert {m['key'] for m in p['machines'] if m['action']=='delete-partial'}=={'data'}
    confirm(d,p,400,confirmation='wrong name')
    confirm(d,p,400,risk_confirmed=False)
    finish(d,confirm(d,p),'succeeded')
    assert d.get()['removed']==['data'] and 'retry' not in d.roles()['data']
    assert d.writes[-1]==(db,'delete') and other in d.resources
    finish(d,confirm(d,review(d,'delete-partial',scope='all')),'succeeded')
    assert d.writes[-1]==(other,'delete') and d.get()['retired_at']


def test_partial_cleanup_expires_after_a_repair(broken):
    d=broken
    pending=review(d,'delete-partial',scope='all')
    repair(d)
    finish(d,confirm(d,pending),'failed')
    assert not d.writes


def test_recovery_survives_complete_backup_only(broken,tmp_path,monkeypatch):
    d=broken
    repair(d)
    path=d.root+'/continue'
    plan=d.post(path+'/plan',{})
    d.post(path+'/run',dict(plan_id=plan['id'],confirmed=True,risk_confirmed=True),202)
    d.drain()
    expected=d.get()
    full=export(d.client,d.auth,'full')
    portable,_=dashboard_backup.open_archive(export(d.client,d.auth,'portable'))
    assert not any(field in str(portable) for field in (expected['id'],plan['id'],d.roles()['data']['last_attempt']))
    key=d.app.app.secret_key
    other,c,h=destination(tmp_path,monkeypatch)
    assert key!=other.app.secret_key
    proof=preview(c,h,full)
    restore=c.post(PREFIX+'restore',headers=h,json=dict(**full,review=proof['review'],confirmed=True,admin_password=ADMIN))
    assert restore.status_code==200,restore.json
    with other.db() as con:
        actual=other.labs.status(con,other.manager.get('lab-runs',expected['id']))
    assert actual==expected and not other.run_next_job()


@pytest.mark.parametrize('drift',[False,True])
def test_existing_successor_requires_fresh_approval_and_rechecks_target(existing_lab,monkeypatch,drift):
    app,c,h,cfg,vm,calls=existing_lab
    second=dict(vm,vmid=206,name='second')
    extra=dict(cfg,name='second',vmgenid=str(uuid.uuid4()),scsi0='disks:vm-206-disk-0')
    class Guests(operations.Proxmox):
        def __init__(self):self.session=SimpleNamespace(close=lambda:None)
        def resources(self): return super().resources()+[second]
        def call(self,method,path,**kw):
            if '/206/' in path and path.endswith('/config'):return dict(extra)
            if '/206/' in path and path.endswith('/agent/network-get-interfaces'):
                return {'result':[{'ip-addresses':[{'ip-address-type':'ipv4','ip-address':'192.0.2.25'}]}]}
            return super().call(method,path,**kw)
    monkeypatch.setattr(operations,'Proxmox',Guests)
    pack=import_pack(c,h,{'tools':existing_role(),'other':existing_role(after=['tools'])},version=2)
    request=existing_input(pack)
    request['bindings']['other']=dict(node='lab',vmid=206)
    request['secrets']['other']=request['secrets']['tools']
    def post(path,body,code=200):
        response=c.post(path,headers=h,json=body)
        assert response.status_code==code,response.json
        return response.json
    plan=post(LAB+'/plan',request)
    body=dict(plan_id=plan['id'],confirmed=True,existing_confirmed=True)
    run=post(LAB+'/run',body,202)
    root=LAB+'/runs/'+run['id']
    original=management.run_guest
    def failure(b,cred,t,log,readiness=False):
        if not readiness: raise RuntimeError('Failed task')
    monkeypatch.setattr(management,'run_guest',failure)
    while app.run_next_job(): pass
    monkeypatch.setattr(management,'run_guest',original)
    machine=c.get(root,headers=h).json['machines'][0]
    retry=post('/api/simple/recovery/plan',dict(job_id=machine['job_id'],target='lab:201'))
    post('/api/manage/run',dict(plan_id=retry['id'],confirmed=True,risk_confirmed=True),202)
    assert app.run_next_job()
    continuation=post(root+'/continue/plan',{})
    assert continuation['existing'] and [m['key'] for m in continuation['machines']]==['other']
    body=dict(plan_id=continuation['id'],confirmed=True,risk_confirmed=True)
    post(root+'/continue/run',body,400)
    calls.clear()
    post(root+'/continue/run',dict(body,existing_confirmed=True),202)
    if drift: extra['vmgenid']=str(uuid.uuid4())
    assert app.run_next_job()
    assert c.get(root,headers=h).json['status']==('failed' if drift else 'succeeded')
    assert [b['vmid'] for b,_,_,probe in calls if not probe]==([] if drift else [206])
    assert not app.run_next_job()


def test_live_workspace_reads_only_matching_guests_and_rechecks_websites(training):
    d=training
    d.initiate(capture=False)
    d.builds()
    assert d.app.run_next_job()
    path=d.root+'/workspace'
    d.post(path,dict(host='other'),400)
    current=lambda:d.post(path,{})['machines']
    site,db=current()
    assert site['match']=='matched' and site['platform']=='linux' and site['verified_at']
    assert site['address']=='192.0.2.40' and site['identity']!=site['reviewed_identity']
    assert db['address']=='192.0.2.41' and 'website' not in db
    visit=lambda:d.client.get(site['website'],headers=d.auth)
    assert visit().location=='http://192.0.2.40/'
    assert d.client.get(d.root+'/website?job_id='+db['job_id'],headers=d.auth).status_code==404
    record=d.app.manager.get('lab-runs',d.run['id'])
    record['machines'][0]['address']='192.0.2.90'
    d.app.manager.put('lab-runs',record)
    changed=current()[0]
    assert changed['address_changed'] and 'address' not in changed and 'verified_at' not in changed
    assert visit().status_code==409
    del record['machines'][0]['address']
    d.app.manager.put('lab-runs',record)
    d.mac='02:00:00:00:00:01'
    assert 'address' not in current()[0] and visit().status_code==409
    d.resources[302]['status']='stopped'
    assert current()[0]['power']=='stopped' and visit().status_code==409
    d.resources[302]['status']='running'
    d.configs[302]['smbios1']='uuid='+str(uuid.uuid4())
    assert current()[0]==dict(key='app',job_id=site['job_id'],match='changed')
    assert visit().status_code==409
    assert not d.writes


def test_partial_cleanup_never_includes_existing_and_checks_all_before_shutdown(room):
    d=room
    failed=d.run['machines'][1]
    with d.app.db() as con:
        con.execute("UPDATE jobs SET status='failed' WHERE id=?",(failed['job_id'],))
    p=review(d,'delete-partial',scope='all')
    assert p['machines'][0]['action']=='existing'
    job=confirm(d,p)
    d.configs[202]['scsi0']='replacement'
    finish(d,job,'failed')
    assert not d.writes


@pytest.mark.parametrize('changed',[False,True])
def test_retry_setup_only_repeats_wait_and_never_creates_again(training,changed):
    d=training
    d.initiate(capture=False)
    assert d.app.run_next_job()
    with d.app.db() as con:
        con.execute('UPDATE job_waits SET deadline=0 WHERE vmid=302')
    for _ in range(3):
        due(d.app)
        assert d.app.run_next_job()
    failed=d.get()['machines'][0]
    assert failed['retry_setup'] and failed['owned'] and failed['status']=='failed'
    original=d.configs[302].copy()
    path=d.root+'/continue'
    plan=d.post(path+'/plan',dict(setup=failed['key']))
    assert plan['machines'][0]['setup']
    body=dict(plan_id=plan['id'],confirmed=True,risk_confirmed=True)
    retry=d.post(path+'/run',body,202)
    assert retry['machines'][0]['status']=='waiting'
    assert d.post(path+'/run',body,202)==retry
    if changed:
        d.configs[302]['scsi0']='replacement'
    due(d.app)
    assert d.app.run_next_job()
    result=d.get()
    assert result['machines'][0]['job_id']==failed['job_id']
    assert result['machines'][0]['last_attempt']==plan['id']
    if changed:
        assert result['status']=='failed' and not d.app.manager.find('connections','lab:302')
        return
    assert result['status']=='succeeded' and result['can_continue']
    assert d.configs[302]==original
    checks=d.post(path+'/plan',{})
    assert checks['checks'] and not checks['machines']
    d.post(path+'/run',dict(body,plan_id=checks['id']),202)
    assert d.app.run_next_job() and not d.app.run_next_job()
    assert d.get()['readiness']['status']=='succeeded'
