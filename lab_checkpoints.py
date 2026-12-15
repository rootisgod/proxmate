"""Proof of one complete set of stopped-VM snapshots for a lab deployment."""
import time

from werkzeug.exceptions import Conflict

import vm_hardware
import vm_snapshots
from vm_config import (config_identity, lab_machine_identity, reviewed_target_identity, safe_guest_config,
                       smbios_uuid, vm_path)


def public(record):
    return {k:record[k] for k in ('id','snapshot','description','created')}


def for_machine(manager, member):
    """Show a lab link only on the exact snapshot taken for this creation job."""
    if not member:
        return {}
    points={}
    for record in manager.all('lab-checkpoints'):
        if record['server_id']!=member['server_id'] or record['run_id']!=member['run_id']:
            continue
        proof=record['members'].get(member['key'])
        if proof and proof['job_id']==member['job_id']:
            points[proof['fingerprint']]=dict(id=record['id'],run_id=record['run_id'],name=member['name'])
    return points


def for_run(manager, run):
    rows = [public(c) for c in manager.all('lab-checkpoints')
            if c['server_id']==run['server_id'] and c['run_id']==run['id']]
    return sorted(rows,key=lambda c:c['created'],reverse=True)


def read(manager, run, ident):
    record = manager.get('lab-checkpoints',ident)
    if (record['server_id']!=run['server_id'] or record['run_id']!=run['id'] or
            set(record['members'])!={r['key'] for r in run['machines'] if r['mode']=='create'}):
        raise Conflict('Choose a complete checkpoint for this deployment.')
    return record


def check_config(config):
    if not smbios_uuid(config):
        raise Conflict('A valid SMBIOS UUID is required to verify the guest across a restore.')
    safe_guest_config(config)


def snapshot_config(client, target, name, config):
    saved = client.call('GET',vm_path(target)+'/snapshot/'+name+'/config')
    check_config(saved)
    if smbios_uuid(saved)!=smbios_uuid(config) or saved.get('name')!=target['name']:
        raise Conflict('The checkpoint belongs to a different VM or name.')
    return saved


def revision(config):
    # Proxmox can reparent a snapshot when an earlier point is removed.
    # Its position in the tree does not change the captured guest state.
    return config_identity({key:value for key,value in config.items() if key!='parent'})


def matches(member, config):
    # Accept an original proof that included the parent only on an exact match.
    return member['revision'] in (revision(config),config_identity(config))


def prove(client, role, config, record, *, reset=False):
    """Match both the actual snapshot and the original creation job at this position."""
    member = record['members'][role['key']]
    name = record['snapshot']
    row = vm_snapshots.find(client,role,name)
    current = vm_snapshots.identity(row)
    saved = snapshot_config(client,role,name,config)
    if (member['job_id']!=role['job_id'] or member['fingerprint']!=current
            or not matches(member,saved)):
        raise Conflict(f"Checkpoint {name} changed on VM {role['vmid']}. No substitute snapshot is allowed.")
    if reset:
        check_config(config)
        def disks(cfg):
            return {d['slot']:cfg[d['slot']] for d in vm_hardware.drives(cfg) if d['kind']!='cdrom'}
        if disks(config)!=disks(saved):
            raise Conflict(f"Disks changed on VM {role['vmid']}. Check the machine before a manual restore.")
    return current


def capture(manager, client, target, config, plan, log):
    parameters = dict(snapshot=plan['snapshot'],description=plan['description'],expires_in_hours=0)
    fingerprint = vm_snapshots.create(manager,client,target,config,parameters,log)
    saved = snapshot_config(client,target,plan['snapshot'],config)
    if reviewed_target_identity(saved)!=reviewed_target_identity(config):
        raise Conflict('The captured machine changed. Check the per-VM snapshot timelines.')
    return dict(job_id=target['job_id'],fingerprint=fingerprint,revision=revision(saved))


def complete(manager, run, plan, members):
    manager.put('lab-checkpoints',dict(id=plan['checkpoint_id'],server_id=run['server_id'],run_id=run['id'],
                                      snapshot=plan['snapshot'],description=plan['description'],
                                      created=time.time(),members=members))


def restored(manager, client, run, target, config, checkpoint):
    """Only a completed, reviewed restore can advance the lab's recorded generation."""
    current = client.call('GET',vm_path(target)+'/config')
    saved = snapshot_config(client,target,checkpoint['snapshot'],config)
    member = checkpoint['members'][target['key']]
    if (current.get('lock') or smbios_uuid(config)!=smbios_uuid(current) or
            not matches(member,saved) or
            reviewed_target_identity(current)!=reviewed_target_identity(dict(saved,vmgenid=current.get('vmgenid')))):
        raise Conflict('Could not verify the restored VM and its disks. Inspect the lab before continuing.')
    identity=lab_machine_identity(current)
    if identity!=target['machine']:
        build=manager.get('builds',target['job_id'])
        manager.put('lab-generations',dict(id=target['job_id'],server_id=run['server_id'],run_id=run['id'],
                    node=target['node'],vmid=target['vmid'],original=build['machine_identity'],
                    identity=identity,checkpoint_id=checkpoint['id'],created=time.time()))
    return current
