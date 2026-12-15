"""Address planning, guest boot media and a disposable model of a single-node SDN API."""
import io
import json
from pathlib import Path
import shutil
import subprocess
from contextlib import nullcontext
from types import SimpleNamespace

import pycdlib
import pytest
import yaml

import bootstrap
import dashboard_backup
import lab_sdn
import operations
from test_api import service
from test_dashboard_backup import ADMIN, PREFIX, destination, export, preview
from test_lab_maintenance import room, review, confirm, finish
from test_lab_power import lab
from test_lab_readiness import training
from test_lab_runs import existing_lab, import_pack, LAB, linux, SOURCE
from test_guest_waits import due
from test_simple_flow import simple_lab


@pytest.fixture
def private(training,monkeypatch):
    d=training
    d.command=[]
    d.fault=''
    d.staged={}
    d.applied={}
    d.locked=False
    d.lock='mock-private-lock'
    d.attached=False
    d.members=[]
    d.bridge_reads=0
    class Provider(operations.Proxmox):
        def ssh(self):
            return nullcontext(self)
        def exec_command(self,command,timeout):
            if command==lab_sdn.BRIDGE_INFO:
                d.bridge_reads+=1
                bridges=[]
                if d.applied and (d.fault!='slow' or d.bridge_reads>1):
                    ip='10.77.41.2' if d.fault=='incorrect' else d.applied['subnet']['gateway']
                    bridges=[dict(ifname=d.applied['vnet']['vnet'],flags=['UP','NO-CARRIER'],
                                  addr_info=[dict(family='inet',local=ip,prefixlen=24)])]
                data='lab\n'+json.dumps(bridges)
            else:
                assert command==lab_sdn.HOST_INFO
                routes=[dict(dst='default'),dict(dst='192.168.50.0/24'),dict(dst='10.77.40.0/24')]
                data='lab\n192.168.50.20 42310 192.168.50.10 22\n'+json.dumps(routes)
            stream=io.BytesIO(data.encode())
            stream.channel=SimpleNamespace(recv_exit_status=lambda:42 if d.fault=='unsupported' else int(d.fault=='interfaces'))
            return None,stream,None
        def call(self,method,path,**kw):
            if path=='cluster/status':
                items=[dict(type='node',name='lab',online=1,local=1)]
                if d.members:
                    items.append(dict(type='cluster',nodes=1,quorate=int(d.fault!='quorum')))
                if d.fault=='cluster':items.append(dict(type='node',name='other',online=0,local=0))
                return items
            if path=='cluster/config/nodes':
                return [dict(name=name) for name in d.members]
            if path=='nodes/lab/network':return [dict(iface='vmbr0')]
            if path.endswith('/config') and method=='GET':
                result=super().call(method,path,**kw)
                if d.attached and kw.get('current')==1:
                    return dict(result,net1='virtio=02:00:00:00:00:01,bridge='+d.bridge)
                return result
            if not path.startswith('cluster/sdn'):return super().call(method,path,**kw)
            path=path.removeprefix('cluster/sdn').strip('/')
            if method=='GET':
                assert kw in ({'pending':1},{'running':1})
                if d.fault=='pending' and path=='zones':return [dict(zone='other',state='new')]
                cfg=d.applied
                if path.endswith('zones'):return [cfg['zone']] if cfg else []
                if path.endswith('vnets'):return [cfg['vnet']] if cfg else []
                if path.endswith('subnets'):return [cfg['subnet']] if cfg else []
                if path.startswith('zones/'):return cfg['zone']
                return cfg['vnet']
            d.command.append((method,path))
            if path=='lock':
                assert not d.locked and kw=={'allow-pending':0}
                if d.fault=='lock':raise RuntimeError('pending')
                d.locked=True
                d.staged=d.applied.copy()
                return d.lock
            assert d.locked and kw.pop('lock-token')==d.lock
            if path=='rollback':
                assert kw=={'release-lock':1}
                d.locked=False
                d.staged={}
                return
            if path=='':
                assert method=='PUT' and kw=={'release-lock':1}
                d.applied=d.staged
                d.locked=False
                if d.fault=='outcome':raise RuntimeError('private failure '+d.lock)
                return 'UPID:apply'
            if method=='DELETE':
                key=next(k for k in d.staged if path.endswith('/'+d.staged[k][k]))
                del d.staged[key]
                return
            if path=='zones':
                assert kw['type']=='simple' and kw['nodes']=='lab'
                d.staged['zone']=kw
            elif path=='vnets':
                assert kw['type']=='vnet' and kw['zone']==d.staged['zone']['zone']
                if d.fault=='stage':raise RuntimeError(d.lock)
                d.staged['vnet']=kw
            else:
                assert path=='vnets/'+d.staged['vnet']['vnet']+'/subnets'
                assert kw['type']=='subnet' and kw['subnet']=='10.77.41.0/24'
                kw['subnet']=d.staged['zone']['zone']+'-10.77.41.0-24'
                d.staged['subnet']=kw
        def wait(self,node,upid,log):
            if upid=='UPID:apply':
                assert node=='lab' and not d.locked
                return
            return super().wait(node,upid,log)
    monkeypatch.setattr(operations,'Proxmox',Provider)
    d.network=dict(mode='isolated',management='192.168.50.20',subnet='10.77.41.0/24',internet=False)
    pack=import_pack(d.client,d.auth,{'a':dict(os='windows',source=dict(kind='iso'))})
    d.request=dict(pack_id=pack,network=d.network,bindings={'a':dict(source=SOURCE,edition=7)},
                   secrets={'a':dict(password='Sample-test#249!')})
    def deploy():
        plan=d.post(LAB+'/plan',d.request)
        assert not d.command and not d.app.run_next_job()
        d.bridge=plan['network']['bridge']
        approval=dict(plan_id=plan['id'],confirmed=True)
        d.post(LAB+'/run',approval,400)
        d.run=d.post(LAB+'/run',dict(approval,network_confirmed=True),202)
        d.root=LAB+'/runs/'+d.run['id']
        d.base=d.root+'/maintenance'
        assert d.run['network_status']=='queued' and d.run['machines'][0]['address']=='10.77.41.10'
        assert not d.command and d.app.run_next_job()
        return d.get()
    d.deploy=deploy
    return d


def test_create_private_network_before_guest_then_remove_only_when_empty(private):
    d=private
    suggestion=d.post(LAB+'/network',dict(node='lab'))
    assert suggestion['subnet']=='10.77.41.0/24' and suggestion['management']=='192.168.50.20'
    assert suggestion['via']=='192.168.50.10'
    assert d.deploy()['network_status']=='succeeded' and not d.locked
    assert d.command==[('POST','lock'),('POST','zones'),('POST','vnets'),('POST','vnets/'+d.bridge+'/subnets'),('PUT','')]
    assert d.applied['subnet']['snat']==0 and d.applied['subnet']['gateway']=='10.77.41.1'
    assert d.app.run_next_job()
    due(d.app)
    assert d.app.run_next_job() and d.get()['status']=='succeeded'
    with d.app.db() as con:
        payload=d.app.manager.decode(con.execute('SELECT payload FROM jobs WHERE id=?',(d.run['machines'][0]['job_id'],)).fetchone()[0])
    cfg=operations.validate(payload['plan']['config'])
    boot=cfg['bootstrap']
    assert boot['host']=='10.77.41.10' and boot['management_cidr']=='192.168.50.20/32' and cfg['bridge']==d.bridge
    assert "Set-ProxmateAddress '10.77.41.10' 24 '10.77.41.1' '192.168.50.20/32' ''" in bootstrap.windows_script(boot)
    route=d.root+'/network'
    d.post(route+'/plan',{},409)
    d.statuses[302]['status']=d.resources[302]['status']='stopped'
    finish(d,confirm(d,review(d,'delete-lab')),'succeeded')
    d.attached=True
    d.post(route+'/plan',{},409)
    d.attached=False
    plan=d.post(route+'/plan',{})
    request=dict(plan_id=plan['id'],confirmed=True,confirmation=d.bridge)
    d.post(route+'/run',dict(request,confirmation='wrong'),400)
    job=d.post(route+'/run',request,202)
    assert d.post(route+'/run',request,202)==job
    assert d.app.run_next_job() and not d.app.run_next_job()
    assert d.get()['network']['removed_at'] and not d.applied
    assert [m for m,p in d.command[-5:]]==['POST','DELETE','DELETE','DELETE','PUT']
    assert d.post(route+'/run',request,202)==job


def test_one_member_cluster_can_use_the_same_checked_network_workflow(private):
    private.members=['lab']
    assert private.post(LAB+'/network',dict(node='lab'))['subnet']=='10.77.41.0/24'
    assert private.deploy()['network_status']=='succeeded'


@pytest.mark.parametrize('members,fault',[(['lab','offline-node'],''),(['elsewhere'],''),(['lab'],'quorum')])
def test_single_visible_node_with_other_members_or_without_quorum_is_not_safe(private,members,fault):
    private.members=members
    private.fault=fault
    assert 'dedicated bridge' in private.post(LAB+'/network',dict(node='lab'),409)['error']
    private.post(LAB+'/plan',private.request,409)
    assert not private.command


def test_cluster_membership_is_rechecked_after_network_review(private):
    d=private
    d.members=['lab']
    plan=d.post(LAB+'/plan',d.request)
    d.members.append('second')
    run=d.post(LAB+'/run',dict(plan_id=plan['id'],confirmed=True,network_confirmed=True),202)
    assert d.app.run_next_job() and not d.app.run_next_job()
    result=d.client.get(LAB+'/runs/'+run['id'],headers=d.auth).json
    assert result['network_status']=='failed' and result['machines'][0]['status']=='blocked'
    assert not d.command and not d.writes


@pytest.mark.parametrize('fault',['lock','stage','outcome'])
def test_network_failure_never_builds_a_guest_and_never_leaks_lock_or_rolls_back_unknown_commit(private,fault):
    d=private
    d.fault=fault
    result=d.deploy()
    assert result['network_status']=='failed' and result['machines'][0]['status']=='blocked'
    assert not d.app.run_next_job() and not d.writes
    assert d.lock not in d.client.get('/api/jobs/'+result['network_job'],headers=d.auth).text
    assert (('POST','rollback') in d.command)==(fault=='stage')
    assert (('PUT','') in d.command)==(fault=='outcome')
    assert not d.locked


@pytest.mark.parametrize('fault',['interfaces','cluster','pending','unsupported'])
def test_unknown_or_unrelated_pending_network_changes_prevent_review(private,fault):
    d=private
    d.fault=fault
    if fault=='unsupported':
        assert 'dedicated bridge' in d.post(LAB+'/network',dict(node='lab'),409)['error']
    d.post(LAB+'/plan',d.request,409)
    assert not d.command and not d.app.run_next_job()


def test_private_network_detects_drift_before_guest_creation(private):
    d=private
    d.network.update(internet=True,dns='1.1.1.1')
    d.deploy()
    assert d.applied['subnet']['snat']==1
    d.applied['vnet']['alias']='some other network'
    assert d.app.run_next_job() and not d.app.run_next_job()
    assert d.get()['status']=='failed' and not d.get()['machines'][0]['owned']
    assert not d.answers and not d.writes


def test_private_network_records_follow_complete_recovery_only(private,tmp_path,monkeypatch):
    d=private
    d.deploy()
    assert d.app.run_next_job()
    due(d.app)
    assert d.app.run_next_job()
    expected=d.get()
    assert expected['status']=='succeeded'
    upload=export(d.client,d.auth,'full')
    portable,_=dashboard_backup.open_archive(export(d.client,d.auth,'portable'))
    assert all(value not in str(portable) for value in (expected['network_job'],d.bridge,d.network['subnet'],d.network['management']))
    source_key=d.app.app.secret_key
    other,c,h=destination(tmp_path,monkeypatch)
    assert other.app.secret_key!=source_key
    proof=preview(c,h,upload)
    restored=c.post(PREFIX+'restore',headers=h,json=dict(**upload,review=proof['review'],confirmed=True,admin_password=ADMIN))
    assert restored.status_code==200,restored.json
    with other.db() as con:
        actual=other.labs.status(con,other.manager.get('lab-runs',expected['id']))
    assert actual==expected and not other.server.read()['connected'] and not other.run_next_job()


@pytest.mark.parametrize('changes,code',[
    ({'first':'10.77.41.1'},400),({'subnet':'192.0.2.0/24'},400),({'management':'10.77.41.5'},400),
    ({'subnet':'10.77.40.0/24'},409),({'subnet':'10.77.41.5/24'},400),({'dns':'8.8.8.8'},400),
    ({'internet':'yes'},400),({'bridge':'vmbr0'},400),({'first':'10.77.41.255'},400)])
def test_bad_network_cannot_be_approved(private,changes,code):
    private.network.update(changes)
    private.post(LAB+'/plan',private.request,code)
    assert not private.command


def test_dedicated_cloud_address_plan_rejects_overlapping_approvals_and_writes_nocloud_media(simple_lab,tmp_path):
    app,c,h,inv=simple_lab
    inv['details']['lab']['network'].append(dict(type='bridge',iface='vmbr1'))
    pack=import_pack(c,h,{'a':linux(),'b':linux()})
    request=dict(pack_id=pack,network=dict(mode='dedicated',bridge='vmbr1',subnet='10.40.0.0/24',
                 first='10.40.0.80',gateway='10.40.0.1',dns='10.40.0.2'),
                 bindings={k:dict(bridge='vmbr1') for k in ('a','b')})
    review=c.post(LAB+'/plan',headers=h,json=request)
    assert review.status_code==200,review.json
    network=review.json['network']
    assert network['addresses']==dict(a='10.40.0.80',b='10.40.0.81')
    config=app.manager.load_plan(review.json['id'])['machines'][0]['build']['configs'][0]
    boot=operations.validate(config)['bootstrap']
    seed=tmp_path/'cloud.iso'
    bootstrap.cloud_seed(seed,'lab','ssh-ed25519 Test','lab01',fixed=boot['fixed'])
    iso=pycdlib.PyCdlib()
    iso.open(str(seed))
    try:
        output=io.BytesIO()
        iso.get_file_from_iso_fp(output,joliet_path='/network-config')
        adapter=yaml.safe_load(output.getvalue())['ethernets']['lan']
    finally:iso.close()
    assert adapter=={'addresses':['10.40.0.80/24'],'match':{'name':'e*'},'dhcp4':False,
        'nameservers':{'addresses':['10.40.0.2']},'routes':[{'to':'0.0.0.0/0','via':'10.40.0.1'}]}
    for k in ('a','b'):request['bindings'][k]['name']='test-'+k
    second=c.post(LAB+'/plan',headers=h,json=request).json
    def queue(plan):return c.post(LAB+'/run',headers=h,json=dict(plan_id=plan['id'],confirmed=True,network_confirmed=True))
    assert queue(review.json).status_code==202
    assert queue(second).status_code in (400,409)
    assert c.post(LAB+'/plan',headers=h,json=request).status_code==409


def test_guest_network_rejects_input_as_script():
    with pytest.raises(ValueError):
        bootstrap.windows_script(dict(management_cidr='192.0.2.1/32',fixed=dict(
            address="10.77.1.10/24'; stop",gateway='10.77.1.1')))


def test_guest_address_setup_with_simulated_windows_adapter(tmp_path):
    shell=shutil.which('powershell.exe') or shutil.which('pwsh')
    if not shell:
        pytest.skip('PowerShell required')
    fixed=dict(address='10.77.40.10/24',gateway='10.77.40.1',route='192.168.1.2/32')
    script=bootstrap.windows_script(dict(management_cidr=fixed['route'],fixed=fixed))
    helper=script[script.index('function Set-ProxmateAddress'):script.index('function Enable-ProxmateWinRM')]
    (tmp_path/'address.ps1').write_text(helper,encoding='utf-8-sig')
    harness=Path(__file__).with_name('lab_address_check.ps1').resolve()
    result=subprocess.run([shell,'-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',str(harness)],
                          cwd=tmp_path,capture_output=True,text=True,timeout=30)
    assert result.returncode==0, result.stderr


def test_delete_uses_query_parameters_for_sdn_lock():
    calls=[]
    def send(method,url,**kwargs):
        calls.append((method,kwargs['params'],kwargs['data']))
        return SimpleNamespace(status_code=200,json=lambda:dict(data=None))
    client=object.__new__(operations.Proxmox)
    client.url='https://example.test'
    client.session=SimpleNamespace(request=send)
    token={'lock-token':'example'}
    client.call('DELETE','cluster/sdn/zones/example',**token)
    client.call('PUT','cluster/sdn',**token)
    assert calls==[('DELETE',token,None),('PUT',None,token)]


def test_private_network_waits_for_the_actual_node_reload(private):
    private.fault='slow'
    assert private.deploy()['network_status']=='succeeded'
    assert private.bridge_reads==2


def test_sdn_success_without_correct_bridge_blocks_machines(private,monkeypatch):
    monkeypatch.setattr(lab_sdn,'RELOAD_SECONDS',0)
    private.fault='incorrect'
    result=private.deploy()
    assert result['network_status']=='failed' and result['machines'][0]['status']=='blocked'
    assert not private.app.run_next_job() and not private.writes
    assert ('POST','rollback') not in private.command

def test_cloud_guest_preflight_requires_the_approved_vnet_to_be_active(private,monkeypatch):
    d=private
    pack=import_pack(d.client,d.auth,{'linux':linux()})
    request=dict(pack_id=pack,network=d.network)
    d.post(LAB+'/plan',request,400)
    d.network['internet']=True
    d.post(LAB+'/plan',request,400)
    d.network['dns']='192.168.50.1'
    result=d.post(LAB+'/plan',request)
    config=d.app.manager.load_plan(result['id'])['machines'][0]['build']['configs'][0]
    assert config['bridge']==result['network']['bridge']
    assert config['address']=='10.77.41.10/24' and config['gateway']=='10.77.41.1'
    active=[]
    class Node:
        def resources(self):
            return [dict(type='node',node='lab',status='online')]
        def call(self,method,path,**kwargs):
            assert method=='GET'
            if path=='nodes/lab/storage':
                return [dict(storage=store,content='iso,images',active=1)
                        for store in (config['storage'],config['bootstrap']['seed_storage'])]
            assert path=='nodes/lab/network'
            if kwargs=={'type':'vnet'}:
                return [dict(iface=config['bridge'],type='vnet',active=bool(active))]
            assert not kwargs
            return [dict(iface='vmbr0',type='bridge')]
    monkeypatch.setattr(operations,'Proxmox',Node)
    monkeypatch.setattr(operations,'execute',lambda payload,log:payload)
    with pytest.raises(ValueError,match='active'):
        operations.execute_flow(config,lambda _:None)
    active.append(True)
    payload=operations.execute_flow(config,lambda _:None)
    assert payload['bridge']==config['bridge'] and payload['network_mode']=='static'
    assert payload['bootstrap']['fixed']==dict(address=config['address'],gateway=config['gateway'],dns=d.network['dns'])
