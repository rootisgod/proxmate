"""Local explanations of job failures and current, identity-checked VM observations."""
import ipaddress
import socket
import time

from flask import jsonify, request
import requests

import machine
import management
import operations
import vm_hardware
from vm_config import stable_identity, target, vm_path


# Match the final diagnostic, never interpolate log data into a suggestion.
_FAILURES = (
    (('lab readiness checks failed',),
     'lab-readiness', 'Some lab checks failed',
     'Open the deployment, check the affected services and logins, then use Check again. A new check never takes a snapshot.'),
    (('guest ansible run failed',),
     'ansible', 'A guest script or its connection failed',
     'Test the saved login on the VM, then check the last named step, permissions and module requirements. Use Review remaining tasks when offered.'),
    (('shut down the vm before removing setup media', 'clone setup media changed'),
     'setup-media', 'Setup media could not be removed',
     'Check that installation finished in the console. Verify the VM and attached discs in Hardware before shutting down and reviewing cleanup.'),
    (('no matching disk serial', 'system disk serial', 'allocated data disk changed'),
     'installation-disk', 'The installer could not verify a disk',
     'Check the retained VM and its disk slots in Hardware. Compare the reviewed disk with the installer configuration before attempting another build.'),
    (('guest update operations failed',),
     'updates', 'Some guests need attention',
     'Check each VM result in Guest updates. An install may have partially succeeded. Check again before approving another install.'),
    (('automatic deletion cancelled','temporary vm changed','no timer was set','the expiry window passed'),
     'lifetime', 'Check the temporary VM',
     'Check Inventory, Schedules and the guest disks before deciding whether to keep the VM. Expiry is never retried automatically.'),
    (('host key verification failed', 'fingerprint changed', 'host key changed', 'ssh key mismatch',
      'certificate changed', 'certificate verify failed', 'certificate could not be verified'),
     'trust', 'The connection identity could not be verified',
     'Check the host key or certificate against the machine console. Verify the address before approving a changed identity.'),
    (('identity changed', 'vm was replaced', 'machine changed', 'machine identity', 'vm id is occupied',
      'vm no longer exists', 'created vm moved or was replaced'),
     'identity', 'The reviewed VM may have changed',
     'Find the current guest in Inventory and check its node, name and ID. Make a fresh review for the intended VM.'),
    (('does not match guest-agent', 'address changed', 'guest address changed'),
     'address', 'The saved address no longer matches',
     'Open the VM and compare the reported address with the saved one. Verify a login at the current address.'),
    (('no space left', 'not enough free space', 'insufficient space', 'insufficient free space', 'disk full'),
     'capacity', 'Storage space ran short',
     'Check the location named in the log. Compare free space in Health, on the dashboard and inside the guest before retrying.'),
    (('checksum', 'sha-256', 'iso changed', 'media changed'),
     'media', 'Check the installer or file checksum',
     'Inspect the source in ISO library and compare its SHA-256 with a trusted value. Review the selected version again.'),
    (('guest agent is not running', 'guest agent unavailable', 'guest agent not ready', 'guest-agent unavailable',
      'guest agent is unavailable', 'guest agent did not', 'no guest address', 'no usable ip'),
     'agent', 'The guest could not report its details',
     'Open the console to check that installation finished. Check the QEMU Guest Agent service, VM agent setting and DHCP.'),
    (('domain controller could not', 'domain could not be contacted', 'domain does not exist', 'name resolution',
      'could not resolve', 'no such host', 'failed to resolve'),
     'dns', 'Check name resolution',
     'Check the DNS server and hostname from the affected machine. For a domain join, confirm the controller is running and the member uses domain DNS.'),
    (('authentication failed', 'credentials were rejected', 'logon failure', 'access is denied', 'permission denied',
      'incorrect username', 'unauthorized', 'authentication rejected'),
     'login', 'Check the account and permissions',
     'Check which account the failed step used. For a guest, confirm the username, platform and permissions before retesting the login.'),
    (('connection refused', 'connection timed out', 'unreachable', 'connect timeout', 'no route to host'),
     'reachability', 'Check the connection path',
     'Check power, address and network adapter first. For a guest, compare the listener, bridge and firewall scope with the requested service.'),
    (('is locked', 'unable to acquire lock', "can't lock", 'could not acquire lock'),
     'lock', 'Another operation may be using the VM',
     'Check Activity and wait for any backup, migration or hardware change to finish before reviewing a retry.'),
    (('waiting for guest', 'guest verification deadline', 'bootstrap verification timed out', 'windows automatic setup exhausted'),
     'bootstrap', 'Guest verification did not finish',
     'Check the retained VM through the console. Confirm startup, the guest agent, network address and login before creating a replacement.'),
)


def job_guidance(status, log):
    if status == 'blocked':
        return dict(code='dependency', title='A prerequisite did not finish',
                    next_step='Open the deployment and inspect the first failed machine before retrying dependent work.')
    if status == 'interrupted':
        return dict(code='interrupted', title='Execution was interrupted',
                    next_step='Check the VM and last completed step. Review any remaining tasks before running them again.')
    if status != 'failed':
        return None
    lines = (log or '')[-8000:].lower().rstrip().splitlines()
    for index,line in enumerate(reversed(lines)):
        # Older installer failures ended with a stop reason, without an ERROR prefix.
        if index==0 and 'retained stopped' in line and 'qemu drive' in line and 'serial' in line:
            line='no matching disk serial'
        if index and not any(term in line for term in ('error:', 'result: failed', 'fatal:', 'failed:', 'unreachable!')):
            continue
        for phrases, code, title, advice in _FAILURES:
            if any(phrase in line for phrase in phrases):
                return dict(code=code, title=title, next_step=advice)
    return dict(code='unknown', title='The log has no recognised cause',
                next_step='Find the first failed step below and check what finished. Inspect the affected machine before repeating any changes.')


def _check(code, status, title, detail, action=None):
    result = dict(code=code, status=status, title=title, detail=detail)
    if action:
        result['action'] = action
    return result


def _disks(client, vm):
    try:
        filesystems = client.call('GET', vm_path(vm)+'/agent/get-fsinfo').get('result')
    except (RuntimeError, ValueError, requests.RequestException):
        filesystems = None
    usage = []
    for fs in filesystems if isinstance(filesystems, list) else ():
        if not isinstance(fs, dict) or str(fs.get('type')).casefold() in ('iso9660', 'cdfs', 'cd9660', 'squashfs', 'tmpfs', 'udf'):
            continue
        total, used = fs.get('total-bytes'), fs.get('used-bytes')
        if type(total) is int and type(used) is int and total > 0 and 0 <= used <= total:
            usage.append((used/total, str(fs.get('mountpoint') or fs.get('name') or 'Volume')[:80], total-used))
    if not usage:
        return _check('space','unknown','Guest free space unavailable',
                      'The guest agent did not report disk usage. Check free space inside the VM.', 'console')
    fraction, mount, free = max(usage)
    message = f'{mount} is the fullest reported volume at {fraction:.0%} used, with {free/1024**3:.2f} GiB free.'
    for used, path, remaining in usage:
        if path!=mount and path.upper() in ('C:', 'C:\\', '/'):
            message+=f' {path} has {remaining/1024**3:.2f} GiB free ({used:.0%} used).'
            break
    if fraction >= .9:
        return _check('space','attention','Guest disk is nearly full',message + ' Check files inside the guest before expanding storage.', 'hardware')
    return _check('space','ok','Guest disks below 90% used',message)


def _network(client, vm, adapters):
    if not adapters:
        return _check('network','attention','No virtual network adapter','Review the VM network settings and add an adapter if needed.', 'network')
    connected = [nic for nic in adapters if nic['connected'] and nic['bridge']]
    if not connected:
        return _check('network','attention','No connected bridge','Check the adapter link and bridge. An isolated guest may be intentional.', 'network')
    try:
        bridges = {row['iface']:row for row in client.call('GET', f"nodes/{vm['node']}/network") if row.get('iface')}
    except (RuntimeError, ValueError, requests.RequestException):
        return _check('network','unknown','Bridge status unavailable','Check the selected bridge on this node.', 'network')
    active = [nic for nic in connected if vm_hardware.enabled(bridges.get(nic['bridge'],{}).get('active'))]
    if len(active) != len(connected):
        return _check('network','attention','Check the selected bridge',
                      'At least one connected adapter uses a missing or inactive bridge. Check the node and VLAN assignment.', 'network')
    labels = [nic['slot']+' on '+nic['bridge']+(' · VLAN '+nic['vlan'] if nic['vlan'] else '') for nic in active]
    return _check('network','ok','Bridge active',', '.join(labels)+'. This checks the configured link only.', 'network')


def _login(manager, vm, identity, details):
    binding = manager.find('connections',management.target_id(vm))
    if not binding:
        return _check('login','info','No saved guest connection','Verify a login when you want to run scripts or install updates.', 'login')
    if binding.get('machine_identity') and binding['machine_identity'] != identity:
        return _check('login','attention','Login belongs to a different VM',
                      'Check the current guest before selecting a new login. This VM ID may have been reused.', 'login')
    if details['platform'] and binding.get('platform') != details['platform']:
        return _check('login','attention','Saved login platform differs','Check the operating system and choose a matching guest login.', 'login')
    try:
        address = ipaddress.ip_address(binding.get('host',''))
    except ValueError:
        address = None
    if address and str(address) not in {a['host'] for a in details['addresses']}:
        return _check('login','attention','Guest address changed',
                      'The saved IP differs from the guest report. Verify the current address and login before running scripts.', 'login')
    credential = manager.find('credentials',binding.get('credential_id')) or {}
    if not management.verified_login_time(binding,identity,credential.get('updated')):
        return _check('login','attention','Login needs verification',
                      'The current login has no matching verification. Test the account before using it for automation.', 'login')
    return _check('login','ok','Login previously verified',
                  'The saved account revision and VM identity match the last verification. No sign-in was attempted.')


def _access(client, vm, identity, details, resolve_remote):
    # The browser session resolver owns guest discovery, address policy and port selection.
    # Never accept an operator-supplied host, port or command for this check.
    try:
        remote, _ = resolve_remote(client, dict(vm, identity=identity))
    except (RuntimeError, ValueError, OSError, requests.RequestException):
        return _check('access','unknown','Could not verify the service',
                      'Refresh the machine, check the agent and select a current guest address.', 'overview')
    if not remote.get('kind'):
        if details['platform'] == 'windows':
            return _check('access','attention','Remote Desktop is off',
                          'Windows reported that RDP is disabled or its service is stopped. Check Remote Desktop in the console.', 'console')
        return _check('access','unknown','No supported remote service','Check the guest operating system through its console.', 'console')
    if remote['host'] not in {a['host'] for a in details['addresses'] if a.get('vm_nic')}:
        return _check('access','unknown','Guest address could not be matched',
                      'The selected address is not tied to a virtual adapter on this VM. Check the interface and MAC address.', 'network')
    service = 'Remote Desktop' if remote['kind']=='rdp' else 'SSH'
    port = remote['port']
    try:
        with socket.create_connection((remote['host'], port), timeout=3):
            pass
    except OSError:
        detail = ('Windows reports RDP enabled. ' if remote['kind']=='rdp' else 'Check that SSH is running. ')
        return _check('access','attention',f'{service} port unreachable',
                      detail + f'Proxmate could not open TCP {port}. Check the listener, guest firewall profile, source scope and route.', 'network')
    return _check('access','ok',f'{service} port reachable',
                  f'Proxmate opened TCP {port}. This does not verify a sign-in, the gateway or the remote identity.')


def register(app, manager, lifecycle, resolve_remote):
    @app.post('/api/simple/machine/troubleshoot')
    def troubleshoot_machine():
        data = request.get_json()
        vm = target(data)
        identity = data.get('identity')
        probe = data.get('check_access', False)
        if set(data)-{'node','vmid','identity','check_access'} or type(probe) is not bool:
            raise ValueError('Supply a VM, its current identity and an optional check_access boolean.')
        with operations.proxmox_session() as client:
            guest, config = lifecycle.guest(client, vm, False)
            if config.get('template') or not identity or stable_identity(config) != identity:
                raise ValueError('VM identity changed or is unavailable. Refresh before checking this machine.')
            running = guest.get('status') == 'running'
            hardware = vm_hardware.summary(config)
            checks = []
            if hardware['locked']:
                checks.append(_check('lock','attention','VM is locked',
                                     'Check Activity for a backup, migration or other work. Wait for it to finish.', 'activity'))
            if running:
                checks.append(_check('power','ok','VM running','Proxmox reports that the guest is powered on.'))
            else:
                checks.append(_check('power','attention','VM is not running',
                                     'Check its power state. Guest checks will be available after startup.', 'overview'))
            if not any(d['kind']=='disk' for d in hardware['drives']):
                checks.append(_check('disk','attention','No virtual disk attached',
                                     'Check the disk and boot order, unless you intended to start from the network or an ISO.', 'hardware'))
            checks.append(_network(client,vm,hardware['networks']))
            if not hardware['agent_enabled']:
                checks.append(_check('agent','attention','Guest agent disabled',
                                     'Enable QEMU Guest Agent for this VM and install its service inside the guest.', 'hardware'))
            elif running:
                details = machine.discover(client,vm,guest,config)
                if details['agent_status'] != 'responding':
                    checks.append(_check('agent','attention','Guest agent unavailable',
                                         'Check that the guest has finished booting and that its QEMU Guest Agent service is running.', 'console'))
                else:
                    checks.append(_check('agent','ok','Guest agent responding','The VM reported guest information.'))
                    if not details['addresses']:
                        checks.append(_check('address','attention','No usable guest address',
                                             'Check DHCP, static addressing and the adapter VLAN. Allow time for the guest to finish booting.', 'network'))
                    else:
                        checks.append(_check('address','ok','Guest address reported',
                                             ', '.join(a['host'] for a in details['addresses'][:8]), 'network'))
                        checks.append(_login(manager,vm,identity,details))
                        if probe:
                            checks.append(_access(client,vm,identity,details,resolve_remote))
                    checks.append(_disks(client,vm))
            machine.verify_identity(client, vm, identity)
        can_probe = any(c['code']=='address' and c['status']=='ok' for c in checks)
        return jsonify(checked_at=time.time(), checks=checks, can_check_access=can_probe)
