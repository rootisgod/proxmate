"""Update checks and installs must use the approved VM identity and verified login."""
from contextlib import nullcontext
import json
import time

import pytest

import guest_tasks
import management
import update_tasks
from test_api import service
from test_guest_waits import insert, status
from test_lifecycle import recovery
from test_vm_actions import machine_lab
from vm_config import stable_identity


PREFIX='simple/updates'
SECRET='never-publish-123!'
LINUX='192.0.2.20'
WINDOWS='192.0.2.21'


@pytest.fixture
def patch_lab(machine_lab,monkeypatch):
    d=machine_lab
    m=d.app.manager
    d.fake.guests[201]['status']='running'
    d.fake.guests[202]={'status':'running','template':False}
    d.fake.configs[202]=dict(d.cfg,name='win-lab',ostype='win11',smbios1='uuid=dc145df9-7d44-4827-8a23-9c00fc276269',
                             scsi0='local-lvm:vm-202-disk-0,size=64G')
    d.targets=[]
    d.credentials=[]
    for vmid,platform,host in [(201,'linux',LINUX),(202,'windows',WINDOWS)]:
        cred=m.save('credentials',dict(platform=platform,name=platform+' login',username='guest',password=SECRET))
        d.credentials.append(cred)
        identity=stable_identity(d.fake.configs[vmid])
        d.targets.append(dict(node='pve',vmid=vmid,identity=identity))
        binding=m.prepare('connections',dict(node='pve',vmid=vmid,platform=platform,credential_id=cred['id'],
                                             host=host,verify_tls=platform!='windows',fingerprint='SHA256:'+'a'*43))
        with m.db() as con: m.save_verified(con,binding,cred,identity,{})
    original=d.fake.call
    d.win_address=WINDOWS
    def read(method,path,**kwargs):
        if path.endswith('202/agent/network-get-interfaces'):
            return dict(result=[{'ip-addresses':[{'ip-address':d.win_address}]}])
        return original(method,path,**kwargs)
    d.fake.call=read
    d.calls=[]
    def ready(binding,credential,tasks,log,readiness=False):
        assert readiness and not tasks and credential['password']==SECRET
        d.calls.append(('ready',binding['platform']))
    def guest(binding,credential,tasks,log,*,capture_updates):
        assert capture_updates and credential['password']==SECRET
        d.calls.append(('guest',binding['platform'],tasks))
        if getattr(d,'broken',None)==binding['platform']: raise RuntimeError(SECRET)
        return json.dumps(dict(available=3,changed=False,rebooted=False,reboot_required=True))
    monkeypatch.setattr(management,'run_guest',ready)
    monkeypatch.setattr(guest_tasks,'run_guest',guest)
    monkeypatch.setattr(management.socket,'create_connection',lambda *a,**kw:nullcontext())

    def inventory():
        r=d.client.get('/api/'+PREFIX,headers=d.headers)
        assert r.status_code==200,r.json
        assert not any(value in r.text for value in (SECRET,WINDOWS,LINUX,'credential_id','fingerprint','cipassword'))
        return r.json['machines']
    def plan(mode='check',**kw):
        reply=d.post(PREFIX+'/plan',dict(mode=mode,targets=d.targets)|kw)
        assert reply.status_code==200,reply.json
        assert not any(value in reply.text for value in (SECRET,WINDOWS,LINUX,'credential_id','fingerprint','cipassword'))
        return reply.json
    def run(plan,**kw):
        return d.post(PREFIX+'/run',dict(plan_id=plan['id'],confirmed=True)|kw)
    d.inventory=inventory
    d.plan=plan
    d.submit=run
    return d


def test_mixed_check_uses_verified_identities_and_no_writes(patch_lab):
    d=patch_lab
    rows=d.inventory()
    assert [r['platform'] for r in rows]==['linux','windows'] and all(r['ready'] for r in rows)
    assert all('last' not in r for r in rows)
    plan=d.plan()
    assert plan['mode']=='check' and not plan['snapshot_before'] and not plan['reboot']
    assert not d.fake.writes and not d.calls
    assert d.submit(plan,confirmed=False).status_code==400
    assert d.post('manage/run',dict(plan_id=plan['id'],confirmed=True)).status_code==400
    assert d.post('jobs',dict(action='guest-updates',plan=plan)).status_code==400
    result=d.submit(plan)
    assert result.status_code==202 and d.submit(plan).json==result.json
    assert d.app.run_next_job() and not d.app.run_next_job()
    report=d.client.get(result.json['url'],headers=d.headers).json
    assert report['status']=='succeeded' and report['operation']=='check-updates'
    assert [r['vmid'] for r in report['targets']]==[201,202] and SECRET not in str(report)
    assert all(r['last']['available']==3 and r['last']['reboot_required'] for r in d.inventory())
    assert d.submit(plan).json==result.json and not d.app.run_next_job()
    assert not d.fake.writes
    assert [a[:2] for a in d.calls]==[('ready','linux'),('guest','linux'),('ready','windows'),('guest','windows')]
    linux=d.calls[1][2]
    assert not any(set(step)&{'ansible.builtin.apt','ansible.builtin.dnf','ansible.builtin.reboot'} for step in linux)
    windows=d.calls[3][2][0]['ansible.windows.win_updates']
    assert windows==dict(state='searched',reboot=False,category_names=['SecurityUpdates','CriticalUpdates'])
    d.cfg['smbios1']='uuid=5773741c-b7cd-4f12-b728-290748e088f1'
    assert 'last' not in d.inventory()[0] and not d.inventory()[0]['ready']


@pytest.mark.parametrize('reboot',[True,False])
def test_reviewed_install_snapshots_and_rechecks_each_guest(patch_lab,reboot):
    d=patch_lab
    plan=d.plan('install',reboot=reboot)
    assert plan['snapshot_before'] and plan['reboot']==reboot
    assert len({t['snapshot'] for t in plan['targets']})==2
    assert not d.fake.writes and not d.calls
    if reboot:
        assert d.submit(plan).status_code==400
    assert d.submit(plan,targets=[]).status_code==400
    queued=d.submit(plan,reboot_confirmed=reboot)
    assert queued.status_code==202
    assert d.app.run_next_job()
    assert status(d.app,plan['id'])['status']=='succeeded',status(d.app,plan['id'])
    for i,(method,path,args) in enumerate(d.fake.writes):
        assert method=='POST' and path==f'nodes/pve/qemu/{201+i}/snapshot'
        assert args['snapname']==plan['targets'][i]['snapshot'] and args['vmstate']==0
        assert d.inventory()[i]['last']['snapshot']==args['snapname']
    assert len(d.fake.writes)==2
    linux=d.calls[1][2]
    apt=next(step for step in linux if step.get('register')=='pm_deb')
    argv=apt['ansible.builtin.command']['argv']
    assert '--no-remove' in argv and argv[0]=='apt-get' and argv[-1]=='dist-upgrade'
    assert apt['environment']['DEBIAN_FRONTEND']=='noninteractive'
    assert any('ansible.builtin.reboot' in step for step in linux)==reboot
    if reboot:
        assert next(s for s in linux if 'ansible.builtin.reboot' in s)['when']=='pm_reboot_required is true'
    assert d.calls[3][2][0]['ansible.windows.win_updates']['reboot']==reboot
    assert d.calls[3][2][0]['ansible.windows.win_updates']['state']=='installed'


@pytest.mark.parametrize('change',['new_vm','stopped','login','connection','snapshot','after_snapshot','agent','script','locked'])
def test_individual_guest_failures_do_not_affect_other_targets(patch_lab,change):
    d=patch_lab
    plan=d.plan('install')
    assert d.submit(plan).status_code==202
    if change=='new_vm': d.cfg['smbios1']='uuid=replaced'
    if change=='stopped': d.fake.guests[201]['status']='stopped'
    if change=='locked': d.cfg['lock']='backup'
    if change=='login': d.app.manager.save('credentials',dict(d.credentials[0],password='different'))
    if change=='connection':
        b=d.app.manager.get('connections','pve:201')
        d.app.manager.put('connections',dict(b,updated=time.time(),host='192.0.2.99'))
    if change=='snapshot': d.fake.snapshots.append({'name':plan['targets'][0]['snapshot']})
    if change=='after_snapshot': d.fake.wait=lambda *a: d.cfg.update(scsi0='changed')
    if change=='agent': d.win_address='192.0.2.100'
    if change=='script': d.broken='linux'
    assert d.app.run_next_job()
    job=status(d.app,plan['id'])
    assert job['status']=='failed' and SECRET not in job['log'] and '1 of 2' in job['log'],job
    failed=1 if change=='agent' else 0
    rows=d.inventory()
    assert rows[1-failed]['last']['status']=='succeeded'
    if change!='new_vm':
        assert rows[failed]['last']['status']=='failed' and 'available' not in rows[failed]['last']
    if change!='script':
        assert [c[1] for c in d.calls if c[0]=='guest']==['linux' if failed else 'windows']
    if change not in ('script','after_snapshot'):
        assert len(d.fake.writes)==1


@pytest.mark.parametrize('change',['bad_type','busy','login','connection','expired','server','wrongplan'])
def test_submission_is_bound_to_server_and_immutable_review(patch_lab,change):
    d=patch_lab
    plan=d.plan('install',snapshot_before=False)
    assert all('snapshot' not in row for row in plan['targets'])
    if change=='bad_type': plan['id']=True
    if change=='busy': insert(d.app,'active',dict(action='start',node='pve',vmid=202))
    if change=='login': d.app.manager.save('credentials',dict(d.credentials[0],password='different'))
    if change=='connection':
        b=d.app.manager.get('connections','pve:201')
        d.app.manager.put('connections',dict(b,updated=time.time()))
    if change=='expired':
        with d.app.db() as con: con.execute('UPDATE plans SET created=0')
    if change=='server':
        with d.app.db() as con:
            d.app.server.write(con,dict(d.app.server.read(),id='swapped'))
    if change=='wrongplan':
        plan=d.post('manage/plan',dict(operation='readiness',targets=d.targets)).json
    assert d.submit(plan).status_code==400
    assert not d.calls and not d.fake.writes


def test_reject_unknown_tasks_and_unverified_guests(patch_lab):
    d=patch_lab
    args=dict(mode='check',targets=d.targets)
    for change in (dict(targets=[d.targets[0]]*2),dict(mode='reboot'),dict(tasks=[]),
                   dict(targets=[dict(d.targets[0],host=WINDOWS)]),dict(snapshot_before=True),
                   dict(reboot=True),dict(mode='install',snapshot_before='yes'),dict(mode='install',reboot=1),
                   dict(targets=[dict(d.targets[0],identity='stale')]),dict(targets=[])):
        assert d.post(PREFIX+'/plan',args|change).status_code==400
    b=d.app.manager.get('connections','pve:201')
    d.app.manager.put('connections',dict(b,verified_at=None))
    assert not d.inventory()[0]['ready']
    assert d.post(PREFIX+'/plan',args).status_code==400
    assert not d.fake.writes and not d.calls


def test_only_fixed_boolean_and_integer_results_are_accepted():
    clean=dict(available=3,changed=True,rebooted=False,reboot_required=None)
    assert update_tasks.summary(json.dumps(clean))==clean
    for change in (dict(available=True),dict(available=-1),dict(available='33'),dict(available=2**32),
                   dict(changed='yes'),dict(rebooted=0),dict(reboot_required=SECRET),dict(stdout=SECRET)):
        with pytest.raises(ValueError) as err:
            update_tasks.summary(json.dumps(clean|change))
        assert SECRET not in str(err.value)
    for bad in ('',None,b'\xff',b'[]',b'{}'):
        with pytest.raises(ValueError): update_tasks.summary(bad)
