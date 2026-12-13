"""Server-owned Guacamole and console sessions with bounded browser transport."""
import os
import re
import secrets
import select
import socket
import threading
import time
from contextlib import contextmanager

from flask import Response, jsonify, request, session
from flask.sessions import SecureCookieSessionInterface
from vm_console import WaitingForBuild


class DashboardCookies(SecureCookieSessionInterface):
    def should_set_cookie(self, app, session):
        # A pending display poll must never restore a signed cookie after logout.
        return not request.path.startswith('/remote/') and super().should_set_cookie(app, session)


def instruction(*values):
    fields = [str(value) for value in values]
    return (','.join(f'{len(field)}.{field}' for field in fields) + ';').encode('utf-8')


def handshake(sock, kind, settings, width, height):
    """Negotiate only the gateway's parameter names. Never accept a destination from the tunnel."""
    sock.sendall(instruction('select', kind))
    # Argument names are ASCII. No display traffic is sent until connect.
    data = bytearray()
    while not data.endswith(b';'):
        chunk = sock.recv(4096)
        if not chunk or len(data) + len(chunk) > 16384:
            raise ValueError('Invalid response from the browser gateway.')
        data.extend(chunk)
    args = []
    for field in data[:-1].decode('ascii').split(','):
        length, _, name = field.partition('.')
        if str(len(name)) != length:
            raise ValueError('Invalid gateway argument list.')
        args.append(name)
    required = {'hostname', 'port', 'username', 'cert-fingerprints' if kind == 'rdp' else 'host-key'}
    if args[:2] != ['args', 'VERSION_1_5_0'] or not required.issubset(args[2:]):
        raise ValueError('The browser gateway does not support verified connections.')
    sock.sendall(b''.join((
        instruction('size', width, height, 96), instruction('audio'), instruction('video'),
        instruction('image', 'image/png', 'image/jpeg'), instruction('timezone', 'Etc/UTC'),
        instruction('name', 'Proxmate'), instruction('connect', args[1], *(settings.get(k, '') for k in args[2:]))
    )))


# Re-encode permitted input instead of giving a browser a raw guacd socket.
def input_batch(events):
    if not isinstance(events, list) or not 1 <= len(events) <= 256:
        raise ValueError('Invalid remote input batch.')
    output = bytearray()
    interactive = False
    for event in events:
        if not isinstance(event, list) or not event or not isinstance(event[0], str):
            raise ValueError('Invalid remote input.')
        op, *args = event
        if op in ('key', 'mouse', 'sync', 'end', 'nop', 'size'):
            count = {'key':2, 'mouse':3, 'sync':1, 'end':1, 'nop':0, 'size':2}[op]
            if len(args) != count or not all(re.fullmatch(r'-?[0-9]{1,16}', str(v)) for v in args):
                raise ValueError('Invalid remote event.')
            if op == 'size' and not (320 <= int(args[0]) <= 3840 and 240 <= int(args[1]) <= 2160):
                raise ValueError('Invalid display size.')
        elif op == 'clipboard' and len(args) == 2 and args[1] == 'text/plain':
            pass
        elif op == 'ack' and len(args) == 3:
            args[1] = 'OK'
            if not re.fullmatch(r'[0-9]{1,5}', str(args[2])):
                raise ValueError('Invalid acknowledgement.')
        elif op == 'blob' and len(args) == 2 and isinstance(args[1], str) and re.fullmatch(r'[a-zA-Z0-9+/=]{1,8192}',args[1]):
            pass
        else:
            raise ValueError('Unsupported remote input.')
        if op in ('clipboard','ack','blob','end') and not re.fullmatch(r'[0-9]{1,5}',str(args[0])):
            raise ValueError('Invalid stream number.')
        interactive |= op in ('key','mouse','clipboard')
        output.extend(instruction(op, *args))
    return output, interactive


class Channel:
    def __init__(self, owner, server_id, *, console=False):
        self.owner = owner
        self.server_id = server_id
        self.socket = None if console else socket.socket()
        self.display = None
        self.lock = threading.Lock()
        self.write_lock = threading.Lock()
        self.input_at = self.seen = time.monotonic()

    def expired(self):
        now = time.monotonic()
        return now - self.seen > 60 or now - self.input_at > 1200

    def close(self):
        if self.display:
            self.display.close()
        if not self.socket:
            return
        try:
            self.socket.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self.socket.close()

    def connect_guest(self, data, resolve, prepared):
        width, height = data.get('width'), data.get('height')
        if not (type(width) is int and type(height) is int and 320 <= width <= 3840 and 240 <= height <= 2160):
            raise ValueError('Invalid browser display size.')
        kind, settings = resolve(data, prepared=prepared)
        self.socket.settimeout(5)
        self.socket.connect((os.environ.get('GUACD_HOST', '127.0.0.1'), 4822))
        self.socket.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        handshake(self.socket, kind, settings, width, height)
        return dict(host=settings['hostname'], port=settings['port'])

    def write(self, data):
        with self.write_lock:
            if self.display:
                interactive = self.display.write(data)
            else:
                payload, interactive = input_batch(data.get('events'))
                self.socket.sendall(payload)
            if interactive:
                self.input_at = self.seen

    def read(self):
        if self.display:
            return self.display.read()
        if not select.select([self.socket], [], [], .25)[0]:
            return None
        return self.socket.recv(262144)


class BrowserSessions:
    def __init__(self, server):
        self.server = server
        self.channels = {}
        self.lock = threading.Lock()
        self.reaping = False
        self.prepared = {}
        self.preparing = threading.BoundedSemaphore(2)

    def discard(self, token):
        with self.lock:
            channel = self.channels.pop(token, None)
        if channel:
            channel.close()

    def logout(self, owner):
        with self.lock:
            self.prepared.pop(owner, None)
            for key, channel in list(self.channels.items()):
                if channel.owner == owner:
                    self.channels.pop(key).close()

    def reap(self):
        while True:
            time.sleep(5)
            try:
                server = self.server.read()
            except Exception:
                server = {}
            with self.lock:
                for key, channel in list(self.channels.items()):
                    if channel.expired() or not server.get('connected') or server.get('id') != channel.server_id:
                        self.channels.pop(key).close()
                if not self.channels:
                    self.reaping = False
                    return

    @contextmanager
    def selected_server(self, server_id):
        with self.server.lock:
            if server_id != self.server.current()['id']:
                raise ValueError('Server selection changed. Return to Inventory.')
            self.server.pin()
        try:
            yield
        finally:
            self.server.unpin()

    def prepare(self, owner, data, resolve):
        # One disposable observation per login. Never store or submit credentials here.
        if set(data) != {'node','vmid','identity','kind'} or data['kind'] != 'rdp':
            raise ValueError('Select a Windows VM from Inventory.')
        server_id = request.headers.get('X-Proxmate-Server')
        # Optional warmup must leave HTTP workers for interactive traffic.
        if not self.preparing.acquire(blocking=False):
            return '', 204
        try:
            with self.selected_server(server_id):
                listener = resolve(data, prepare=True)
                if listener:
                    with self.lock:
                        if len(self.prepared) >= 32:
                            self.prepared.pop(next(iter(self.prepared)))
                        self.prepared[owner] = (time.monotonic(), server_id, data, listener)
        finally:
            self.preparing.release()
        return '', 204

    def take_listener(self, channel, data):
        with self.lock:
            recent = self.prepared.pop(channel.owner, None)
        if recent:
            checked, server_id, target, result = recent
            if (time.monotonic() - checked < 15 and server_id == channel.server_id
                    and all(data.get(k) == v for k, v in target.items())):
                return result
        return None

    def open(self, owner, data, resolve, console=None):
        token = secrets.token_urlsafe(32)
        channel = Channel(owner, request.headers.get('X-Proxmate-Server'), console=console is not None)
        with self.lock:
            # Leave at least half the HTTP workers available for other dashboard traffic.
            if len(self.channels) >= 4:
                channel.close()
                return jsonify(error='Four browser sessions are already open. Disconnect one and retry.'), 429
            self.channels[token] = channel
            if not self.reaping:
                self.reaping = True
                threading.Thread(target=self.reap, daemon=True).start()
        try:
            with self.selected_server(channel.server_id):
                if console:
                    channel.display, details = console.connect(data, channel.server_id)
                else:
                    details = channel.connect_guest(data, resolve, self.take_listener(channel, data))
                with self.lock:
                    if token not in self.channels:
                        channel.close()
                        return jsonify(error='Session ended. Sign in again.'), 410
                channel.seen = channel.input_at = time.monotonic()
        except WaitingForBuild:
            self.discard(token)
            return jsonify(waiting=True), 202
        except Exception as exc:
            self.discard(token)
            if isinstance(exc, ValueError) and not isinstance(exc, UnicodeError):
                raise
            if console:
                return jsonify(error='The display is unavailable. Check the VM and Proxmox connection.'), 502
            return jsonify(error='Could not open the browser gateway. Check guacd and guest connectivity.'), 502
        return jsonify(channel=token, **details)

    def exchange(self, op, owner, data):
        token = data.get('channel')
        with self.lock:
            channel = self.channels.get(token) if isinstance(token, str) else None
        if op == 'close':
            if channel and channel.owner == owner:
                self.discard(token)
            return '', 204
        if not channel or channel.owner != owner:
            return jsonify(error='Session ended. Connect again.'), 410
        if channel.expired() or channel.server_id != request.headers.get('X-Proxmate-Server'):
            self.discard(token)
            return jsonify(error='Session expired. Connect again.'), 410
        channel.seen = time.monotonic()
        try:
            if op == 'write':
                channel.write(data)
                return '', 204
            if not channel.lock.acquire(blocking=False):
                return jsonify(error='A session read is already pending.'), 409
            try:
                chunk = channel.read()
                if chunk is None:
                    return '', 204
                if chunk:
                    return Response(chunk, mimetype='application/octet-stream')
            finally:
                channel.lock.release()
        except (OSError, ValueError):
            pass
        self.discard(token)
        if channel.display:
            return jsonify(error='The console closed. Reconnect when the VM is running.'), 410
        return jsonify(error='The remote connection closed. Check your guest login and network.'), 410


def register(app, server, resolve, console=None):
    app.session_interface = DashboardCookies()
    sessions = BrowserSessions(server)

    @app.post('/remote/<op>')
    def browser_session(op):
        owner = session.get('csrf')
        if not owner or not session.get('admin') or owner != request.headers.get('X-CSRF-Token'):
            return jsonify(error='Sign in to Proxmate and reopen the session.'), 401
        data = request.get_json()
        if not isinstance(data, dict) or op not in ('prepare','open','console','read','write','close'):
            return jsonify(error='Invalid session request.'), 400
        if op == 'console' and console is not None:
            return sessions.open(owner, data, resolve, console)
        if op == 'prepare':
            return sessions.prepare(owner, data, resolve)
        if op == 'open':
            return sessions.open(owner, data, resolve)
        return sessions.exchange(op, owner, data)

    @app.after_request
    def session_headers(response):
        if request.path.startswith('/remote/'):
            response.headers['Cache-Control'] = 'no-store'
        if request.path in ('/api/server/connect', '/api/server/disconnect') and response.status_code == 200:
            with sessions.lock:
                sessions.prepared.clear()
                for channel in sessions.channels.values():
                    channel.close()
                sessions.channels.clear()
        return response

    return sessions
