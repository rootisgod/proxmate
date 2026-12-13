"""Single-build lifetimes. Only a successful, verified build can arm its own timer."""
import re
import time

import lab_membership
import lab_power
import maintenance_timers
import operations
import vm_actions
import vm_hardware
from vm_config import lab_machine_identity


def review(settings, *, single):
    if not single:
        raise ValueError('Choose one new working VM to set a lifetime.')
    if (not isinstance(settings,dict) or set(settings)!={'hours','action'} or
            settings['action'] not in ('shutdown','delete')):
        raise ValueError('Choose when to shut down or delete this VM.')
    maintenance_timers.validate_hours(settings['hours'])
    return settings.copy()


def confirm(plan, data):
    if data.get('temporary_confirmed') is not True:
        raise ValueError('Approve the time limit and the scheduled action.')
    if plan['temporary']['action']=='delete' and data.get('delete_name')!=plan['configs'][0]['name']:
        raise ValueError('Type the exact VM name to approve permanent deletion.')


def allocation(cfg, current):
    """Pin all writable volumes before first login, including EFI and TPM state."""
    if any(re.fullmatch(r'(hostpci|usb|virtiofs)\d+', key) or key in ('args','hookscript','ivshmem')
           for key in current):
        raise ValueError('Host devices prevent automatic removal.')
    volumes = {}
    disks = set()
    for drive in vm_hardware.drives(current):
        if drive['kind']=='cdrom':
            if drive['volume'].startswith('/'):
                raise ValueError('Host devices prevent automatic removal.')
            continue
        slot, volume = drive['slot'], drive['volume']
        storage, _, path = volume.partition(':')
        # PVE directory storage uses <vmid>/vm-<vmid>-disk-0.qcow2, block storage
        # uses vm-<vmid>-disk-0. Refuse unowned, detached and pass-through disks.
        ident = cfg['vmid']
        if (drive['kind']=='unused' or not storage or
                not re.fullmatch(rf'(?:{ident}/)?(?:subvol|vm)-{ident}-(?:disk-\d+|cloudinit)(?:\.(?:raw|qcow2|vmdk))?',path)
                or volume in volumes.values()):
            raise ValueError('Unrecognised volumes prevent automatic removal. The VM is retained.')
        if drive['kind']=='disk':
            disks.add(slot)
        volumes[slot] = current[slot]
    data = {disk['slot'] for disk in cfg.get('data_disks',())}
    if len(disks-data)!=1 or not data.issubset(disks):
        raise ValueError('The disks do not match this build. The VM is retained.')
    return volumes


def _inspect(client, target, operation):
    resources = client.resources()
    cfg, live = vm_actions.inspect(client,resources,target,operation)
    if (not lab_machine_identity(cfg) or live['machine']!=target['machine'] or live['name']!=target['name']
            or vm_hardware.enabled(cfg.get('protection')) or any(
                r.get('vmid')==target['vmid'] and vm_hardware.enabled(r.get('protection')) for r in resources)):
        raise ValueError('The temporary VM changed or is protected. Check Inventory.')
    return cfg, live


def prepare(manager, job_id, payload):
    """Complete all remote reads before the atomic job completion and timer insert."""
    plan = payload['plan']
    cfg, lifetime = plan['config'], plan['temporary']
    build = manager.get('builds',job_id)
    if (payload.get('lab_run_id') or plan['purpose']!='vm' or not build.get('bootstrap_verified')
            or any(build[k]!=cfg[k] for k in ('node','vmid'))
            or payload['server_id']!=operations.connection_provider.current()['id']):
        raise ValueError('Could not verify the temporary VM. No timer was set.')
    target = dict(action='temporary-vm', operation=lifetime['action'], build_id=job_id,
                  node=cfg['node'], vmid=cfg['vmid'], name=cfg['name'], machine=build['machine_identity'])
    with operations.proxmox_session() as client:
        current, live = _inspect(client,target,'temporary')
        if target['operation']=='delete':
            if allocation(cfg,current)!=build.get('temporary_disks'):
                raise ValueError('Disks changed during setup. No timer was set.')
            deletion = vm_actions.deletion(client,target,current)
            if deletion['snapshots']:
                raise ValueError('Snapshots prevent automatic removal. No timer was set.')
            target.update(revision=live['revision'],deletion=deletion)
    verb = 'Delete' if target['operation']=='delete' else 'Shut down'
    return dict(scope=f"temporary/{cfg['node']}/{cfg['vmid']}/{target['machine']}",
                label=f"{verb} {cfg['name']} (VM {cfg['vmid']})", payload=target,
                due=int(time.time())+lifetime['hours']*3600)


def execute(manager, target, log):
    deleting = target['operation']=='delete'
    build = manager.get('builds',target['build_id'])
    if (target['operation'] not in ('shutdown','delete') or not build.get('bootstrap_verified')
            or target['machine']!=build['machine_identity'] or any(build[k]!=target[k] for k in ('node','vmid'))
            or lab_membership.owner(manager,target['server_id'],target)):
        raise ValueError('Could not verify the original temporary build. Check Inventory.')

    def check(operation):
        cfg, live = _inspect(client,target,operation)
        if deleting and (live['revision']!=target['revision'] or
                         vm_actions.deletion(client,target,cfg)!=target['deletion']):
            raise ValueError('Configuration, disks or snapshots changed. Automatic deletion cancelled.')
        if time.time()>target['deadline'] or target['server_id']!=operations.connection_provider.current()['id']:
            raise ValueError('The expiry window passed or the server changed. Check Inventory.')
        return cfg, live['status']

    with operations.proxmox_session() as client:
        _, state = check('temporary')
        if state=='running':
            lab_power.change_state(client,target,'shutdown',log)
        else:
            log('The temporary VM is already stopped.')
        if deleting:
            current, _ = check('delete-vm')
            vm_actions.delete_guest(manager,client,target,current,log)
