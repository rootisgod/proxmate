"""Verify the job that created a lab member and reconcile its removal."""
import time

from cryptography.fernet import InvalidToken

import diagnostics
import maintenance_timers
from vm_config import target as vm_target


def recorded_target(role, run, payload, build):
    """Never infer ownership from the current occupant of a VM ID or from a name."""
    if payload.get('server_id') != run['server_id'] or payload.get('lab_run_id') != run['id']:
        return None
    plan = payload.get('plan', {})
    target = vm_target(role)
    if role['mode'] == 'existing':
        targets = plan.get('targets', [])
        if (payload['action'] == 'manage' and plan.get('lab_existing') and len(targets) == 1
                and vm_target(targets[0]) == target):
            return targets[0].get('identity')
    elif (role['mode'] == 'create' and payload['action'] == 'simple' and build
          and build.get('id') == role['job_id'] and vm_target(build) == target
          and vm_target(plan['config']) == target):
        return build.get('machine_identity')
    return None


def recorded_identities(manager, run, roles):
    identities = {}
    with manager.db() as con:
        saved = {r['id']:r for r in con.execute("""SELECT j.id,j.payload,b.value AS build,g.value AS generation FROM lab_jobs l
            JOIN jobs j ON j.id=l.job_id LEFT JOIN records b ON b.kind='builds' AND b.id=j.id
            LEFT JOIN records g ON g.kind='lab-generations' AND g.id=j.id
            WHERE l.run_id=?""", (run['id'],))}
    for role in roles:
        row = saved.get(role['job_id'])
        if not row:
            continue
        try:
            build = manager.decode(row['build']) if row['build'] else None
            original = recorded_target(role, run, manager.decode(row['payload']), build)
            if original and role['mode']=='create' and row['generation']:
                # A confirmed rollback can rotate vmgenid. Keep original build and login
                # evidence immutable and scope its successor strictly to this role.
                generation = manager.decode(row['generation'])
                if (generation['original']!=original or generation['id']!=role['job_id']
                        or generation['run_id']!=run['id'] or generation['server_id']!=run['server_id']
                        or vm_target(generation)!=vm_target(role)):
                    continue
                original = generation['identity']
            if role['key'] not in run.get('removed',[]):
                identities[role['key']] = original
        except (InvalidToken, ValueError, KeyError, TypeError, AttributeError) as exc:
            diagnostics.event('lab.record_unavailable', job_id=role['job_id'], **diagnostics.failure(exc))
    return identities


def link(run, role):
    return dict(run_id=run['id'],server_id=run['server_id'],name=run['name'],key=role['key'],job_id=role['job_id'])


def owner(manager, server_id, target):
    """Resolve an individual VM to the same creation proof used by lab actions."""
    if not target.get('machine'):
        return None
    for run in manager.all('lab-runs'):
        if run['server_id']!=server_id or run.get('retired_at'):
            continue
        for role in run['machines']:
            if (role.get('mode','create')!='create' or role['node']!=target['node'] or
                    role['vmid']!=target['vmid'] or role['key'] in run.get('removed',[])):
                continue
            if recorded_identities(manager,run,[dict(role,mode='create')]).get(role['key'])==target['machine']:
                return link(run,role)
    return None


def timer_scope(ident):
    return 'lab/'+ident+'/'


def record_removal(manager, con, member):
    """Publish partial progress so the remaining machines can still be cleaned up."""
    ident=member['run_id']
    saved=con.execute("SELECT value FROM records WHERE kind='lab-runs' AND id=?",(ident,)).fetchone()
    updated=manager.decode(saved['value'])
    removed=updated.setdefault('removed',[])
    if member['key'] not in removed:
        removed.append(member['key'])
    def outstanding(role):
        if role.get('mode','create')!='create' or role['key'] in removed:
            return False
        job=con.execute('SELECT status FROM jobs WHERE id=?',(role['job_id'],)).fetchone()
        # A blocked creation never ran and leaves no machine to remove.
        return not job or job['status']!='blocked'
    if not any(outstanding(m) for m in updated['machines']):
        updated['retired_at']=time.time()
    con.execute("UPDATE records SET value=? WHERE kind='lab-runs' AND id=?",(manager.encode(updated),ident))
    for item in list(maintenance_timers.records(manager,con)):
        if item['enabled'] and item['server_id']==member['server_id'] and item['scope'].startswith(timer_scope(ident)):
            maintenance_timers.save(manager,con,item,'Lab removal started')
    # Remaining snapshots still belong to their VMs, but no complete set exists.
    rows=con.execute("SELECT id,value FROM records WHERE kind='lab-checkpoints'").fetchall()
    for row in rows:
        point=manager.decode(row['value'])
        if point['server_id']==member['server_id'] and point['run_id']==ident:
            con.execute("DELETE FROM records WHERE kind='lab-checkpoints' AND id=?",(row['id'],))
