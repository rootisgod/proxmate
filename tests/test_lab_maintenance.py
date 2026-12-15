"""Exercise deployment maintenance through the authenticated API and real queue."""
import copy
import json
import uuid

import pytest

import dashboard_backup
import maintenance_timers
import operations
from test_api import service
from test_dashboard_backup import ADMIN, PREFIX, destination, export, preview
from test_lab_power import lab, plan as power, confirm as switch, finish
from test_lab_runs import existing_lab
from test_simple_flow import simple_lab
from vm_config import machine_identity


@pytest.fixture
def room(lab,monkeypatch):
    d=lab
    d.base=d.url.removesuffix('/power')+'/maintenance'
    d.snapshots={k:{} for k in d.configs}
    d.files={}
    d.changed_uuid=False
    d.count=0

    class Storage(operations.Proxmox):
        def call(self,method,path,**params):
            parts=path.split('/')
            vmid=int(parts[3])
            assert vmid!=201, 'Never touch an existing machine'
            if len(parts)>4 and parts[4]!='snapshot':
                return super().call(method,path,**params)
            if method=='GET':
                if parts[-1]=='config':
                    return copy.deepcopy(d.files[vmid,parts[-2]])
                return [dict(name='current')]+list(d.snapshots[vmid].values())
            assert len(d.waits)==len(d.writes)
            if len(parts)==4:
                assert method=='DELETE' and not params and d.statuses[vmid]['status']=='stopped'
                action='delete'
            elif method=='DELETE':
                assert not params
                action='remove-snapshot'
            elif parts[-1]=='rollback':
                assert method=='POST' and params==dict(start=0) and d.statuses[vmid]['status']=='stopped'
                action='restore'
            else:
                assert method=='POST' and params['vmstate']==0
                assert all(s['status']=='stopped' for s in d.statuses.values())
                action='snapshot'
            d.writes.append((vmid,action))
            self.task=parts,params
            return f'UPID:{vmid}'

        def wait(self,node,upid,log):
            vmid,action=d.writes[-1]
            if action in ('start','shutdown'):
                return super().wait(node,upid,log)
            d.waits.append(vmid)
            if d.fail==vmid:
                raise RuntimeError('private server response')
            parts,params=self.task
            if action=='delete':
                del d.resources[vmid], d.statuses[vmid], d.configs[vmid]
            elif action=='remove-snapshot':
                del d.snapshots[vmid][parts[-1]]
            elif action=='snapshot':
                name=params['snapname']
                d.count+=1
                d.snapshots[vmid][name]=dict(name=name,description=params['description'],snaptime=d.count,vmstate=0)
                d.files[vmid,name]=copy.deepcopy(d.configs[vmid])
            elif action=='restore':
                d.configs[vmid]=dict(d.files[vmid,parts[-2]],vmgenid=str(uuid.uuid4()))
                if d.changed_uuid:
                    d.configs[vmid]['smbios1']='uuid='+str(uuid.uuid4())
            d.after_task()

    monkeypatch.setattr(operations,'Proxmox',Storage)
    d.run=d.client.get(d.url.removesuffix('/power'),headers=d.auth).json
    return d


def running(d,*ids):
    for vmid in ids:
        d.statuses[vmid]['status']=d.resources[vmid]['status']='running'


def state(d):
    result=d.client.get(d.base,headers=d.auth)
    assert result.status_code==200 and 'uuid=' not in result.text
    return result.json


def review(d,operation,status=200,**values):
    response=d.client.post(d.base+'/plan',json={'operation':operation,**values},headers=d.auth)
    assert response.status_code==status,response.json
    assert all(x not in response.text for x in ['uuid=','vmgenid','machine_identity','private server response'])
    return response.json


def confirm(d,p,status=202,**values):
    data=dict(plan_id=p['id'],confirmed=True)
    if p['dangerous']:
        data.update(risk_confirmed=True,confirmation=p['confirmation'])
    data.update(values)
    res=d.client.post(d.base+'/run',json=data,headers=d.auth)
    assert res.status_code==status,res.json
    return res.json


def checkpoint(d):
    p=review(d,'checkpoint',snapshot='clean',description='Before testing')
    assert not p['dangerous'] and p['machines'][-1]['action']=='existing'
    finish(d,confirm(d,p),'succeeded')
    checkpoint,=state(d)['checkpoints']
    assert checkpoint['snapshot']=='clean'
    return checkpoint['id']


def test_lab_restart_tracks_only_previously_running_machines(room):
    d=room
    running(d,202,204)
    p=power(d,'restart')
    assert [t['action'] for t in p['machines']]==['existing','restart','unchanged','restart']
    result=finish(d,switch(d,p),'succeeded')
    assert result['operation']=='restart'
    assert d.writes==[(204,'shutdown'),(202,'shutdown'),(202,'start'),(204,'start')]
    assert d.statuses[203]['status']=='stopped'


def test_reset_verifies_then_stops_restores_and_starts_created_vms_only(room):
    d=room
    ident=checkpoint(d)
    d.writes.clear()
    d.waits.clear()
    running(d,202,204)
    p=review(d,'reset-lab',checkpoint_id=ident)
    assert p['snapshot']=='clean' and p['dangerous'] and p['machines'][-1]['action']=='existing'
    confirm(d,p,400,risk_confirmed=False)
    confirm(d,p,400,confirmation='other')
    assert not d.writes
    job=confirm(d,p)
    assert confirm(d,p)==job
    result=finish(d,job,'succeeded')
    assert result['operation']=='reset-lab'
    assert d.writes==[(204,'shutdown'),(202,'shutdown'),(202,'restore'),(203,'restore'),(204,'restore'),
                      (202,'start'),(203,'start'),(204,'start')]
    assert all(s['status']=='running' for s in d.statuses.values())
    assert confirm(d,p)==job and not d.app.run_next_job()
    # A second reset resolves the guest generations proved by the first.
    finish(d,confirm(d,review(d,'reset-lab',checkpoint_id=ident)),'succeeded')


@pytest.mark.parametrize('case',['disk','after_review','swapped_snapshot','stale_power','stop','restore','wrong_uuid'])
def test_reset_failure_never_starts_a_partial_lab(room,case):
    d=room
    ident=checkpoint(d)
    running(d,202,203,204)
    d.writes.clear()
    d.waits.clear()
    if case=='disk':
        d.configs[204]['scsi1']='disks:vm-204-disk-1'
        review(d,'reset-lab',409,checkpoint_id=ident)
        assert not d.writes
        return
    job=confirm(d,review(d,'reset-lab',checkpoint_id=ident))
    if case=='after_review': d.configs[202]['memory']=8192
    if case=='swapped_snapshot': d.snapshots[202]['clean']['snaptime']+=5
    if case=='stale_power': d.statuses[204]['status']='stopped'
    if case=='stop': d.fail=204
    if case=='wrong_uuid': d.changed_uuid=True
    if case=='restore':
        def fail_during_restore():
            if d.writes[-1]==(202,'restore'): d.fail=203
        d.after_task=fail_during_restore
    finish(d,job,'failed')
    assert all(action!='start' for _,action in d.writes)
    if case in ('after_review','swapped_snapshot','stale_power'): assert not d.writes
    if case=='stop': assert not any(action=='restore' for _,action in d.writes)
    if case in ('restore','wrong_uuid'): assert d.writes[-1][1]=='restore'


def test_lab_checkpoint_with_power_cycle_and_verified_generation_change(room):
    d=room
    running(d,202,204)
    ident=checkpoint(d)
    assert d.writes==[(204,'shutdown'),(202,'shutdown'),(202,'snapshot'),(203,'snapshot'),(204,'snapshot'),
                      (202,'start'),(204,'start')]
    review(d,'restore-checkpoint',409,checkpoint_id=ident)
    finish(d,switch(d,power(d,'shutdown')),'succeeded')
    before=machine_identity(d.configs[202])
    d.app.manager.put('connections',dict(id='lab:202',machine_identity=before,verified_at=1,updated=1,credential_revision=1))
    d.configs[202]['memory']=2500
    p=review(d,'restore-checkpoint',checkpoint_id=ident)
    assert p['dangerous'] and p['confirmation']==d.run['name']
    confirm(d,p,400,confirmation='not this lab')
    confirm(d,p,400,risk_confirmed=False)
    job=confirm(d,p)
    assert confirm(d,p)==job
    result=finish(d,job,'succeeded')
    assert result['operation']=='restore-checkpoint' and len(result['targets'])==3
    assert d.writes[-3:]==[(202,'restore'),(203,'restore'),(204,'restore')]
    assert 'memory' not in d.configs[202] and machine_identity(d.configs[202])!=before
    assert not d.app.manager.get('connections','lab:202').get('verified_at')
    assert len(d.app.manager.all('lab-generations'))==3
    assert power(d)['machines'][0]['action']=='start'
    p=review(d,'delete-checkpoint',checkpoint_id=ident)
    assert p['confirmation']=='clean'
    finish(d,confirm(d,p),'succeeded')
    assert not state(d)['checkpoints'] and not any(d.snapshots.values())
    assert not d.guest_calls


@pytest.mark.parametrize('change',['missing','timestamp','drive','generation','power','protection','wrong_uuid'])
def test_lab_restore_preflights_every_snapshot_and_ownership_before_any_write(room,change):
    d=room
    ident=checkpoint(d)
    job=confirm(d,review(d,'restore-checkpoint',checkpoint_id=ident))
    if change=='missing':d.snapshots[204].clear()
    if change=='timestamp':d.snapshots[204]['clean']['snaptime']+=1
    if change=='drive':d.files[204,'clean']['scsi0']='disks:other'
    if change=='generation':d.configs[204]['vmgenid']=str(uuid.uuid4())
    if change=='power':running(d,204)
    if change=='protection':d.configs[204]['protection']=1
    if change=='wrong_uuid':d.changed_uuid=True
    finish(d,job,'failed')
    assert [vmid for vmid,action in d.writes if action=='restore']==([202] if change=='wrong_uuid' else [])
    assert not d.app.manager.all('lab-generations')


def test_newer_checkpoint_still_works_after_its_parent_is_deleted(room):
    d=room
    older=checkpoint(d)
    for cfg in d.configs.values():
        cfg['parent']='clean'
    finish(d,confirm(d,review(d,'checkpoint',snapshot='next')),'succeeded')
    newer=next(c['id'] for c in state(d)['checkpoints'] if c['snapshot']=='next')
    finish(d,confirm(d,review(d,'delete-checkpoint',checkpoint_id=older)),'succeeded')
    for vmid in d.configs:
        d.files[vmid,'next'].pop('parent')
    d.files[203,'next']['cores']=8
    review(d,'restore-checkpoint',409,checkpoint_id=newer)
    del d.files[203,'next']['cores']
    finish(d,confirm(d,review(d,'restore-checkpoint',checkpoint_id=newer)),'succeeded')
    assert d.writes[-3:]==[(202,'restore'),(203,'restore'),(204,'restore')]


@pytest.mark.parametrize('operation',['delete-snapshot','delete-vm'])
def test_inventory_review_explains_and_reconciles_an_individual_lab_change(room,operation):
    d=room
    ident=checkpoint(d)
    timer=confirm(d,review(d,'auto-shutdown',after_hours=3))['timer']
    timeline='/api/manage/snapshots/lab/202'
    def points():
        res=d.client.get(timeline,headers=d.auth)
        assert res.status_code==200 and 'machine_identity' not in res.text
        return [r['checkpoint'] for r in res.json if 'checkpoint' in r]
    assert points()==[dict(name=d.run['name'],id=ident,run_id=d.run['id'])]
    d.configs[202]['vmgenid']=str(uuid.uuid4())
    assert not points()
    d.configs[202].pop('vmgenid')
    settings=dict(snapshot='clean') if operation=='delete-snapshot' else {}
    review_body=dict(operation=operation,targets=[dict(node='lab',vmid=202)],**settings)
    response=d.client.post('/api/manage/plan',headers=d.auth,json=review_body)
    assert response.status_code==200,response.json
    plan=response.json
    assert plan['dangerous'] and d.run['name'] in ' '.join(plan['notes'])
    answer=dict(plan_id=plan['id'],confirmed=True,risk_confirmed=True,confirmation=plan.get('confirmation'))
    job=d.client.post('/api/manage/run',headers=d.auth,json=answer)
    assert job.status_code==202,job.json
    finish(d,job.json,'succeeded')
    assert not state(d)['checkpoints']
    assert 'clean' in d.snapshots[203] and 'clean' in d.snapshots[204]
    pending=d.app.manager.get('maintenance-timers',timer['id'])['enabled']
    if operation=='delete-snapshot':
        assert not points() and pending and 'clean' not in d.snapshots[202]
        power(d)
    else:
        assert 202 not in d.configs and not pending
        power(d,status=409)
        retry=review(d,'delete-lab')
        assert next(r['action'] for r in retry['machines'] if r['vmid']==202)=='removed'
        finish(d,confirm(d,retry),'succeeded')
        assert not d.configs


def test_partial_checkpoint_never_becomes_a_restore_point(room):
    d=room
    d.fail=203
    finish(d,confirm(d,review(d,'checkpoint',snapshot='point')),'failed')
    assert not state(d)['checkpoints'] and list(d.snapshots[202])==['point']
    review(d,'checkpoint',409,snapshot='point')
    assert d.writes==[(202,'snapshot'),(203,'snapshot')]


def test_reviewed_delete_only_stopped_owned_guests_and_keep_run_history(room):
    d=room
    running(d,202)
    review(d,'delete-lab',409)
    finish(d,switch(d,power(d,'shutdown')),'succeeded')
    p=review(d,'delete-lab')
    assert [r['action'] for r in p['machines']]==['existing','delete-lab','delete-lab','delete-lab']
    assert p['machines'][1]['disks']==['scsi0 · disks:vm-204-disk-0']
    confirm(d,p,400,risk_confirmed=False)
    confirm(d,p,400,confirmation='different lab')
    d.fail=203
    finish(d,confirm(d,p),'failed')
    assert len(d.configs)==2
    review(d,'checkpoint',409)
    d.fail=None
    retry=review(d,'delete-lab')
    assert retry['machines'][1]['action']=='removed'
    finish(d,confirm(d,retry),'succeeded')
    run=d.client.get(d.url.removesuffix('/power'),headers=d.auth).json
    assert run['retired_at'] and run['removed']==['web','api','db']
    assert not d.configs and not d.guest_calls
    assert d.app.manager.find('lab-packs',d.run['pack_id']) and d.app.manager.all('credentials')
    review(d,'delete-lab',409)
    power(d,status=409)


@pytest.mark.parametrize('scenario',['expiry','shutdown','cancel','missed','modified','busy','shutdown_failure'])
def test_lab_timers_cannot_extend_or_repeat_approval(room,scenario):
    d=room
    p=review(d,'auto-shutdown' if scenario=='shutdown' else 'expire-lab',after_hours=2)
    if scenario!='shutdown':
        confirm(d,p,400,risk_confirmed=False)
        assert p['confirmation']==d.run['name']
    timer=confirm(d,p)['timer']
    assert timer['id']==p['id'] and confirm(d,p)['timer']==timer
    assert state(d)['timers']==[timer]
    run=d.client.get(d.url.removesuffix('/power'),headers=d.auth).json
    assert run['shutdown_at' if scenario=='shutdown' else 'expires_at']==timer['due']
    running(d,202,204)
    if scenario=='cancel':
        result=d.client.post('/api/simple/timers/cancel',headers=d.auth,json=dict(id=timer['id'],confirmed=True))
        assert result.status_code==200 and not confirm(d,p)['timer']['enabled']
    if scenario=='modified':
        d.snapshots[202]['new']=dict(name='new',snaptime=42)
    if scenario=='busy':
        switch(d,power(d,'start'))
    if scenario=='shutdown_failure':
        d.fail=202
    due=timer['due']
    maintenance_timers.tick(d.app.manager,due-1)
    assert not d.writes
    maintenance_timers.tick(d.app.manager,due+(901 if scenario=='missed' else 0))
    if scenario=='busy':
        assert state(d)['timers'][0]['enabled'] and not d.writes
        return
    assert not state(d)['timers'][0]['enabled']
    maintenance_timers.tick(d.app.manager,due+1)
    if scenario in ('cancel','missed'):
        assert not d.app.run_next_job() and not d.writes
        return
    status='failed' if scenario in ('modified','shutdown_failure') else 'succeeded'
    finish(d,dict(url='/api/jobs/'+timer['id']),status)
    if scenario=='modified':
        assert not d.writes
    else:
        assert d.writes[:2]==[(204,'shutdown'),(202,'shutdown')]
        assert (len(d.configs)==0)==(scenario=='expiry')
    assert not confirm(d,p)['timer']['enabled'] and not d.app.run_next_job()


def test_lab_maintenance_rejects_unrelated_plans_extra_fields_and_server_switch(room):
    d=room
    for action,data in [('delete-lab',{'vmid':201}),('checkpoint',{'expires_in_hours':1}),
            ('restore-checkpoint',{}),('expire-lab',{'after_hours':True}),('auto-shutdown',{'after_hours':0})]:
        review(d,action,400,**data)
    p=review(d,'delete-lab')
    switch(d,p,400)
    confirm(d,dict(power(d),dangerous=False),400)
    assert d.client.post(d.base+'/run',headers={**d.auth,'X-Proxmate-Server':'other'},
                         json=dict(plan_id=p['id'],confirmed=True)).status_code==409
    assert not d.app.run_next_job() and not d.writes


def test_full_recovery_rekeys_lab_history_without_activating_a_timer(room,tmp_path,monkeypatch):
    d=room
    ident=checkpoint(d)
    finish(d,confirm(d,review(d,'restore-checkpoint',checkpoint_id=ident)),'succeeded')
    timer=confirm(d,review(d,'auto-shutdown',after_hours=24))['timer']
    full=export(d.client,d.auth,'full')
    portable,_=dashboard_backup.open_archive(export(d.client,d.auth,'portable'))
    assert all(value not in json.dumps(portable) for value in (ident,timer['id'],d.run['id'],'lab-generations'))
    original_key=d.app.app.secret_key
    app,client,headers=destination(tmp_path,monkeypatch)
    assert app.app.secret_key!=original_key
    before=preview(client,headers,full)
    response=client.post(PREFIX+'restore',headers=headers,json=dict(**full,review=before['review'],confirmed=True,admin_password=ADMIN))
    assert response.status_code==200,response.json
    assert app.manager.get('lab-checkpoints',ident)['run_id']==d.run['id']
    assert len(app.manager.all('lab-generations'))==3
    assert not app.manager.get('maintenance-timers',timer['id'])['enabled']
    assert not app.server.read()['connected'] and not app.run_next_job()

def test_rebuild_suggestions_only_include_previous_creation_placement(room):
    d=room
    res=d.client.get(d.url.removesuffix('/power')+'/setup',headers=d.auth)
    assert res.status_code==200,res.json
    body=res.json
    assert body['pack_id']==d.run['pack_id'] and body['run_id']==d.run['id']
    assert set(body['bindings'])=={'db','api','web'}
    for key,hints in body['bindings'].items():
        assert hints['node']=='lab' and hints['name']==key
        assert set(hints)=={'name','node','storage','bridge','iso_storage'}
    assert not any(word in res.text for word in ('vmid','password','credential','username','tools','private_key'))
    assert not d.writes and not d.app.run_next_job()
