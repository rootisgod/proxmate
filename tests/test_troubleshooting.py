"""Troubleshooting uses observations. It cannot run repairs or accept arbitrary endpoints."""
from contextlib import nullcontext
import json
import time

import pytest

import troubleshooting
import winrm_setup
from test_api import service
from test_lifecycle import recovery
from test_vm_actions import machine_lab, TARGET, GIB
from vm_config import stable_identity


URL = 'simple/machine/troubleshoot'


@pytest.fixture
def checks(machine_lab, monkeypatch):
    d = machine_lab
    d.fake.guests[201]['status'] = 'running'
    d.fs = [dict(mountpoint='/', type='ext4', **{'used-bytes': 2*GIB, 'total-bytes':10*GIB})]
    d.args = dict(TARGET, identity=stable_identity(d.cfg))
    d.queries, d.sockets, d.commands = [], [], []
    d.os, d.ips, d.mac = 'linux', ['192.0.2.20'], 'AA:BB:CC:DD:EE:FF'
    read = d.fake.call

    def call(method, path, **kwargs):
        assert method == 'GET'
        d.queries.append(path)
        if '/agent/' in path and d.fake.fail_agent:
            raise RuntimeError('private upstream failure')
        if path.endswith('/agent/network-get-interfaces'):
            return {'result':[{'hardware-address':d.mac, 'ip-addresses':[{'ip-address':ip} for ip in d.ips]}]}
        if path.endswith('/agent/get-osinfo'):
            return {'result':{'id':d.os}}
        if path.endswith('/agent/get-fsinfo'):
            if d.fs is None:
                raise RuntimeError('private upstream failure')
            return {'result':d.fs}
        return read(method,path,**kwargs)

    def connect(endpoint, timeout):
        assert timeout <= 3
        d.sockets.append(endpoint)
        if getattr(d, 'unreachable', False):
            raise TimeoutError('private socket failure')
        return nullcontext()

    def listener(client, vm, identity, command):
        assert command == troubleshooting.machine.RDP_LISTENER and identity == d.args['identity']
        d.commands.append(command)
        return getattr(d, 'port', '3389')

    d.fake.call = call
    monkeypatch.setattr(troubleshooting.socket, 'create_connection', connect)
    monkeypatch.setattr(winrm_setup, 'agent_script', listener)

    def report(**extra):
        response = d.post(URL,dict(d.args,**extra))
        assert response.status_code == 200, response.json
        assert all(word not in response.text for word in ('private','secret-never-show','password='))
        assert not d.fake.writes and not d.fake.secret_reads and not d.app.run_next_job()
        return {row['code']:row for row in response.json['checks']}
    d.report = report
    return d


def test_troubleshooting_is_passive_and_does_not_trust_stale_login(checks):
    d = checks
    d.fs.extend([{},None,dict(type='squashfs', **{'total-bytes':100,'used-bytes':100})])
    d.fs.extend(dict(type=t, mountpoint='D:', **{'total-bytes':GIB, 'used-bytes':GIB})
                for t in ('CDFS','UDF','iso9660','cd9660'))
    result = d.report()
    for key in ('network','agent','address','power','space'):
        assert result[key]['status'] == 'ok'
    assert result['login']['status']=='info'
    d.app.manager.put('connections', dict(id='pve:201', machine_identity=d.args['identity'],host='192.0.2.21',
                                         credential_id='missing',platform='linux',port=22))
    d.fs[0]['used-bytes']=9*GIB
    assert d.report()['space']['status']=='attention'
    assert 'address changed' in d.report()['login']['title']
    d.ips=['192.0.2.21']
    assert 'verification' in d.report()['login']['title']
    d.fs=None
    assert d.report()['space']['status']=='unknown'
    assert not d.sockets and not d.commands


def test_disk_check_includes_the_os_volume_when_a_reserved_partition_is_fullest(checks):
    checks.fs=[dict(mountpoint='System Reserved',type='FAT32',**{'total-bytes':100,'used-bytes':65}),
               dict(mountpoint='C:\\',type='NTFS',**{'total-bytes':64*GIB,'used-bytes':26*GIB})]
    result=checks.report()['space']
    assert result['status']=='ok' and 'C:\\ has 38.00 GiB free' in result['detail']


def test_troubleshooting_stopped_guest_and_partial_results(checks):
    d=checks
    d.fake.guests[201]['status']='stopped'
    d.cfg.update(lock='backup',net0=d.cfg['net0']+',link_down=1')
    result=d.report(check_access=True)
    assert result['lock']['action']=='activity'
    assert result['network']['status']==result['power']['status']=='attention'
    assert not any('/agent/' in q for q in d.queries)
    d.fake.guests[201]['status']='running'
    d.fake.fail_agent=True
    assert d.report(check_access=True)['agent']['status']=='attention'
    d.fake.fail_agent=False
    d.ips=['127.0.0.1','169.254.0.7']
    assert d.report(check_access=True)['address']['status']=='attention'
    d.cfg['agent']=0
    assert 'disabled' in d.report()['agent']['title']
    assert not d.sockets and not d.commands


def test_troubleshooting_requires_exact_vm_and_server(checks):
    d=checks
    assert d.client.post('/api/'+URL,json=d.args).status_code==401
    assert d.client.post('/api/'+URL,json=d.args,headers={**d.headers,'X-Proxmate-Server':'previous'}).status_code==409
    for extra in (dict(identity=''),dict(identity='old'),dict(host='192.0.2.10'),dict(port=23),dict(check_access=1)):
        assert d.post(URL,dict(d.args,**extra)).status_code==400
    original=d.fake.call
    def changed(method,path,**kwargs):
        if path.endswith('/agent/get-fsinfo'):
            d.cfg['vmgenid']='replaced'
        return original(method,path,**kwargs)
    d.fake.call=changed
    assert d.post(URL,d.args).status_code==400
    assert not d.sockets and not d.fake.writes


def test_troubleshooting_optional_no_login_probe_pins_agent_service(checks):
    d=checks
    assert d.report(check_access=True)['access']['status']=='ok'
    assert d.sockets==[('192.0.2.20',22)]
    d.os='mswindows'
    d.report()
    assert not d.commands
    d.port='disabled'
    assert 'off' in d.report(check_access=True)['access']['title']
    d.port='3389'
    d.unreachable=True
    issue=d.report(check_access=True)['access']
    assert 'unreachable' in issue['title'] and 'firewall' in issue['detail']
    assert d.sockets[-1]==('192.0.2.20',3389)
    d.mac='AB:00:00:00:00:00'
    assert d.report(check_access=True)['access']['status']=='unknown'
    assert len(d.sockets)==2


@pytest.mark.parametrize('state,log,expected',[
    ('failed','ERROR: No space left on device','capacity'),
    ('failed','lab:123 RESULT: failed - Guest Ansible run failed (exit 2).\nERROR: One or more VMs failed','ansible'),
    ('failed','ERROR: Shut down the VM before removing setup media','setup-media'),
    ('failed','Stopped. No matching disk serial. Guest retained stopped.','installation-disk'),
    ('failed','Stopped. The QEMU drive has a different serial. Guest retained stopped.','installation-disk'),
    ('failed','Stopped. VM no longer exists.','identity'),
    ('failed','ERROR: 1 of 3 guest update operations failed. Check individual results.','updates'),
    ('failed','ERROR: Configuration, disks or snapshots changed. Automatic deletion cancelled.','lifetime'),
    ('failed','pve:201 RESULT: failed - Configured endpoint does not match guest-agent IP addresses','address'),
    ('failed','fatal: Host key verification failed','trust'),
    ('failed','ERROR: Connection timed out','reachability'),
    ('failed','ERROR: Guest agent is not running','agent'),
    ('failed','ERROR: domain controller could not be contacted','dns'),
    ('failed','ERROR: Permission denied','login'),
    ('failed','Success: storage checksum checked\nERROR: Something unusual','unknown'),
    ('blocked','', 'dependency'), ('interrupted','', 'interrupted'),('succeeded','ERROR: historical',None)])
def test_troubleshooting_job_explanations_do_not_reprint_log_data(service,state,log,expected):
    app,c=service
    headers={'Authorization':'Bearer '+app.API_TOKEN}
    with app.db() as db:
        db.execute('INSERT INTO jobs VALUES (?,?,?,?,?,?,?)', ('guide','start',state,time.time(),time.time(),
                   app.encode_payload(dict(action='start', **TARGET)),log+' private-text'))
    job=c.get('/api/jobs/guide',headers=headers).json
    assert job.get('guidance',{}).get('code')==expected
    assert 'private-text' not in json.dumps(job.get('guidance'))
    assert 'guidance' not in c.get('/api/jobs?summary=1',headers=headers).json[0]
