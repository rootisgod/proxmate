"""A console session is one verified display, never a browser-selected VNC host."""
import base64
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
import operations
import vm_console
from test_api import service
from test_lab_inspection import deployed
from test_lab_runs import existing_lab
from test_simple_flow import simple_lab
from vm_config import machine_identity


@pytest.fixture
def display(service, monkeypatch):
    app, client = service
    headers = {'X-CSRF-Token':client.post('/api/login', json={'password':'test-admin-password'}).json['csrf']}
    cfg = dict(name='guest', smbios1='uuid=3f5211d2-caa6-4d07-bb37-c031d041553c')
    target = dict(node='lab', vmid=201, identity=machine_identity(cfg))
    pve = SimpleNamespace(session=SimpleNamespace(verify=False, close=MagicMock()), pin_api_certificate=MagicMock(return_value=True))
    proxy = dict(ticket='private-ticket', port=5099, password='temp-vnc')
    ws = MagicMock()
    opened = MagicMock(return_value=ws)
    calls = []
    def call(method, path, **options):
        calls.append((method,path,options))
        if path.endswith('/config'):
            return cfg.copy()
        if path.endswith('/status/current'):
            return dict(status='running')
        if path.endswith('/vncproxy'):
            return proxy
        raise AssertionError(path)
    pve.call = call
    monkeypatch.setattr(operations, 'Proxmox', lambda:pve)
    monkeypatch.setattr(vm_console, '_open_socket', opened)
    def post(data, op='console', **extra):
        return client.post('/remote/'+op, headers={**headers,**extra}, json=data)
    return SimpleNamespace(**locals())


def test_console_session_for_graphical_vm_without_an_ip_or_login(display):
    d = display
    assert d.client.post('/remote/console', json=d.target, headers={'Authorization':'Bearer '+d.app.API_TOKEN}).status_code == 401
    assert d.post(d.target, Origin='http://example.invalid').status_code == 403
    assert d.post(d.target, **{'X-Proxmate-Server':'old'}).status_code == 400
    reply = d.post(d.target)
    assert reply.status_code == 200, reply.json
    assert reply.cache_control.no_store and 'Set-Cookie' not in reply.headers
    assert 'private-ticket' not in reply.text and '5099' not in reply.text
    assert reply.json['name'] == 'guest' and reply.json['password'] == 'temp-vnc'
    d.pve.pin_api_certificate.assert_called_once()
    d.opened.assert_called_once_with(d.pve, 'nodes/lab/qemu/201', d.proxy)
    assert d.calls == [('GET','nodes/lab/qemu/201/config',{}),('GET','nodes/lab/qemu/201/status/current',{}),
                       ('POST','nodes/lab/qemu/201/vncproxy',{'websocket':1,'generate-password':1}),
                       ('GET','nodes/lab/qemu/201/config',{})]
    channel = {'channel':reply.json['channel']}
    d.ws.sock.pending.side_effect = [1,0]
    d.ws.recv_data.return_value = (2,b'RFB 003.008\n')
    d.monkeypatch.setattr(vm_console, 'select', SimpleNamespace(select=lambda *_:([],[],[])))
    assert d.post(channel, 'read').data == b'RFB 003.008\n'
    frame = dict(channel, bytes=base64.b64encode(b'\x04\x00\x00\x00').decode(), input=True)
    assert d.post(frame, 'write').status_code == 204
    d.ws.send_binary.assert_called_once_with(b'\x04\x00\x00\x00')
    assert d.post(channel, 'close').status_code == 204
    assert d.post(frame, 'write').status_code == 410
    d.ws.shutdown.assert_called_once()
    assert not d.app.browser_sessions.channels


def test_console_never_follows_an_untrusted_or_changed_display(display):
    d = display
    d.pve.pin_api_certificate.return_value = False
    assert d.post(d.target).status_code == 400
    assert not d.calls
    d.pve.pin_api_certificate.return_value = True
    for values in [dict(identity='old'),dict(host='192.0.2.10'),dict(vmid=True),dict(node='../lab')]:
        assert d.post(dict(d.target, **values)).status_code == 400
    d.cfg['vga'] = 'serial0'
    assert d.post(d.target).status_code == 400
    del d.cfg['vga']
    d.opened.assert_not_called()
    def change(*args):
        d.cfg['vmgenid']='replaced'
        return d.ws
    d.opened.side_effect = change
    assert d.post(d.target).status_code == 400
    d.ws.shutdown.assert_called_once()
    assert not d.app.browser_sessions.channels


def test_open_proxy_failure_does_not_expose_signed_url_or_allow_ticket_as_password(display):
    d = display
    d.opened.side_effect = ValueError('private-ticket')
    reply = d.post(d.target)
    assert reply.status_code == 400 and 'private-ticket' not in reply.text
    d.proxy['password'] = d.proxy['ticket']
    assert d.post(d.target).status_code == 400
    assert d.opened.call_count == 1
    assert not d.app.browser_sessions.channels


def test_installation_watcher_waits_for_record_and_ignores_reused_ids(display):
    d = display
    job = dict(job_id='new-build')
    payload = dict(action='simple', server_id=d.app.server.current()['id'], plan={'config':d.target})
    with d.app.db() as con:
        con.execute('INSERT INTO jobs VALUES (?,?,?,?,?,?,?)',('new-build','simple','running',1,1,d.app.manager.encode(payload),''))
    assert d.post(job).status_code == 202
    assert not d.calls and not d.app.browser_sessions.channels
    record = dict(id='new-build',node='lab',vmid=201,machine_identity=d.target['identity'])
    d.app.manager.put('builds',record)
    reply = d.post(job)
    assert reply.status_code == 200
    d.post(dict(channel=reply.json['channel']), 'close')
    d.cfg['vmgenid']='replacement'
    assert d.post(job).status_code == 400
    d.app.manager.put('builds',dict(record, vmid=202))
    assert d.post(job).status_code == 400
    assert d.opened.call_count == 1


def test_lab_console_uses_the_recorded_identity_for_both_role_types(deployed):
    d = deployed
    gateway = vm_console.Console(d.app.manager, d.app.labs)
    for role in d.run['machines']:
        target = dict(run_id=d.run['id'],job_id=role['job_id'])
        machine, identity, existing, _ = gateway.target(target,d.run['server_id'])
        assert machine['vmid'] == role['vmid'] and identity and existing == (role['mode']=='existing')
    with pytest.raises(ValueError):
        gateway.target(dict(target,job_id='unknown'),d.run['server_id'])
