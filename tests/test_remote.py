"""Browser-only remote sessions use the guest identified at launch, never a caller-supplied host."""
import base64
import hashlib
import shutil
import socket
import subprocess
from contextlib import nullcontext
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
import machine
import operations
import remote_guest
import remote_tunnel
from test_api import service
from test_lifecycle import recovery
from test_machine import TARGET, details


def test_windows_probe_hashes_only_the_listener_certificate():
    shell = shutil.which('pwsh') or shutil.which('powershell')
    if not shell:
        pytest.skip('PowerShell is required to exercise the RDP certificate probe')
    script = """
function Get-CimInstance { [PSCustomObject]@{SSLCertificateSHA1Hash=$script:listenerHash} }
function Get-ChildItem {
    [PSCustomObject]@{Thumbprint='AA';RawData=[byte[]](4,5,6)}
    [PSCustomObject]@{Thumbprint='BB';RawData=[byte[]](1,2,3)}
}
function Probe {
""" + remote_guest.RDP_CERT + """
}
$script:listenerHash='BB'
Probe
$script:listenerHash='CC'
try { Probe } catch { $_.Exception.Message }
$script:listenerHash=''
try { Probe } catch { $_.Exception.Message }
"""
    encoded = base64.b64encode(script.encode('utf-16le')).decode()
    result = subprocess.run([shell, '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
                            capture_output=True, text=True, timeout=15, check=True)
    digest = hashlib.sha256(bytes([1,2,3])).digest().hex(':').upper()
    assert result.stdout.splitlines() == [digest, 'No unique RDP certificate', 'No unique RDP certificate']


def test_handshake_frames_unicode_and_requires_certificate_support():
    class Peer:
        sent = b''
        def recv(self, _):
            return remote_tunnel.instruction('args','VERSION_1_5_0','hostname','port','username','password','cert-fingerprints')
        def sendall(self, data):
            self.sent += data
    peer = Peer()
    remote_tunnel.handshake(peer,'rdp',{'hostname':'192.0.2.21','port':3389,'username':'user','password':'a;🖥'},900,600)
    assert peer.sent.endswith('7.connect,13.VERSION_1_5_0,10.192.0.2.21,4.3389,4.user,3.a;🖥,0.;'.encode())
    with pytest.raises(ValueError, match='verified connections'):
        remote_tunnel.handshake(peer,'ssh',{},900,600)


@pytest.mark.parametrize('event', [['select','rdp'],['connect','other'],['pipe',1,'text/plain','file'],
    ['size',50000,50000],['key','1;4.size',1],['clipboard',1,'image/png'],['blob',1,';'],['argv',0,'text/plain','hostname']])
def test_only_client_input_can_be_sent(event):
    with pytest.raises(ValueError):
        remote_tunnel.input_batch([event])


@pytest.mark.parametrize('host', ['localhost', '192.168.1.20:8088'])
def test_browser_session_is_bound_to_admin_and_ends_on_logout(service, monkeypatch, host):
    app, client = service
    monkeypatch.setitem(app.app.config, 'SERVER_NAME', host)
    login = dict(password='test-admin-password')
    headers = {'X-CSRF-Token':client.post('/api/login',json=login).json['csrf'], 'Origin':'http://' + host}
    assert client.post('/remote/open',json={}).status_code == 403
    assert client.post('/remote/open',json={},headers={'Authorization':'Bearer '+app.API_TOKEN}).status_code == 401
    assert client.post('/remote/open',json={},headers={**headers,'Origin':'https://alien.test'}).status_code == 403
    assert client.post('/remote/open',json={},headers={**headers,'X-Proxmate-Server':'old'}).status_code == 400
    left, right = socket.socketpair()
    with left, right:
        right.settimeout(2)
        channel = remote_tunnel.Channel(headers['X-CSRF-Token'], app.server.current()['id'])
        channel.socket.close()
        channel.socket = left
        app.browser_sessions.channels['test'] = channel
        payload = {'channel':'test'}
        other = app.app.test_client()
        second = {'X-CSRF-Token':other.post('/api/login',json=login).json['csrf']}
        assert other.post('/remote/read',json=payload,headers=second).status_code == 410
        right.sendall(b'4.sync,1.1;')
        response = client.post('/remote/read',json=payload,headers=headers)
        assert response.data == b'4.sync,1.1;' and response.cache_control.no_store
        assert 'Set-Cookie' not in response.headers
        assert client.post('/remote/write',json=dict(payload,events=[['key',65,1]]),headers=headers).status_code == 204
        assert right.recv(100) == b'3.key,2.65,1.1;'
        client.post('/api/logout',json={},headers=headers)
        assert not app.browser_sessions.channels
        assert not right.recv(100)


@pytest.mark.parametrize('platform, kind', [('windows','rdp'),('linux','ssh')])
def test_browser_rechecks_destination_identity_and_credential(recovery, monkeypatch, platform, kind):
    app, client, auth, fake = recovery
    fake.session = SimpleNamespace(verify=True, close=lambda:None)
    fake.guests[201]['status']='running'
    original=fake.call
    def call(method,path,**kwargs):
        if path.endswith('get-osinfo'):
            return {'result':{'id':'mswindows' if kind=='rdp' else 'debian'}}
        if path.endswith('agent/file-read'):
            key=b'\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20'+bytes(32)
            return {'content':'ssh-ed25519 '+base64.b64encode(key).decode()}
        return original(method,path,**kwargs)
    fake.call=call
    fake.verified_reader=lambda:nullcontext(lambda p,**kw:call('GET',p,**kw))
    probes = []
    def probe(p,t,i,s):
        probes.append(s)
        return '3392\r\n' + ':'.join(['aa']*32)
    monkeypatch.setattr(machine.winrm_setup,'agent_script',probe)
    identity=details(client,auth)['identity']
    request=dict(TARGET,identity=identity,kind=kind,username='tester',password='temporary')
    resolve=remote_guest.resolver(app.manager,app.resolve_remote)
    with app.app.test_request_context():
        protocol, options=resolve(request)
        assert protocol==kind and options['hostname']=='192.0.2.20'
        if protocol=='rdp':
            assert probes == [machine.RDP_LISTENER + remote_guest.RDP_CERT]
            assert options['security']=='nla' and options['port']==3392
            assert options['cert-fingerprints'].startswith('sha256:aa:') and 'ignore-cert' not in options
            monkeypatch.setattr(machine.winrm_setup, 'agent_script', lambda *args: '3392\ninvalid')
            with pytest.raises(ValueError, match='certificate'):
                resolve(request)
            monkeypatch.setattr(machine.winrm_setup, 'agent_script', lambda *args: 'disabled')
            with pytest.raises(ValueError, match='changed'):
                resolve(request)
        else:
            assert options['host-key'].startswith('192.0.2.20 ssh-ed25519 ')
        with pytest.raises(ValueError):
            resolve(dict(request,host='192.0.2.40'))
        with pytest.raises(ValueError):
            resolve(dict(request,saved=True,credential_id='missing'))
        fake.configs[201]['vmgenid']='replaced'
        with pytest.raises(ValueError,match='changed'):
            resolve(request)
    assert not fake.writes


def test_rdp_prepare_reuses_only_one_recent_check_and_rechecks_the_live_vm(recovery, monkeypatch):
    app, client, auth, fake = recovery
    clock = SimpleNamespace(now=0)
    monkeypatch.setattr(remote_tunnel, 'time', SimpleNamespace(monotonic=lambda:clock.now))
    monkeypatch.setattr(remote_tunnel, 'threading', SimpleNamespace(Lock=remote_tunnel.threading.Lock, Thread=MagicMock()))
    fake.guests[201]['status'] = 'running'
    fake.session = SimpleNamespace(verify=False, close=lambda:None)
    fake.pin_api_certificate = MagicMock(return_value=True)
    original = fake.call
    address = '192.0.2.20'
    def call(method, path, **kwargs):
        if path.endswith('get-osinfo'):
            return {'result':{'id':'mswindows'}}
        if path.endswith('network-get-interfaces'):
            return {'result':[{'ip-addresses':[{'ip-address':address}]}]}
        return original(method, path, **kwargs)
    fake.call = call
    target = dict(TARGET, identity=details(client, auth)['identity'], kind='rdp')
    login = client.post('/api/login', json={'password':'test-admin-password'}).json
    headers = {'X-CSRF-Token':login['csrf']}
    probe = MagicMock(return_value='3389\n'+':'.join(['bb']*32))
    monkeypatch.setattr(machine.winrm_setup, 'agent_script', probe)
    gateway = MagicMock()
    gateway.recv.return_value = remote_tunnel.instruction('args','VERSION_1_5_0','hostname','port','username','cert-fingerprints')
    monkeypatch.setattr(remote_tunnel, 'socket', SimpleNamespace(socket=lambda:gateway, IPPROTO_TCP=6,
                                                               TCP_NODELAY=1, SHUT_RDWR=2))
    def prepare():
        assert client.post('/remote/prepare',json=target,headers=headers).status_code == 204
        assert not app.browser_sessions.channels
    def connect():
        response = client.post('/remote/open',headers=headers,json=dict(target,username='tester',
                               password='example',width=800,height=600))
        if response.status_code == 200:
            assert response.json['host'] == address
            assert b'sha256:bb:' in gateway.sendall.call_args.args[0]
            client.post('/remote/close',headers=headers,json={'channel':response.json['channel']})
        return response.status_code
    assert client.post('/remote/prepare',json=dict(target,password='never'),headers=headers).status_code == 400
    assert client.post('/remote/prepare',json=target,headers={**headers,'X-Proxmate-Server':'other'}).status_code == 400
    prepare()
    assert not gateway.connect.called
    assert connect() == 200 and probe.call_count == 1
    assert fake.pin_api_certificate.call_count == 2
    assert connect() == 200 and probe.call_count == 2
    prepare()
    address = '192.0.2.21'
    assert connect() == 200 and probe.call_count == 4
    prepare()
    clock.now += 16
    assert connect() == 200 and probe.call_count == 6
    prepare()
    fake.configs[201]['vmgenid'] = 'reused'
    assert connect() == 400 and gateway.connect.call_count == 4
    assert not fake.writes and not app.server.machine_requests


def test_api_pin_uses_the_ssh_fingerprint_and_a_separate_connection_pool(monkeypatch):
    client = operations.Proxmox.__new__(operations.Proxmox)
    client.url = 'https://pve.test:8006'
    client.session = operations.requests.Session()
    client.session.verify = False
    client.ssh = MagicMock()
    output = MagicMock()
    output.channel.recv_exit_status.return_value = 0
    client.ssh.return_value.__enter__.return_value.exec_command.return_value = (None,output,None)
    monkeypatch.setattr(operations.requests.utils,'get_environ_proxies',lambda url:{})
    endpoint = client.url+'/api2/json/nodes'
    original = client.session.get_adapter(endpoint)
    output.read.return_value = b'sha256 Fingerprint=bad'
    assert not client.pin_api_certificate()
    assert client.session.get_adapter(endpoint) is original
    output.read.return_value = b'sha256 Fingerprint='+b':'.join([b'AB']*32)+b'\n'
    assert client.pin_api_certificate()
    adapter = client.session.get_adapter(endpoint)
    assert adapter is not original and not client.session.trust_env
    assert adapter.poolmanager.connection_pool_kw['assert_fingerprint'] == 'AB'*32
    client.session.close()


def test_saved_login_requires_current_revision_and_host():
    cred = dict(id='saved',platform='linux',updated=2,username='ops',private_key='private')
    manager = SimpleNamespace(find=lambda *args:cred)
    binding = dict(machine_identity='vm',host='192.0.2.12',credential_id='saved',verified_at=1,credential_revision=2,platform='linux')
    data = dict(identity='vm',saved=True,credential_id='saved')
    remote = dict(kind='ssh',host=binding['host'])
    assert remote_guest.login(data,manager,binding,remote)=={'username':'ops','private-key':'private\n'}
    for change in [dict(credential_revision=1),dict(machine_identity='other'),dict(host='192.0.2.13')]:
        with pytest.raises(ValueError,match='verification'):
            remote_guest.login(data,manager,dict(binding,**change),remote)
