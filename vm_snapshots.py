"""Snapshot identity and lifetime for individual VMs and lab checkpoints."""
import re
import time
import uuid

import maintenance_timers
import operations
from vm_config import json_digest, stable_identity, vm_path
from vm_hardware import enabled


def name(value=None):
    if value is None:
        return 'proxmate-' + uuid.uuid4().hex[:16]
    if (not isinstance(value,str) or not re.fullmatch(r'[A-Za-z][a-zA-Z0-9_-]{0,39}',value)
            or value.lower() in ('current','pending')):
        raise ValueError('Use 1–40 letters, numbers, dashes or underscores, starting with a letter. Choose a unique snapshot name.')
    return value


def settings(data):
    description = data.get('description','')
    if not isinstance(description,str) or len(description)>1000 or '\0' in description:
        raise ValueError('Use a snapshot description of up to 1,000 characters.')
    hours = data.get('expires_in_hours',0)
    if type(hours) is not int or not 0 <= hours <= 8760:
        raise ValueError('Choose 1–8,760 hours until expiry or 0 to keep the snapshot.')
    return dict(snapshot=name(data.get('snapshot')),description=description.strip(),expires_in_hours=hours)


def identity(row):
    return json_digest({k:row.get(k) for k in ('name','snaptime','description','vmstate')})


def scope(target, fingerprint):
    return f"snapshot/{target['node']}/{target['vmid']}/{fingerprint}"


def inventory(client, target):
    rows = client.call('GET',vm_path(target)+'/snapshot')
    if not isinstance(rows,list) or any(not isinstance(s,dict) or not s.get('name') for s in rows):
        raise ValueError('Could not read the snapshot list. Refresh the machine and try again.')
    return rows


def expiry_target(timer, server_id):
    if not (timer['enabled'] and timer['server_id']==server_id and timer['scope'].startswith('snapshot/')):
        return None
    plan=timer['payload']['plan']
    if plan['operation']=='delete-snapshot' and plan.get('automatic') and len(plan['targets'])==1:
        return plan['targets'][0]


def retire_expiries(manager, con, target, *, fingerprint=None):
    """A recycled VM ID must never lose another guest's timer."""
    server_id=operations.connection_provider.current()['id']
    for timer in list(maintenance_timers.records(manager,con)):
        owner=expiry_target(timer,server_id)
        if owner and all(owner[key]==target[key] for key in ('node','vmid','machine')):
            if fingerprint is None:
                maintenance_timers.save(manager,con,timer,'VM removed')
            elif owner['snapshot_identity']==fingerprint:
                maintenance_timers.save(manager,con,timer,'Snapshot removed')


def timeline(manager, client, target, checkpoints):
    # UI annotations are local. Never trust, retain or mutate them on upstream rows.
    fields=('name','description','snaptime','snapstate','parent','vmstate','digest','running')
    rows = [{key:row[key] for key in fields if key in row} for row in inventory(client,target)]
    server_id=operations.connection_provider.current()['id']
    timers = {t['scope']:t for t in manager.all('maintenance-timers')
              if (owner:=expiry_target(t,server_id)) and owner['machine']==target['machine']}
    for row in rows:
        if row['name']=='current':
            continue
        fingerprint=identity(row)
        if fingerprint in checkpoints:
            row['checkpoint']=checkpoints[fingerprint]
        timer = timers.get(scope(target,fingerprint))
        if timer:
            row.update(expires_at=timer['due'], timer_id=timer['id'])
    return rows


def find(client, target, snapshot, *, creating=False):
    match = next((s for s in inventory(client,target) if s['name']==snapshot),None)
    if creating:
        if match:
            raise ValueError('This snapshot name already exists. Choose a different name.')
        return
    if not match or match.get('snapstate') or not match.get('snaptime'):
        raise ValueError('The snapshot is missing or still changing. Refresh the timeline.')
    return match


def wait(client, target, task, log):
    if not operations.is_task_id(task):
        raise ValueError('No Proxmox task ID was returned. Inspect the VM before trying again.')
    client.wait(target['node'],task,log)


def create(manager, client, target, config, parameters, log):
    snap = parameters['snapshot']
    path = vm_path(target)
    find(client,target,snap,creating=True)
    wait(client,target,client.call('POST',path+'/snapshot',snapname=snap,vmstate=0,
                                   description=parameters['description']),log)
    row = find(client,target,snap)
    log(f"Created {snap} on VM {target['vmid']}.")
    hours = parameters['expires_in_hours']
    if hours:
        current = client.call('GET',path+'/config')
        if (not stable_identity(config) or stable_identity(current)!=stable_identity(config)
                or row.get('description','').strip()!=parameters['description']):
            raise ValueError('Snapshot created but the VM or snapshot changed. Check it manually. Expiry was not scheduled.')
        fingerprint = identity(row)
        vm = dict(node=target['node'], vmid=target['vmid'], name=target['name'],
                  machine=stable_identity(config), snapshot_identity=fingerprint)
        plan = dict(operation='delete-snapshot',targets=[vm],snapshot=snap,automatic=True,vm_action=True)
        with manager.db() as con:
            con.execute('BEGIN IMMEDIATE')
            maintenance_timers.arm(manager,con,scope=scope(target,fingerprint),label=f"Expire {snap} on VM {target['vmid']}",
                                   due=time.time()+hours*3600,payload=dict(action='manage',plan=plan))
        log(f'Automatic removal scheduled in {hours} hours.')
    return identity(row)


def invalidate_verification(manager, target):
    # A rollback can undo an in-guest password or SSH host-key change, even if the
    # generation ID stays the same. Do not reuse a previous successful login.
    key = f"{target['node']}:{target['vmid']}"
    with manager.db() as con:
        con.execute('BEGIN IMMEDIATE')
        row = con.execute("SELECT value FROM records WHERE kind='connections' AND id=?", (key,)).fetchone()
        if row:
            binding = manager.decode(row['value'])
            if binding.get('machine_identity')==target['machine']:
                binding.pop('verified_at',None)
                binding.pop('credential_revision',None)
                binding['updated']=time.time()
                con.execute("UPDATE records SET value=? WHERE kind='connections' AND id=?",(manager.encode(binding),key))


def apply(manager, client, target, config, plan, log):
    snap = name(plan['snapshot'])
    row = find(client,target,snap)
    fingerprint = identity(row)
    if fingerprint != target['snapshot_identity'] or stable_identity(config) != target['machine']:
        raise ValueError('The snapshot or VM changed. Inspect the timeline before reviewing again.')
    path = vm_path(target)+'/snapshot/'+snap
    if plan['operation']=='restore':
        invalidate_verification(manager,target)
        wait(client,target,client.call('POST',path+'/rollback',start=0),log)
        log('Restored disk and configuration state. Recheck VM identity, time and guest login before using the machine.')
        return
    if enabled(config.get('protection')):
        raise ValueError('VM protection is enabled. Snapshot retained.')
    wait(client,target,client.call('DELETE',path),log)
    if any(s['name']==snap for s in inventory(client,target)):
        raise ValueError('Proxmox still lists this snapshot. Inspect the VM before retrying.')
    with manager.db() as con:
        con.execute('BEGIN IMMEDIATE')
        retire_expiries(manager,con,target,fingerprint=fingerprint)
    log(f"Removed snapshot {snap} from VM {target['vmid']}.")
