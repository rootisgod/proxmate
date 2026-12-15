"""Reviewed, serial power changes for the VMs created by one lab deployment."""
import time
import uuid
from contextlib import contextmanager

from requests import RequestException
from werkzeug.exceptions import Conflict

import diagnostics
import job_queue
import lab_inspection
import lab_membership
import management
import operations
from vm_config import reviewed_target_identity, vm_path


DESIRED = {'start':'running', 'shutdown':'stopped'}


def deployment_roles(run, *, cleaning=False):
    if run['status'] != 'succeeded':
        raise Conflict('Lab power controls require a successful deployment.')
    if run.get('removed') and not cleaning:
        raise Conflict('Machines have been removed from this deployment. Review remaining machines or rebuild from its definition.')
    keys, ids = set(), set()
    for role in run['machines']:
        if (role['mode'] not in ('create','existing') or role['key'] in keys or role['vmid'] in ids
                or not keys.issuperset(role['after'])):
            raise Conflict('The recorded deployment order or machine list is inconsistent.')
        keys.add(role['key'])
        ids.add(role['vmid'])
    roles = run['machines']
    if not any(r['mode'] == 'create' for r in roles):
        raise Conflict('This deployment only used existing machines.')
    return roles


def ordered_roles(run, direction):
    if direction not in ('start', 'shutdown', 'restart'):
        raise ValueError('Choose start, shutdown or restart for this lab.')
    roles = deployment_roles(run)
    return roles if direction == 'start' else roles[::-1]


@contextmanager
def power_session():
    # Avoid returning raw upstream error bodies in a review or a job log.
    try:
        with operations.proxmox_session() as client:
            yield client
    except (RuntimeError, RequestException, ValueError, KeyError, TypeError, AttributeError) as exc:
        diagnostics.event('lab.power_unavailable', **diagnostics.failure(exc))
        raise RuntimeError('Could not complete the power check or task. Inspect Proxmox before reviewing again.') from None


def power_state(client, role):
    current = client.call('GET', vm_path(role)+'/status/current')
    state = current.get('status')
    if state not in ('running','stopped') or current.get('qmpstatus', state) != state or current.get('lock'):
        raise Conflict(f"VM {role['vmid']} is busy or its power state is uncertain. Check it in Proxmox.")
    return state


def verified_guest(client, resources, role, identity):
    match, live = lab_inspection.check_identity(client, resources, role, identity)
    if not live:
        raise Conflict(f"VM {role['vmid']} could not be verified ({match}). Check this deployment.")
    reason = lab_inspection.protected_reason(role, live.guest, live.config, set())
    if reason:
        raise Conflict(f"VM {role['vmid']} is {reason}. Check its name, template, lock and protection settings.")
    return live.config, power_state(client, role)


def check_target(client, resources, role, identity, direction):
    config, state = verified_guest(client, resources, role, identity)
    skip = state == ('stopped' if direction=='restart' else DESIRED[direction])
    return dict(key=role['key'], node=role['node'], vmid=role['vmid'], name=role['name'], job_id=role['job_id'],
                identity=reviewed_target_identity(config), status=state,
                action='unchanged' if skip else direction)


def checked_targets(client, roles, identities, direction):
    resources = client.resources()
    return [check_target(client, resources, role, identities.get(role['key']), direction)
            for role in roles if role['mode'] == 'create']


def check_idle(con, manager, targets):
    busy = job_queue.busy_ids(con, manager.decode, {t['vmid'] for t in targets})
    if busy:
        raise Conflict(f'VM {min(busy)} is busy. Wait for active jobs to finish and review again.')


def review(manager, run, direction):
    roles = ordered_roles(run, direction)
    identities = lab_membership.recorded_identities(manager, run, roles)
    with power_session() as client:
        targets = checked_targets(client, roles, identities, direction)
    by_key = {t['key']:t for t in targets}
    machines = []
    for role in roles:
        row = {k:role[k] for k in ('key','name','vmid','node')}
        if role['mode'] == 'existing':
            row.update(action='existing')
        else:
            target = by_key[role['key']]
            row.update(status=target['status'], action=target['action'])
        machines.append(row)
    ident = expires = None
    with manager.db() as con:
        con.execute('BEGIN IMMEDIATE')
        check_idle(con, manager, targets)
        if any(t['action'] == direction for t in targets):
            plan = dict(operation='lab-power', direction=direction, name=run['name'],
                        server_id=run['server_id'], lab_run_id=run['id'], targets=targets)
            ident, now = uuid.uuid4().hex, time.time()
            expires = now + management.REVIEW_SECONDS
            con.execute('INSERT INTO plans VALUES (?,?,?)', (ident, now, manager.encode(plan)))
    return dict(id=ident, expires=expires, server_id=run['server_id'], run_id=run['id'], name=run['name'],
                operation=direction, machines=machines)


def confirm(manager, run, data):
    ident = management.word(data.get('plan_id'), 'reviewed lab power plan')
    if data.get('confirmed') is not True:
        raise ValueError('Confirm the reviewed power changes first.')
    job = dict(id=ident, url='/api/jobs/'+ident)
    with manager.db() as con:
        con.execute('BEGIN IMMEDIATE')
        saved = con.execute('SELECT payload FROM jobs WHERE id=?', (ident,)).fetchone()
        if saved:
            payload = manager.decode(saved['payload'])
            if (payload['action'] == 'lab-power' and payload.get('server_id') == run['server_id']
                    and payload.get('lab_run_id') == run['id']):
                return job
            raise ValueError('Choose a power review for this deployment.')
        plan = manager.load_plan(ident)
        if (plan.get('operation') != 'lab-power' or plan.get('lab_run_id') != run['id']
                or plan.get('server_id') != run['server_id']):
            raise ValueError('Choose a power review for this deployment.')
        check_idle(con, manager, plan['targets'])
        payload = dict(action='lab-power', plan=plan, server_id=run['server_id'], lab_run_id=run['id'])
        now = time.time()
        con.execute('INSERT INTO jobs VALUES (?,?,?,?,?,?,?)', (
            ident, 'lab-power', 'queued', now, now, manager.encode(payload), 'Queued reviewed lab power changes.'))
    diagnostics.event('job.queued', job_id=ident, action='lab-power')
    return job


def change_state(client, role, direction, log):
    label = f"{role['name']} (VM {role['vmid']})"
    log(f'Requesting {direction} for {label}.')
    params = {'timeout':120, 'forceStop':0} if direction == 'shutdown' else {}
    upid = client.call('POST', vm_path(role)+'/status/'+direction, **params)
    if not operations.is_task_id(upid):
        raise Conflict(f'No task ID was returned for {label}. Inspect Proxmox before trying again.')
    client.wait(role['node'], upid, log)
    if power_state(client, role) != DESIRED[direction]:
        raise Conflict(f'{label} did not reach the requested state. Check the lab before continuing.')
    log(f'{label} is {DESIRED[direction]}.')


def invalidate_tests(manager,run):
    """A shutdown can invalidate an earlier client test even if a later step fails."""
    if run.get('experience'):
        manager.put('lab-runs',dict(manager.get('lab-runs',run['id']),power_changed_at=time.time()))


def execute(manager, run, plan, log):
    direction = plan['direction']
    roles = [role for role in ordered_roles(run, direction) if role['mode'] == 'create']
    identities = lab_membership.recorded_identities(manager, run, roles)
    with power_session() as client:
        # A changed late role must block even the first action. Recheck each subsequent
        # guest again just before its turn, since an earlier task can take minutes.
        if (plan['server_id'] != run['server_id'] or plan['lab_run_id'] != run['id']
                or checked_targets(client, roles, identities, direction) != plan['targets']):
            raise Conflict('A machine or power state changed after review. Review the deployment again.')
        if any(t['action']!='unchanged' for t in plan['targets']):
            invalidate_tests(manager,run)
        for role, target in zip(roles, plan['targets']):
            label = f"{role['name']} (VM {role['vmid']})"
            current = check_target(client, client.resources(), role, identities[role['key']], direction)
            if current != target:
                raise Conflict(f'{label} changed during the operation. Check the lab before continuing.')
            if target['action'] == 'unchanged':
                log(f"{label} is already {target['status']}. Skipped.")
                continue
            change_state(client, role, 'shutdown' if direction=='restart' else direction, log)
        if direction=='restart':
            # Do not start a guest which was stopped before this job.
            for role, target in zip(reversed(roles),reversed(plan['targets'])):
                if target['action']=='unchanged':
                    continue
                current=check_target(client,client.resources(),role,identities[role['key']],'start')
                if current!=dict(target,status='stopped',action='start'):
                    raise Conflict(f"VM {role['vmid']} changed after shutdown. Review before starting it.")
                change_state(client, role, 'start', log)
