"""Exercise review, immutable queue claims and worker writes against a disposable PVE."""
import copy
import time
from types import SimpleNamespace

import pytest

import maintenance_timers
import operations
from test_api import service
from test_lifecycle import recovery
from vm_config import machine_identity


TARGET = {'node':'pve','vmid':201}
ISO = 'local:iso/rescue.iso'
GIB = 1024**3


@pytest.fixture
def machine_lab(recovery):
    app,client,headers,fake = recovery
    cfg = fake.configs[201]
    cfg.update(smbios1='uuid=597fbd35-9199-4abc-bc48-2a53d62595cf', cores=2, memory=4096, ostype='l26',
               scsi0='local-lvm:vm-201-disk-0,size=24G',net0=cfg['net0']+',firewall=1,queues=4',
               ide2='none,media=cdrom', boot='order=scsi0;ide2;net0',agent=1,
               description='Test guest', tags='lab;team-1',cipassword='secret-never-show')
    original = fake.call
    fake.isos = [dict(volid=ISO,size=1073741824,ctime=1)]
    fake.snapshots = [dict(name='baseline',snaptime=1234,description='Working network',vmstate=0),dict(name='current',parent='baseline')]
    fake.stores = [dict(storage='local-lvm',active=1,content='images',avail=100*GIB),
                   dict(storage='local',active=1,content='iso,backup',avail=50*GIB)]
    fake.bridges = [dict(iface='vmbr0',type='bridge',active=1),dict(iface='vmbr1',type='bridge',active=1)]
    def call(method,path,**kwargs):
        if method=='GET':
            if path=='cluster/nextid':return '202'
            if path.endswith('/network'):return copy.deepcopy(fake.bridges)
            if path.endswith('/storage'):return copy.deepcopy(fake.stores)
            if path.endswith('/content') and kwargs.get('content')=='iso':return copy.deepcopy(fake.isos)
            if path.endswith('/snapshot'):return copy.deepcopy(fake.snapshots)
            if path.endswith('/rrddata'):
                assert kwargs['cf']=='AVERAGE'
                return [dict(time=2,cpu=.25,mem=201,netout=18),dict(time=1,cpu=0),dict(time=3,mem=float('nan'))]
        if path.endswith('/resize'):
            assert kwargs['digest']==cfg['digest']
            cfg[kwargs['disk']] = cfg[kwargs['disk']].split(',')[0]+',size='+kwargs['size']
        if method=='POST' and path.endswith('/config'):
            assert kwargs['digest']==cfg['digest']
            for k,v in kwargs.items():
                if isinstance(v,str) and v.startswith('local-lvm:') and v.split(':')[1].isdigit():
                    kwargs[k]=f"local-lvm:vm-201-disk-1,size={v.split(':')[1]}G"
        if method=='POST' and path.endswith('/snapshot'):
            fake.snapshots.insert(0,dict(name=kwargs['snapname'],snaptime=int(time.time()),description=kwargs.get('description',''),vmstate=0))
        if method=='DELETE':
            if '/snapshot/' in path:
                fake.snapshots[:]=[s for s in fake.snapshots if s['name']!=path.split('/')[-1]]
            else:
                assert path=='nodes/pve/qemu/201' and not kwargs
                fake.guests.pop(201)
            fake.writes.append((method,path,kwargs))
            return 'UPID:remove'
        return original(method,path,**kwargs)
    fake.call=call
    def post(path,data):
        return client.post('/api/'+path,headers=headers,json=data)
    def review(op,**values):
        return post('manage/plan',dict(operation=op,targets=[TARGET],**values))
    def submit(plan,**confirm):
        return post('manage/run',dict(plan_id=plan['id'],confirmed=True,**confirm))
    def execute(plan,**confirm):
        response=submit(plan,**confirm)
        assert response.status_code==202,response.json
        assert app.run_next_job()
        return client.get(response.json['url'],headers=headers).json
    return SimpleNamespace(**locals())


def test_machine_data_and_real_metric_gaps_are_safe(machine_lab):
    d = machine_lab
    r = d.post('simple/machine',TARGET)
    assert r.status_code==200 and 'secret-never-show' not in r.text
    hardware=r.json['hardware']
    assert hardware['boot_order']==['scsi0','ide2','net0'] and hardware['networks'][0]['mac']=='AA:BB:CC:DD:EE:FF'
    assert next(i for i in hardware['drives'] if i['slot']=='scsi0')['size']==24*GIB
    args=dict(TARGET,identity=r.json['identity'])
    rows=d.post('simple/machine/metrics',args).json['samples']
    assert [i['cpu'] for i in rows]==[0,.25,None] and rows[-1]['mem'] is None
    for values in [dict(identity='other'),dict(timeframe='forever')]:
        assert d.post('simple/machine/metrics',dict(args,**values)).status_code==400
    assert not d.fake.writes


def test_machine_editor_choices_are_live_and_bound_to_a_verified_vm(machine_lab):
    d=machine_lab
    d.fake.isos.append(dict(volid='local:iso/proxmate-unattend-vm.iso'))
    def options(kind,identity=machine_identity(d.cfg)):
        return d.post('simple/machine/options',{**TARGET,'identity':identity,'for':kind})
    assert options('network','previous').status_code==400
    assert options('media').json['isos']==[{'volid':ISO}]
    assert options('network').json['network']==d.fake.bridges
    assert options('restore-backup').json['next_id']==202
    assert options('add-disk').json['storage']==[d.fake.stores[0]]
    assert not d.fake.writes


def test_resize_from_machine_page_pins_the_configuration(machine_lab):
    d=machine_lab
    details=d.post('simple/machine',TARGET).json
    plan=d.review('resize',identity=details['identity'],revision=details['hardware']['revision'],cores=4,memory=4096).json
    d.cfg['cores']=6
    assert d.execute(plan)['status']=='failed'
    assert not d.fake.writes


@pytest.mark.parametrize('operation,settings,expected',[
    ('settings',dict(name='renamed',description='',tags=['dev','vm'],onboot=False),('name','renamed')),
    ('boot-order',dict(order=['ide2','scsi0']),('boot','order=ide2;scsi0')),
    ('network',dict(slot='net0',bridge='vmbr1',vlan=35,connected=False),
        ('net0','virtio=AA:BB:CC:DD:EE:FF,firewall=1,queues=4,bridge=vmbr1,tag=35,link_down=1')),
    ('media',dict(slot='ide2',iso=ISO),('ide2',ISO+',media=cdrom')),
    ('add-disk',dict(slot='scsi1',storage='local-lvm',size_gib=16),('scsi1','local-lvm:vm-201-disk-1,size=16G')),
    ('expand-disk',dict(slot='scsi0',size_gib=32),('scsi0','local-lvm:vm-201-disk-0,size=32G')),
])
def test_review_run_retry_and_exact_hardware_write(machine_lab,operation,settings,expected):
    d=machine_lab
    result=d.review(operation,settings=settings,identity=machine_identity(d.cfg))
    assert result.status_code==200,result.json
    plan=result.json
    assert plan['changes'] and not d.fake.writes and 'secret-never-show' not in result.text
    if plan['dangerous']:assert d.submit(plan).status_code==400
    job=d.execute(plan,risk_confirmed=True)
    assert job['status']=='succeeded', job['log']
    assert d.cfg[expected[0]]==expected[1]
    if operation=='settings':
        assert 'description' not in d.cfg and d.cfg['onboot']==0 and d.cfg['tags']=='dev;vm'
    if operation=='media':
        eject=d.review('media',settings=dict(slot='ide2',iso=None)).json
        assert d.execute(eject)['status']=='succeeded' and d.cfg['ide2']=='none,media=cdrom'
    assert d.submit(plan,risk_confirmed=True).json['id']==job['id'] and not d.app.run_next_job()


@pytest.mark.parametrize('operation,values',[
    ('settings',dict(hookscript='/tmp/demo')),
    ('settings',dict(tags=['a;b'])),
    ('network',dict(slot='net0',bridge='vmbr2',vlan=1,connected=True)),
    ('network',dict(slot='net0',bridge='vmbr0',vlan=4095,connected=True)),
    ('network',dict(slot='net0',bridge='vmbr1',vlan=None,connected='false')),
    ('boot-order',dict(order=['scsi2'])),
    ('media',dict(slot='scsi0',iso=ISO)),
    ('media',dict(slot='ide2',iso='local:iso/not-there.iso')),
    ('add-disk',dict(slot='scsi1',storage='local-lvm',size_gib=230)),
    ('add-disk',dict(slot='scsi0',storage='local-lvm',size_gib=8)),
    ('expand-disk',dict(slot='scsi0',size_gib=12)),
    ('expand-disk',dict(slot='ide2',size_gib=60)),
])
def test_rejected_changes_have_no_side_effects(machine_lab,operation,values):
    d=machine_lab
    assert d.review(operation,settings=values).status_code==400
    assert not d.fake.writes and not d.app.run_next_job()


def test_worker_rechecks_media_and_current_hardware_and_conflicting_jobs(machine_lab):
    d=machine_lab
    assert d.review('settings',settings=dict(name='new'),identity='stale').status_code==400
    first=d.review('media',settings=dict(slot='ide2',iso=ISO)).json
    second=d.review('settings',settings=dict(description='hello')).json
    d.fake.isos[0]['ctime']=999
    assert d.submit(first).status_code==202
    assert d.submit(second).status_code==400 and d.review('delete-vm').status_code==400
    assert d.app.run_next_job()
    d.cfg['net0']+=',tag=50'
    assert d.execute(second)['status']=='failed'
    assert not d.fake.writes


def test_restart_is_graceful_and_a_protected_vm_cannot_be_deleted(machine_lab):
    d=machine_lab
    assert d.review('restart').status_code==400
    d.fake.guests[201]['status']='running'
    assert d.review('delete-vm').status_code==400
    assert d.execute(d.review('restart').json)['status']=='succeeded'
    assert d.fake.writes==[('POST','nodes/pve/qemu/201/status/reboot',dict(timeout=120))]
    d.fake.guests[201]['status']='stopped'
    d.cfg['protection']=1
    assert d.review('delete-vm').status_code==400
    assert d.review('delete-snapshot',snapshot='baseline').status_code==400


def test_delete_requires_matching_confirmation_and_keeps_credentials(machine_lab):
    d=machine_lab
    d.app.manager.put('connections',dict(id='pve:201',machine_identity=machine_identity(d.cfg),credential_id='shared'))
    d.app.manager.put('credentials',dict(id='shared',name='Kept',platform='linux'))
    plan=d.review('delete-vm').json
    assert 'baseline' in str(plan['changes']) and 'vm-201-disk' in str(plan['changes'])
    assert d.submit(plan,confirmation='DELETE 201').status_code==400
    assert d.submit(plan,confirmation='DELETE 202',risk_confirmed=True).status_code==400
    d.fake.snapshots.append(dict(name='extra',snaptime=500))
    assert d.execute(plan,risk_confirmed=True,confirmation='DELETE 201')['status']=='failed' and not d.fake.writes
    plan=d.review('delete-vm').json
    assert d.execute(plan,risk_confirmed=True,confirmation=plan['confirmation'])['status']=='succeeded'
    assert not d.fake.guests and d.fake.writes==[('DELETE','nodes/pve/qemu/201',{})]
    assert d.app.manager.get('credentials','shared')['name']=='Kept' and not d.app.manager.find('connections','pve:201')


@pytest.mark.parametrize('action',['remove','renamed','cancel','late','protected'])
def test_snapshot_expiry_is_single_use_and_never_deletes_a_replacement(machine_lab,action):
    d=machine_lab
    assert d.review('snapshot',snapshot='current').status_code==400
    assert d.review('snapshot',snapshot='baseline').status_code==400
    plan=d.review('snapshot',snapshot='before-upgrade',description='working',expires_in_hours=24).json
    assert plan['dangerous'] and d.submit(plan).status_code==400
    assert d.execute(plan,risk_confirmed=True)['status']=='succeeded'
    entries=d.client.get('/api/manage/snapshots/pve/201',headers=d.headers).json
    item=next(r for r in entries if r['name']=='before-upgrade')
    timers=d.client.get('/api/simple/timers',headers=d.headers)
    assert len(timers.json)==1 and 'payload' not in timers.text
    assert item['timer_id']==timers.json[0]['id']
    now=item['expires_at']
    maintenance_timers.tick(d.app.manager,now-1)
    assert not d.app.run_next_job()
    if action=='renamed':d.fake.snapshots[0]['snaptime']+=1
    if action=='protected':d.cfg['protection']=1
    if action=='cancel':
        assert d.post('simple/timers/cancel',dict(id=item['timer_id'],confirmed=True)).status_code==200
    if action=='late':now+=901
    maintenance_timers.tick(d.app.manager,now)
    maintenance_timers.tick(d.app.manager,now)
    assert bool(d.app.run_next_job())==(action not in ('late','cancel'))
    assert not d.app.run_next_job()
    removed=any(w[0]=='DELETE' for w in d.fake.writes)
    assert removed==(action=='remove')
    assert not d.app.manager.get('maintenance-timers',item['timer_id'])['enabled']


def test_vm_removal_retires_only_the_matching_guests_expiry(machine_lab):
    d=machine_lab
    manager=d.app.manager
    plan=d.review('snapshot',snapshot='temporary',expires_in_hours=3).json
    assert d.execute(plan,risk_confirmed=True)['status']=='succeeded'
    timer,=manager.all('maintenance-timers')
    timeline='/api/manage/snapshots/pve/201'
    generation=d.cfg['vmgenid']
    d.cfg['vmgenid']='replacement'
    assert 'expires_at' not in d.client.get(timeline,headers=d.headers).text
    d.cfg['vmgenid']=generation
    other=copy.deepcopy(timer)
    other.update(id='other',scope=other['scope']+'-other')
    other['payload']['plan']['targets'][0]['machine']='another-vm'
    manager.put('maintenance-timers',other)
    assert d.execute(d.review('delete-vm').json,risk_confirmed=True,confirmation='DELETE 201')['status']=='succeeded'
    assert manager.get('maintenance-timers','other')['enabled']
    retired=manager.get('maintenance-timers',timer['id'])
    assert not retired['enabled'] and retired['outcome']=='VM removed'


def test_restore_refuses_a_changed_snapshot_or_running_guest(machine_lab):
    d=machine_lab
    plan=d.review('restore',snapshot='baseline').json
    d.fake.snapshots[0]['description']='new'
    assert d.execute(plan,risk_confirmed=True)['status']=='failed' and not d.fake.writes
    d.fake.guests[201]['status']='running'
    assert d.review('restore',snapshot='baseline').status_code==400
    d.fake.guests[201]['status']='stopped'
    assert d.execute(d.review('restore',snapshot='baseline').json,risk_confirmed=True)['status']=='succeeded'
    assert d.fake.writes[-1]==('POST','nodes/pve/qemu/201/snapshot/baseline/rollback',dict(start=0))
