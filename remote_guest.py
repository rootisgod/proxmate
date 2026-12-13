"""Bind a browser login to a live, independently identified VM."""
import base64
import json
import re
import shlex

import guest_tasks
import machine
import management
import operations
import winrm_setup
from vm_config import stable_identity, vm_path


RDP_CERT = r"""
$ErrorActionPreference = 'Stop'
$listener = Get-CimInstance -Namespace root\cimv2\TerminalServices -ClassName Win32_TSGeneralSetting -Filter "TerminalName='RDP-tcp'"
$certs = @(Get-ChildItem 'Cert:\LocalMachine\Remote Desktop','Cert:\LocalMachine\My' -ErrorAction SilentlyContinue)
$cert = $certs | Where-Object { $_.Thumbprint -eq $listener.SSLCertificateSHA1Hash } | Select-Object -First 1
if (!$cert -and !$listener.SSLCertificateSHA1Hash) {
    $default = @(Get-ChildItem 'Cert:\LocalMachine\Remote Desktop')
    if ($default.Count -eq 1) { $cert = $default[0] }
}
if (!$cert) { throw 'No unique RDP certificate' }
[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($cert.RawData)).Replace('-', ':')
"""


def fingerprint(value):
    if not re.fullmatch(r'(?:[a-fA-F0-9]{2}:){31}[a-fA-F0-9]{2}', value):
        raise ValueError('Could not verify this VM’s RDP certificate. Check Remote Desktop and the guest agent.')
    return 'sha256:' + value.lower()


def rdp_listener(client, target, identity):
    """Read the listener and its certificate in the same verified guest process."""
    try:
        output = winrm_setup.agent_script(client, target, identity, machine.RDP_LISTENER + RDP_CERT)
    except RuntimeError:
        raise ValueError('Could not verify Remote Desktop. Check the guest agent and RDP certificate.') from None
    if output == 'disabled':
        return dict(port='disabled')
    port, _, value = output.partition('\n')
    return dict(port=port.strip(), certificate=fingerprint(value))


def ssh_rdp_fingerprint(client, target):
    """Fallback when the Proxmox API cannot be pinned, e.g. behind a proxy."""
    try:
        encoded = base64.b64encode(RDP_CERT.encode('utf-16le')).decode()
        command = ['qm', 'guest', 'exec', str(target['vmid']), '--timeout', '25', '--',
                   'powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded]
        with client.ssh() as ssh:
            _, stdout, _ = ssh.exec_command(shlex.join(command), timeout=30)
            result = json.loads(stdout.read(8192))
            if stdout.channel.recv_exit_status() or result.get('exitcode') != 0:
                raise ValueError()
            return fingerprint(result['out-data'].strip())
    except Exception:
        raise ValueError('Could not verify this VM’s RDP certificate. Check the guest agent, Remote Desktop and Proxmox trust settings.') from None


def ssh_key(read, path, binding, remote):
    # libssh2 prefers ECDSA where Paramiko normally negotiates Ed25519.
    # Keep the saved pin check and obtain the browser key through the trusted guest agent.
    saved = None
    if binding.get('fingerprint'):
        try:
            saved = guest_tasks.known_host(dict(binding, host=remote['host'], port=remote['port'])).strip()
        except Exception:
            raise ValueError('Could not verify the saved SSH key. Check the VM address, SSH service and host fingerprint.') from None
    host = remote['host'] if remote['port'] == 22 else f'[{remote["host"]}]:{remote["port"]}'
    for file in ('/etc/ssh/ssh_host_ecdsa_key.pub','/etc/ssh/ssh_host_ed25519_key.pub','/etc/proxmate/ssh-host.pub'):
        try:
            fields = read(path + '/agent/file-read', file=file)['content'].split()
            if fields[0] not in ('ecdsa-sha2-nistp256', 'ssh-ed25519'):
                continue
            raw = base64.b64decode(fields[1], validate=True)
            if len(raw) in (51,104) and raw[4:].startswith(fields[0].encode()):
                return f'{host} {fields[0]} {fields[1]}'
        except (RuntimeError, KeyError, IndexError, ValueError):
            continue
    if saved:
        return saved
    raise ValueError('Verify an SSH login on the machine page before opening the terminal.')


def login(data, manager, binding, remote):
    if data.get('saved') is True:
        cred = manager.find('credentials', binding.get('credential_id')) or {}
        if (not management.verified_login_time(binding, data['identity'], cred.get('updated'))
                or cred.get('platform') != binding.get('platform') or binding.get('host') != remote['host']
                or cred.get('id') != data.get('credential_id')):
            raise ValueError('This saved login changed or needs verification. Retest it on the machine page.')
    else:
        cred = data
    user = cred.get('username')
    if not isinstance(user, str) or not re.fullmatch(r'[A-Za-z0-9_.@\\-]{1,128}', user):
        raise ValueError('Enter the guest username or DOMAIN\\username.')
    settings = {}
    if remote['kind'] == 'rdp' and '\\' in user:
        settings['domain'], user = user.split('\\', 1)
    settings['username'] = user
    if remote['kind'] == 'ssh' and data.get('saved') is True and cred.get('private_key'):
        settings['private-key'] = cred['private_key'].strip().replace('\r\n', '\n') + '\n'
    else:
        password = cred.get('password')
        if not isinstance(password, str) or not 1 <= len(password) <= 4096 or '\0' in password:
            raise ValueError('Enter a guest password.')
        settings['password'] = password
    return settings


def resolver(manager, resolve_remote):
    def resolve(data, *, prepare=False, prepared=None):
        allowed = {'node','vmid','identity','kind','width','height','username','password','saved','credential_id'}
        if set(data) - allowed or not data.get('identity') or data.get('kind') not in ('rdp','ssh'):
            raise ValueError('Select a running VM from Inventory.')
        target = management.target(data)
        path = vm_path(target)
        with operations.proxmox_session() as client:
            # resolve_remote already checks identity and address before and after the
            # listener probe. Those checks suffice when every read is authenticated.
            trusted_rdp = data['kind'] == 'rdp' and (client.session.verify or client.pin_api_certificate())
            if prepare and not trusted_rdp:
                return None

            def probe(p, target, identity, host):
                if prepared and prepared['host'] == host:
                    return prepared
                return rdp_listener(p, target, identity)

            remote, binding = resolve_remote(client, data, rdp_probe=probe if trusted_rdp else None)
            kind = remote['kind']
            if kind != data['kind']:
                raise ValueError('Remote access changed. Reopen the machine from Inventory.')
            if prepare:
                return remote
            settings = login(data, manager, binding, remote)
            settings.update(hostname=remote['host'], port=remote['port'], timeout=12)
            if kind == 'rdp':
                settings.update({'security':'nla', 'disable-audio':'true', 'resize-method':'display-update',
                                 'enable-font-smoothing':'true'})
                if trusted_rdp:
                    settings['cert-fingerprints'] = remote['certificate']
                    return kind, settings
            with client.verified_reader() as read:
                def check():
                    config = read(path + '/config')
                    if config.get('template') or stable_identity(config) != data['identity']:
                        raise ValueError('VM identity changed. Reopen the machine from Inventory.')
                    addresses = machine.interface_addresses(read(path + '/agent/network-get-interfaces'))
                    if remote['host'] not in {item['host'] for item in addresses}:
                        raise ValueError('Guest address changed. Refresh the connection.')
                check()
                if kind == 'rdp':
                    settings['cert-fingerprints'] = ssh_rdp_fingerprint(client, target)
                else:
                    settings.update({'host-key':ssh_key(read, path, binding, remote),
                                     'font-size':13, 'color-scheme':'gray-black', 'terminal-type':'xterm-256color'})
                check()
            return kind, settings
    return resolve
