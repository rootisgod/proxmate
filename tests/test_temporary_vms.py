"""Exercise the full guided review, waiting worker, timer and delayed worker on a fake PVE."""
import time

import pytest

import host_health
import job_queue
import lifecycle
import maintenance_timers
import operations
import temporary_vms
from test_api import service
from test_guest_waits import insert, status
from test_lifecycle import recovery
from test_simple_flow import simple_lab
from test_vm_actions import machine_lab


def draft(**extra):
    return dict(os='ubuntu',name='scratch',username='ubuntu',tasks=[],**extra)


@pytest.fixture
def scratch(simple_lab, machine_lab, monkeypatch):
    d=machine_lab
    app,client,_,inv=simple_lab
    inv['nodes'][0]['node']='pve'
    inv['resources']=[inv['nodes'][0] | {'type':'node'}]
    inv['details']['pve']=inv['details'].pop('lab')
    inv['details']['pve']['storage'][0]['storage']='local-lvm'
    inv['next_id']=201
    d.cfg.update(name='scratch')
    d.fake.guests[201]['status']='running'
    d.fake.snapshots=[dict(name='current')]
    monkeypatch.setattr(operations,'Proxmox',lambda:d.fake)
    monkeypatch.setattr(operations,'execute',lambda cfg,log: {})
    monkeypatch.setattr(lifecycle,'run_guest',lambda *a,**kw:None)

    def timers():
        return client.get('/api/simple/timers',headers=d.headers).json

    def queue(action='delete'):
        opts=dict(hours=4,action=action)
        review=d.post('simple/plan',draft(temporary=opts))
        assert review.status_code==200,review.json
        assert review.json['temporary']==opts and 'private_key' not in review.text
        plan=app.manager.load_plan(review.json['id'])
        assert 'temporary' not in plan['recipe']['settings']
        assert plan['configs'][0]['vmid']==201
        run=dict(plan_id=review.json['id'],confirmed=True)
        assert d.post('simple/run',run).status_code==400
        run.update(temporary_confirmed=True)
        if action=='delete':
            for name in (None,True,'other','scratch '):
                assert d.post('simple/run',dict(run,delete_name=name)).status_code==400
            run['delete_name']='scratch'
        assert not app.run_next_job()
        result=d.post('simple/run',run)
        assert result.status_code==202,result.json
        assert d.post('simple/run',run).json==result.json
        d.job=result.json['jobs'][0]['id']
        assert app.run_next_job() and status(app,d.job)['status']=='waiting',status(app,d.job)
        assert not timers()

    def ready(action='delete'):
        queue(action)
        app.recover_worker_state()
        now=time.time()
        assert app.run_next_job()
        assert status(app,d.job)['status']=='succeeded',status(app,d.job)
        timer,=timers()
        assert timer['temporary']['build_id']==d.job and timer['temporary']['action']==action
        assert now-1<=timer['due']-4*3600<=time.time()
        assert timer['enabled'] and 'payload' not in timer and 'secret-never-show' not in str(timer)
        return timer

    d.timers=timers
    d.queue=queue
    d.ready=ready
    return d


@pytest.mark.parametrize('extra',[
    dict(temporary=None),dict(temporary=True),dict(temporary={}),
    dict(temporary=dict(hours=True,action='delete')),
    dict(temporary=dict(hours='1',action='delete')),
    dict(temporary=dict(hours=2,action='shutdown')),
    dict(temporary=dict(hours=1,action='force')),
    dict(temporary=dict(hours=1,action='shutdown',vmid=101)),
    dict(temporary=dict(hours=1,action='delete'),count=2),
    dict(temporary=dict(hours=1,action='delete'),purpose='template')])
def test_lifetime_is_only_for_one_new_working_vm(simple_lab,extra):
    app,c,h,_=simple_lab
    assert c.post('/api/simple/plan',headers=h,json=draft(**extra)).status_code==400
    assert c.post('/api/jobs',headers=h,json=dict(action='temporary-vm',node='lab',vmid=201)).status_code==400
    assert not app.run_next_job()


@pytest.mark.parametrize('action',['shutdown','delete'])
def test_timer_arms_on_success_and_expires_once(scratch,action):
    d=scratch
    t=d.ready(action)
    assert d.post('simple/machine',dict(node='pve',vmid=201)).json['temporary_timer']==t
    stored=d.app.manager.get('maintenance-timers',t['id'])
    warnings=list(host_health.timer_checks([stored],t['due']-3600))
    assert bool(warnings)==(action=='delete')
    assert job_queue.target_ids(stored['payload'])=={201}
    maintenance_timers.tick(d.app.manager,t['due']-1)
    assert not d.app.run_next_job()
    maintenance_timers.tick(d.app.manager,t['due'])
    maintenance_timers.tick(d.app.manager,t['due'])
    assert d.post('simple/timers/cancel',dict(id=t['id'],confirmed=True)).status_code==400
    assert d.app.run_next_job()
    result=d.client.get('/api/jobs/'+t['id'],headers=d.headers).json
    assert result['status']=='succeeded',result
    assert result['operation']=='temporary-'+action and 'secret-never-show' not in str(result)
    assert not d.app.run_next_job() and not d.timers()[0]['enabled']
    assert d.fake.writes[0]==('POST','nodes/pve/qemu/201/status/shutdown',{'forceStop':0,'timeout':120})
    if action=='delete':
        assert d.fake.writes[1:]==[('DELETE','nodes/pve/qemu/201',{})]
        assert not d.app.manager.find('connections','pve:201')
    else:
        assert len(d.fake.writes)==1 and d.fake.guests[201]['status']=='stopped'
        assert d.app.manager.find('connections','pve:201')
    assert d.app.manager.all('credentials')


@pytest.mark.parametrize('change',['protection','lock','template','identity','name','disk','snapshot','device','memory','lost'])
def test_expiry_rechecks_before_even_requesting_shutdown(scratch,change):
    d=scratch
    t=d.ready()
    if change=='protection': d.fake.guests[201]['protection']=1
    if change=='lock': d.cfg['lock']='backup'
    if change=='template': d.cfg['template']=1
    if change=='identity': d.cfg['smbios1']='uuid=other'
    if change=='name': d.cfg['name']='renamed'
    if change=='disk': d.cfg['unused0']='local-lvm:vm-201-disk-3'
    if change=='snapshot': d.fake.snapshots.append({'name':'new'})
    if change=='device': d.cfg['usb0']='host=whatever'
    if change=='memory': d.cfg['memory']=8192
    if change=='lost': del d.fake.guests[201]
    maintenance_timers.tick(d.app.manager,t['due'])
    assert d.app.run_next_job() and status(d.app,t['id'])['status']=='failed'
    assert not d.fake.writes and not d.app.run_next_job()


def test_configuration_changes_during_shutdown_block_removal(scratch):
    d=scratch
    t=d.ready()
    def change(*args):
        d.cfg.update(protection=1)
    d.fake.wait=change
    maintenance_timers.tick(d.app.manager,t['due'])
    assert d.app.run_next_job() and status(d.app,t['id'])['status']=='failed'
    assert len(d.fake.writes)==1 and d.fake.guests[201]['status']=='stopped'


@pytest.mark.parametrize('reason',['incomplete','storage','failed','collision'])
def test_failed_build_never_arms_a_timer(scratch,monkeypatch,reason):
    d=scratch
    d.queue()
    if reason=='incomplete':
        with d.app.db() as con: con.execute('UPDATE job_waits SET deadline=0')
    if reason=='storage': d.cfg.update(scsi0='local-lvm:vm-201-disk-1,size=24G')
    def fail(*args,**kwargs):
        raise ValueError('fixture interrupted')
    if reason=='failed': monkeypatch.setattr(d.app.simple,'finish_build',fail)
    if reason=='collision':
        arm=maintenance_timers.arm
        def rollback(*args,**kwargs):
            arm(*args,**kwargs)
            fail()
        monkeypatch.setattr(maintenance_timers,'arm',rollback)
    assert d.app.run_next_job() and status(d.app,d.job)['status']=='failed'
    assert not d.timers() and not d.fake.writes


def test_extend_is_bound_to_latest_due_then_keep(scratch):
    d=scratch
    t=d.ready()
    args=dict(id=t['id'],confirmed=True,hours=24,due=t['due'])
    endpoint='simple/timers/extend'
    for extra in (dict(hours=True),dict(confirmed=False),dict(due=0),dict(action='shutdown')):
        assert d.post(endpoint,args|extra).status_code==400
    updated=d.post(endpoint,args)
    assert updated.status_code==200 and updated.json['due']==t['due']+86400
    assert d.post(endpoint,args).status_code==400
    maintenance_timers.tick(d.app.manager,t['due'])
    assert not d.app.run_next_job()
    assert not d.post('simple/timers/cancel',dict(id=t['id'],confirmed=True)).json['enabled']
    assert d.post(endpoint,args|dict(due=updated.json['due'])).status_code==400
    maintenance_timers.tick(d.app.manager,updated.json['due'])
    assert not d.app.run_next_job() and not d.fake.writes


def test_busy_and_missed_expiry_is_not_replayed(scratch):
    d=scratch
    t=d.ready()
    insert(d.app,'in-use',dict(action='start',node='pve',vmid=201))
    maintenance_timers.tick(d.app.manager,t['due'])
    assert d.timers()[0]['enabled']
    maintenance_timers.tick(d.app.manager,t['due']+901)
    assert 'Missed' in d.timers()[0]['outcome'] and not d.fake.writes
    assert d.client.get('/api/jobs/'+t['id'],headers=d.headers).status_code==404


def test_delete_requires_disks_specific_to_this_build():
    cfg=dict(vmid=201,data_disks=[{'slot':'sata2'}])
    actual=dict(sata0='pool:201/vm-201-disk-0.qcow2,size=64G',sata2='pool:vm-201-disk-1',
                efidisk0='pool:vm-201-disk-2',tpmstate0='pool:vm-201-disk-3',
                ide2='local:iso/windows.iso,media=cdrom')
    assert set(temporary_vms.allocation(cfg,actual))==set(actual)-{'ide2'}
    for additional in (dict(sata0='pool:vm-302-disk-0'),dict(sata2='/dev/sdb'),dict(args='opaque'),
                       dict(unused0='pool:vm-201-disk-7'),dict(scsi0='pool:vm-201-disk-7')):
        with pytest.raises(ValueError): temporary_vms.allocation(cfg,actual|additional)
