"""Reviewed machine changes. The same target checks run before each Proxmox write."""
import requests

import diagnostics
import job_queue
import lab_checkpoints
import lab_membership
import maintenance_timers
import operations
import vm_edits
import vm_hardware
import vm_snapshots
from vm_config import config_identity, lab_machine_identity, stable_identity, vm_path

SNAPSHOTS = {'snapshot','restore','delete-snapshot'}
OPS = set(vm_edits.FIELDS) | SNAPSHOTS | {'restart','delete-vm'}
STOPPED = {'delete-vm','add-disk','restore'}
RISK = {'delete-vm','delete-snapshot','restore','network','expand-disk'}


def idle(manager, con, targets):
    busy = job_queue.busy_ids(con,manager.decode,{t['vmid'] for t in targets})
    if busy:
        raise ValueError(f'VM {min(busy)} has an active job. Wait for it to finish before making changes.')


def inspect(client, resources, target, operation):
    matches = [r for r in resources if r.get('vmid')==target['vmid']]
    if (len(matches)!=1 or matches[0].get('type')!='qemu' or matches[0].get('node')!=target['node']):
        raise ValueError('The target VM is missing or moved. Refresh Inventory.')
    guest = matches[0]
    path = vm_path(target)
    cfg = client.call('GET',path+'/config')
    if (not stable_identity(cfg) or any(r.get('template') or r.get('lock') for r in (guest,cfg)) or
            cfg.get('name') and guest.get('name') and cfg['name']!=guest['name']):
        raise ValueError('Check VM identity, template status, name and locks before making changes.')
    if operation in ('delete-vm','delete-snapshot','restore') and any(
            vm_hardware.enabled(r.get('protection')) for r in (guest,cfg)):
        raise ValueError('VM protection is enabled. No objects will be removed or restored.')
    state = client.call('GET',path+'/status/current')
    status = state.get('status')
    if status not in ('running','stopped') or state.get('qmpstatus',status)!=status or state.get('lock'):
        raise ValueError('The VM is busy or paused. Check its power state.')
    if operation in STOPPED and status!='stopped':
        raise ValueError('Shut down the VM and review again. This operation needs a stopped machine.')
    if operation=='restart' and status!='running':
        raise ValueError('Only running VMs can be restarted.')
    if cfg.get('template') or state.get('template'):
        raise ValueError('Templates cannot be changed here.')
    return cfg, dict(node=target['node'], vmid=target['vmid'], name=cfg.get('name') or guest.get('name') or '',
                     status=status, machine=stable_identity(cfg), revision=config_identity(cfg))


def deletion(client, target, cfg):
    if not lab_machine_identity(cfg):
        raise ValueError('A valid VM UUID is required for removal.')
    rows = list(vm_hardware.drives(cfg))
    if any(row['volume'].startswith('/') for row in rows) or any(k in cfg for k in ('args','hookscript')):
        raise ValueError('This guest has host-specific resources. Inspect it in Proxmox before removal.')
    disks = [r['slot']+' · '+r['volume'] for r in rows if r['kind']!='cdrom']
    snapshots = vm_snapshots.inventory(client,target)
    if any(s.get('snapstate') for s in snapshots):
        raise ValueError('A snapshot operation is still underway.')
    return dict(disks=disks, snapshots=sorted(s['name'] for s in snapshots if s['name']!='current'),
                snapshot_ids=sorted(vm_snapshots.identity(s) for s in snapshots if s['name']!='current'))


def delete_guest(manager, client, target, cfg, log, *, member=None):
    if deletion(client,target,cfg)!=target['deletion']:
        raise ValueError('Disks or snapshots changed since review. Review again.')
    path = vm_path(target)
    # Do not purge related jobs/HA rules or request removal of unreferenced disks.
    current = client.call('GET',path+'/config')
    if current.get('lock') or config_identity(current)!=target['revision']:
        raise ValueError('VM changed before removal.')
    vm_snapshots.wait(client,target,client.call('DELETE',path),log)
    if any(g.get('vmid')==target['vmid'] for g in client.resources()):
        raise ValueError('The VM ID is still present. Check Inventory before trying again.')
    key = f"{target['node']}:{target['vmid']}"
    with manager.db() as con:
        con.execute('BEGIN IMMEDIATE')
        row = con.execute("SELECT value FROM records WHERE kind='connections' AND id=?",(key,)).fetchone()
        if row and manager.decode(row['value']).get('machine_identity')==target['machine']:
            con.execute("DELETE FROM records WHERE kind='connections' AND id=?",(key,))
        vm_snapshots.retire_expiries(manager,con,target)
        maintenance_timers.retire_vm(manager,con,target)
        if member:
            lab_membership.record_removal(manager,con,member)
    log(f"Removed VM {target['vmid']}. Saved logins, backups and job history were retained.")


def review(manager, client, data, targets):
    operation = data['operation']
    if operation not in ('restart','snapshot','restore') and len(targets)!=1:
        raise ValueError('Select one VM for this change.')
    with manager.db() as con:
        idle(manager,con,targets)
    plan = dict(operation=operation, vm_action=True, server_id=operations.connection_provider.current()['id'],
                dangerous=operation in RISK, targets=[], changes=[], notes=[], tasks=[], snapshot_before=False)
    if operation=='snapshot':
        plan.update(vm_snapshots.settings(data))
        plan['dangerous'] = bool(plan['expires_in_hours'])
        plan['notes'] = ['Captures disk and VM configuration without RAM. Keep a separate backup for recovery.']
        if plan['expires_in_hours']:
            plan['notes'].append(f"Automatically remove the matching snapshot after {plan['expires_in_hours']} hours.")
    elif operation in SNAPSHOTS:
        plan['snapshot'] = vm_snapshots.name(data.get('snapshot',''))
        plan['notes'] = (['This replaces the current VM disks and configuration. Verify guest logins after restoring.',
                          'For domain controllers, check directory recovery and replication before reconnecting.']
                         if operation=='restore' else ['Permanently removes this recovery point. The current VM is retained.'])
    elif operation=='restart':
        plan['notes'] = ['Requests a graceful reboot with a 120 second timeout. Pending VM changes may take effect.']
    resources = client.resources()
    for requested in targets:
        cfg, target = inspect(client,resources,requested,operation)
        if data.get('identity',target['machine'])!=target['machine'] or data.get('revision',target['revision'])!=target['revision']:
            raise ValueError('The VM or its hardware has changed. Refresh the machine before reviewing again.')
        if operation in vm_edits.FIELDS:
            edit = vm_edits.edit(client,resources,target,cfg,operation,data.get('settings'))
            plan.update(settings=data['settings'], values=edit['values'], asset=edit['asset'],
                        changes=edit['changes'], notes=edit['notes'])
            if operation=='media' and target['status']=='running' and data['settings']['slot'] not in cfg:
                plan['notes'].append('A newly added CD drive may require a full shutdown and start.')
        elif operation=='delete-vm':
            target['deletion'] = deletion(client,target,cfg)
            plan.update(confirmation=f"DELETE {target['vmid']}", notes=[
                'Permanently removes this VM, its owned disks and snapshots. Verify a separate backup first.',
                'Retains backups, ISO files, saved logins and job history. Removes only the matching Proxmate guest connection.'])
            plan['changes'] = [vm_edits.change(label,', '.join(target['deletion'][key]) or 'None','Removed')
                               for key,label in [('disks','Disks'),('snapshots','Snapshots')]]
        elif operation in SNAPSHOTS:
            row = vm_snapshots.find(client,target,plan['snapshot'],creating=operation=='snapshot')
            if row:
                target['snapshot_identity'] = vm_snapshots.identity(row)
                if operation=='restore' and row.get('vmstate'):
                    plan['notes'].append('This snapshot includes RAM. Proxmox will start the VM after rollback.')
                plan['changes'].append(vm_edits.change('VM '+str(target['vmid']),plan['snapshot'],
                                                       'Restored' if operation=='restore' else 'Removed'))
        if operation in ('delete-vm','delete-snapshot','restore'):
            member=lab_membership.owner(manager,plan['server_id'],target)
            if member:
                target['member']=member
                name=member['name']
                if operation=='delete-vm':
                    plan['notes'].append(f'VM {target["vmid"]} belongs to {name}. Removing it ends whole-lab power controls, timers and checkpoints. Other VMs retain their disks and snapshots.')
                elif operation=='restore':
                    plan['notes'].append(f'Restoring just this VM can break coordinated recovery and identity checks for {name}. Use Manage lab to restore the entire checkpoint.')
                else:
                    point=lab_checkpoints.for_machine(manager,member).get(target['snapshot_identity'])
                    if point:
                        target['checkpoint']=point['id']
                        plan['notes'].append(f'This removes the recovery point for the entire {name} lab. Snapshots on other VMs remain available individually.')
        plan['targets'].append(target)
    return plan


def summary(plan):
    return dict(operation=plan['operation'],targets=[{k:t[k] for k in ('node','vmid','name','status')} for t in plan['targets']],
                tasks=[],snapshot_before=False,dangerous=plan['dangerous'],notes=plan['notes'],changes=plan['changes'],
                settings=plan.get('settings') or {k:plan[k] for k in ('snapshot','description','expires_in_hours') if k in plan},
                **({'confirmation':plan['confirmation']} if plan.get('confirmation') else {}))


def perform(manager, client, plan, target, log):
    operation = plan['operation']
    resources = client.resources()
    cfg, live = inspect(client,resources,target,operation)
    if live['machine']!=target['machine'] or (not plan.get('automatic') and
             (live['revision']!=target['revision'] or live['status']!=target['status'])):
        raise ValueError('VM identity, hardware or power state changed since review. Refresh and review again.')
    path = vm_path(target)
    if operation in ('delete-vm','delete-snapshot','restore') and not plan.get('automatic'):
        member=lab_membership.owner(manager,plan['server_id'],target)
        if member!=target.get('member'):
            raise ValueError('Lab membership changed since review. Review again.')
        if operation=='delete-snapshot':
            point=lab_checkpoints.for_machine(manager,member).get(target['snapshot_identity'])
            if (point and point['id'])!=target.get('checkpoint'):
                raise ValueError('Lab checkpoint membership changed. Review again.')
    if operation in vm_edits.FIELDS:
        edit = vm_edits.edit(client,resources,target,cfg,operation,plan['settings'])
        if edit['values']!=plan['values'] or edit['asset']!=plan['asset']:
            raise ValueError('The reviewed hardware or ISO changed. Review again.')
        if operation=='expand-disk':
            task = client.call('PUT',path+'/resize',digest=cfg['digest'],**edit['values'])
        else:
            task = client.call('POST',path+'/config',digest=cfg['digest'],**edit['values'])
        vm_snapshots.wait(client,target,task,log)
        current = client.call('GET',path+'/config')
        if stable_identity(current)!=target['machine']:
            raise ValueError('Cannot confirm VM identity after the change. Inspect Inventory.')
        for note in edit['notes']:
            log(note)
        log('Configuration saved. Check pending hardware changes on the next full start.')
    elif operation=='restart':
        vm_snapshots.wait(client,target,client.call('POST',path+'/status/reboot',timeout=120),log)
        if client.call('GET',path+'/status/current').get('status')!='running':
            raise ValueError('Proxmox completed the request but the VM is not running. Check the console.')
    elif operation=='delete-vm':
        delete_guest(manager,client,target,cfg,log,member=target.get('member'))
    elif operation=='snapshot':
        vm_snapshots.create(manager,client,target,cfg,plan,log)
    elif operation in ('delete-snapshot','restore'):
        vm_snapshots.apply(manager,client,target,cfg,plan,log)
        if target.get('checkpoint'):
            with manager.db() as con:
                con.execute("DELETE FROM records WHERE kind='lab-checkpoints' AND id=?",(target['checkpoint'],))
    else:
        raise ValueError('Unsupported VM action.')


def execute(manager, client, plan, log):
    if plan.get('server_id') and plan['server_id']!=operations.connection_provider.current()['id']:
        raise ValueError('Review the VM on the current server.')
    failures = 0
    for target in plan['targets']:
        label = f"{target['node']}:{target['vmid']}"
        try:
            perform(manager,client,plan,target,log)
            log(label+' RESULT: succeeded')
        except Exception as error:
            diagnostics.event('machine.action_failed', operation=plan['operation'], vmid=target['vmid'], **diagnostics.failure(error))
            reason = str(error) if isinstance(error,ValueError) and not isinstance(error,requests.RequestException) else (
                'Check VM permissions, available storage and Proxmox task history before trying again.')
            log(label+' RESULT: failed - '+reason)
            failures += 1
    if failures:
        raise RuntimeError(f'{failures} of {len(plan["targets"])} VM changes failed. Inspect per-VM results.')
