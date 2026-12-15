"""Portable lab inputs, typed review and identity-checked handoff at execution."""
import base64
import uuid

import pytest

import lab_pack
import management
import operations
from test_api import service
from test_simple_flow import simple_lab
from test_lab_runs import LAB, deploy, import_pack, linux
from vm_config import machine_identity


FILE = 'tasks/location.yml'
BODY = """- name: Save the connection details
  ansible.builtin.copy:
    dest: /tmp/endpoint
    content: '{{ proxmate_inputs.host }} {{ proxmate_inputs.address }} {{ proxmate_inputs.group }}'
"""
SHARED = dict(shared='team', default='North')
PARAMS = {'host': {'from':'db', 'field':'hostname'}, 'address':{'from':'db', 'field':'ipv4'}, 'group':SHARED}


def pair(values=PARAMS):
    return dict(db=linux(), site=linux(after=['db'], tasks=[{'file':FILE,'with':values}]))


@pytest.mark.parametrize('change', [
    {}, {'from':'site','field':'ipv4'}, {'from':'db','field':'password'}, {'from':[], 'field':'ipv4'},
    {'from':'db','field':'hostname','default':'bad'}, {'prompt':'oops'}, {'shared':'password','default':'public'},
    {'shared':'a.b','default':'x'}, {'shared':'team','default':'South'}, {'shared':'x','default':{}},
])
def test_reject_untrusted_script_sources(change):
    with pytest.raises(ValueError):
        lab_pack.write_pack(dict(version=1,name='Test',machines=pair(dict(PARAMS,host=change))),{FILE:BODY})


@pytest.mark.parametrize('change', ['existing','template','no-edge','package','boolean','password'])
def test_references_are_scoped_to_new_sources_and_text_inputs(change):
    machines = pair()
    manifest = dict(version=2,name='Test',machines=machines)
    if change=='existing':
        machines['db'] = dict(os='linux',source={'kind':'existing'},
                              tasks=[{'run':'linux-updates','version':1}])
    if change=='template': machines['db']['settings']=dict(purpose='template')
    if change=='no-edge': machines['site']['after']=[]
    if change=='package':
        machines['site']['tasks'].append({'run':'linux-package','version':1,'with':dict(package=PARAMS['host'])})
    if change=='boolean': manifest['scripts']={FILE:dict(input_types=dict(host=dict(type='boolean')))}
    if change=='password':
        machines['dc']=dict(os='windows',source={'kind':'iso'},tasks=[
            {'run':'windows-domain-controller','version':1,'with':dict(domain_name='lab.example.test',dsrm_password=SHARED)}])
    with pytest.raises(ValueError):
        lab_pack.write_pack(manifest,{FILE:BODY})


def test_shared_values_survive_save_edit_review_and_portable_import(simple_lab):
    app, client, auth, _ = simple_lab
    script = client.post('/api/manage/tasks',headers=auth,json=dict(name='Endpoint',platform='linux',kind='ansible',
                         parameters=dict(host='Server',address='Address',group='Team'),body=BODY)).json
    inputs = dict(key='site',**linux(after=['db'],tasks=[dict(id=script['id'],params=PARAMS)]))
    design = dict(name='Links',machines=[dict(key='db',**linux()),inputs])
    saved = client.post(LAB+'/packs',json=design,headers=auth)
    assert saved.status_code==201, saved.json
    item=saved.json
    assert item['values']=={'team':'North'} and item['machines'][1]['editable_tasks'][0]['params']==PARAMS
    inputs.update(base_pack_id=item['id'],base_role='site',tasks=[dict(original=0,params=PARAMS)])
    assert client.post(LAB+'/packs',json=design,headers=auth).json['id']==item['id']
    request=dict(pack_id=item['id'])
    for values in (dict(other='x'),dict(team=[]),dict(team='a b'),None):
        assert client.post(LAB+'/plan',json=dict(request,values=values),headers=auth).status_code==400
    assert client.post(LAB+'/plan',json=request,headers=auth).json['values']=={'team':'North'}
    data=client.post(LAB+'/plan',json=dict(request,values=dict(team='London')),headers=auth).json
    assert data['machines'][1]['plan']['tasks'][0]['params']==dict(PARAMS,group='London')
    assert data['values']=={'team':'London'}
    archive=client.get(LAB+'/packs/'+item['id']+'/export',headers=auth).data
    assert b'London' not in archive and b'192.0.2.' not in archive
    loaded=client.post(LAB+'/import',json={'archive':base64.b64encode(archive).decode()},headers=auth).json
    assert loaded['values']==item['values'] and loaded['machines']==item['machines']
    assert not client.get('/api/jobs',headers=auth).json


@pytest.mark.parametrize('case',['ok','removed','replace','move','rename','adapter','address','connection','retry',
                                 'credential','rotated','network'])
def test_use_actual_reviewed_name_and_verified_address_or_stop(simple_lab, monkeypatch, case):
    app,client,auth,_=simple_lab
    pack=import_pack(client,auth,pair(),{FILE:BODY})
    request=dict(pack_id=pack,bindings={'db':{'name':'db-west'}},values={'team':'Paris'})
    review=client.post(LAB+'/plan',json=request,headers=auth).json
    run=deploy(client,auth,review['id'])
    first,second=run['machines']
    mac='02:00:00:00:10:01'
    configs={r['vmid']:dict(name=r['name'],smbios1='uuid='+str(uuid.uuid4()),net0='virtio='+mac) for r in run['machines']}
    address='192.0.2.3'
    sent=[]

    class Host:
        def resources(self):
            rows=[dict(vm,type='qemu',status='running') for vm in run['machines']]
            if case=='move': rows[0]['node']='other'
            if case=='removed': return rows[1:]
            return rows

        def call(self,method,path):
            assert method=='GET'
            vmid=int(path.split('/')[3])
            if path.endswith('/config'): return configs[vmid].copy()
            assert path.endswith('/agent/network-get-interfaces') and vmid==first['vmid']
            if case=='replace': configs[vmid]['smbios1']='uuid='+str(uuid.uuid4())
            if case=='network': configs[vmid]['net0']='virtio=02:00:00:00:10:09'
            if case=='rotated':
                connection=app.manager.get('connections',management.target_id(first))
                app.manager.put('connections',dict(connection,updated=5))
            return {'result':[{'hardware-address':'02:00:00:00:20:01' if case=='adapter' else mac,
                             'ip-addresses':[{'ip-address':'192.0.2.5' if case=='address' else address}]}]}

    def build(plan,log,job_id):
        cfg=plan['config']
        cred=app.manager.get('credentials',cfg['bootstrap']['credential_id'])
        ident=machine_identity(configs[cfg['vmid']])
        target=dict(node='lab',vmid=cfg['vmid'],machine_identity=ident)
        app.manager.put('builds',dict(target,id=job_id,created=1,tasks=[],bootstrap_verified=True,connection_revision=3))
        app.manager.put('connections',dict(target,id=management.target_id(cfg),credential_id=cred['id'],platform='linux',
                        credential_revision=cred['updated'],host=address if job_id==first['job_id'] else '192.0.2.4',
                        port=22,verify_tls=True,updated=4 if case=='connection' and job_id==first['job_id'] else 3))
        if job_id==first['job_id']:
            if case=='rename': configs[cfg['vmid']]['name']='renamed'
            if case=='credential': app.manager.put('credentials',dict(cred,updated=1))
        else:
            app.simple.finish_build(plan,log,job_id)

    def guest(binding,credential,tasks,log):
        sent.append(tasks[0]['vars']['proxmate_inputs'])
        if case=='retry': raise RuntimeError('Fixture interrupted')

    monkeypatch.setattr(operations,'Proxmox',Host)
    monkeypatch.setattr(app.simple,'execute',build)
    monkeypatch.setattr(management,'verify_guest_access',lambda p,t,b,*a,**kw:b)
    monkeypatch.setattr(management,'run_guest',guest)
    assert app.run_next_job() and app.run_next_job() and not app.run_next_job()
    report=client.get(second['url'],headers=auth).json
    assert report['status']==('succeeded' if case=='ok' else 'failed'), report['log']
    if case in ('ok','retry'):
        assert sent==[dict(host='db-west', address=address,group='Paris')]
    else:
        assert not sent
    if case=='retry':
        next_plan=client.post('/api/simple/recovery/plan',headers=auth,json={
            'job_id':second['job_id'],'target':management.target_id(second)}).json
        configs[first['vmid']]['smbios1']='uuid='+str(uuid.uuid4())
        queued=client.post('/api/manage/run',headers=auth,json=dict(plan_id=next_plan['id'],confirmed=True,risk_confirmed=True))
        assert queued.status_code==202 and app.run_next_job() and len(sent)==1
