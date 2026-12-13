"""An authenticated tab can see one verified QEMU display, even without a guest OS.

Only the dashboard opens the Proxmox WebSocket. Proxmox tickets, cookies and
addresses of the VNC proxy never cross the browser boundary.
"""
import base64
import hashlib
import hmac
import select
import socket
import ssl
from urllib.parse import urlencode, urlsplit

import websocket

import lab_membership
import management
import operations
from vm_config import stable_identity, reviewed_target_identity, vm_path


class WaitingForBuild(Exception):
    """The build has not yet recorded an identity or powered on its guest."""


def _open_socket(client, path, proxy):
    endpoint = urlsplit(client.url)
    query = urlencode({'port': int(proxy['port']), 'vncticket': proxy['ticket']})
    url = f'wss://{endpoint.netloc}/api2/json/{path}/vncwebsocket?{query}'
    context = ssl.create_default_context()
    if not client.session.verify:
        # Match the same SSH-verified node certificate used for the API call.
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
    with socket.create_connection((endpoint.hostname, endpoint.port or 443), timeout=8) as sock:
        tls = context.wrap_socket(sock, server_hostname=endpoint.hostname)
    try:
        if not client.session.verify:
            actual = hashlib.sha256(tls.getpeercert(binary_form=True)).hexdigest()
            if not hmac.compare_digest(client.api_fingerprint.lower(), actual):
                raise ValueError('Proxmox certificate changed.')
        return websocket.create_connection(
            url, socket=tls, timeout=8, redirect_limit=0, origin=client.url,
            cookie='PVEAuthCookie=' + client.session.cookies['PVEAuthCookie'],
            subprotocols=['binary'], enable_multithread=True)
    except Exception:
        tls.close()
        raise


class Display:
    """Bounded raw RFB tunnel. Only an established VNC WebSocket can receive input."""
    def __init__(self, connection):
        self.connection = connection

    def close(self):
        self.connection.shutdown()

    def write(self, data):
        if not isinstance(data.get('bytes'), str) or not 1 <= len(data['bytes']) <= 90000:
            raise ValueError('Invalid console frame.')
        frame = base64.b64decode(data['bytes'], validate=True)
        try:
            self.connection.send_binary(frame)
        except websocket.WebSocketException:
            raise OSError('Console closed.') from None
        return data.get('input') is True

    def read(self):
        ws = self.connection
        result = bytearray()
        try:
            while len(result) < 262144:
                sock = ws.sock
                if sock is None:
                    return bytes(result)
                if not sock.pending() and not select.select([sock], [], [], 0 if result else .25)[0]:
                    return bytes(result) if result else None
                opcode, frame = ws.recv_data()
                if opcode != websocket.ABNF.OPCODE_BINARY or not frame:
                    return bytes(result)
                result.extend(frame)
            return bytes(result)
        except websocket.WebSocketException:
            raise OSError('Console closed.') from None


class Console:
    def __init__(self, manager, labs):
        self.manager = manager
        self.labs = labs

    def target(self, data, server_id):
        """Resolve history links from authoritative records, including in-flight builds."""
        if set(data) == {'node','vmid','identity'}:
            return management.target(data), data['identity'], False, False
        if set(data) == {'run_id','job_id'}:
            run = self.labs.deployment(management.word(data['run_id']))
            role = next((r for r in run['machines'] if r['job_id'] == data['job_id']), None)
            if not role or run['server_id'] != server_id:
                raise ValueError('This role does not belong to the selected deployment.')
            recorded = lab_membership.recorded_identities(self.manager, run, [role])
            return management.target(role), recorded.get(role['key']), role['mode'] == 'existing', False
        if set(data) != {'job_id'}:
            raise ValueError('Select a machine or a recorded build.')
        job_id = management.word(data['job_id'])
        with self.manager.db() as con:
            row = con.execute('SELECT status,payload FROM jobs WHERE id=?', (job_id,)).fetchone()
        job = self.manager.decode(row['payload']) if row else {}
        if job.get('action') != 'simple' or job.get('server_id') != server_id:
            raise ValueError('This build is not on the selected server.')
        target = management.target(job['plan']['config'])
        active = row['status'] in ('queued','running','waiting')
        build = self.manager.find('builds', job_id)
        if active and not build:
            raise WaitingForBuild()
        if not build or management.target(build) != target:
            raise ValueError('This build has no recorded machine.')
        return target, build.get('machine_identity'), False, active

    def connect(self, data, server_id):
        target, expected, existing, watch = self.target(data, server_id)
        if not expected:
            raise ValueError('Cannot confirm the VM identity. Open the machine from Inventory.')
        path = vm_path(target)
        with operations.proxmox_session() as client:
            if not client.session.verify and not client.pin_api_certificate():
                raise ValueError('Check Proxmox HTTPS trust or the pinned SSH connection in Server settings.')

            def verify():
                cfg = client.call('GET', path+'/config')
                identity = stable_identity(cfg)
                if (not identity or cfg.get('template')
                        or (reviewed_target_identity(cfg) if existing else identity) != expected):
                    raise ValueError('The machine changed. Check its identity in Inventory.')
                if str(cfg.get('vga','')).split(',')[0].removeprefix('type=') in ('none','serial0','serial1','serial2','serial3'):
                    raise ValueError('This VM has no graphical display. Use the Proxmox console or SSH.')
                return cfg

            cfg = verify()
            if client.call('GET', path+'/status/current').get('status') != 'running':
                if watch:
                    raise WaitingForBuild()
                raise ValueError('Start the VM before opening its console.')
            try:
                # Request an independent one-time RFB password for noVNC. The
                # WebSocket upgrade ticket must never be used as that password.
                proxy = client.call('POST', path+'/vncproxy', websocket=1, **{'generate-password':1})
                password = proxy['password']
                if not isinstance(password, str) or not 1 <= len(password) <= 16 or password == proxy['ticket']:
                    raise ValueError()
                stream = Display(_open_socket(client, path, proxy))
            except Exception:
                # Upstream errors can contain tickets, cookies or a signed URL.
                raise ValueError('Could not open the display. Check VM.Console permission and the Proxmox console service.') from None
            try:
                verify()
                return stream, dict(**target, name=cfg.get('name') or f"VM {target['vmid']}", password=password)
            except Exception:
                stream.close()
                raise
