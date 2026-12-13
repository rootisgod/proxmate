"""Read-only reconciliation of a deployment with its original, server-bound guests."""
from collections import defaultdict
from dataclasses import dataclass
from urllib.parse import urlencode

import requests

import diagnostics
import job_queue
import management
import operations
from lab_membership import recorded_identities
from vm_config import lab_machine_identity, reviewed_target_identity, vm_path


@dataclass(frozen=True)
class LiveGuest:
    guest: dict
    config: dict
    identity: str


def current_usage(manager, matched):
    """Read the queue and login revisions together, after all network calls are complete."""
    users, bindings, revisions = defaultdict(set), {}, {}
    logins = {}
    with manager.db() as con:
        con.execute('BEGIN')
        busy = job_queue.busy_ids(con, manager.decode, {live.guest['vmid'] for live in matched.values()})
        for row in con.execute("SELECT credential_id FROM build_credential_defaults"):
            users[row[0]].add('default')
        for row in con.execute("SELECT kind,id,value FROM records WHERE kind IN ('connections','groups','recipes','schedules')"):
            record = manager.decode(row['value'])
            if row['kind'] == 'connections' and row['id'] in matched:
                bindings[row['id']] = record
            if record.get('credential_id'):
                users[record['credential_id']].add(row['id'] if row['kind'] == 'connections' else row['kind'])
            if row['kind'] == 'schedules':
                for target in record.get('plan', {}).get('targets', []):
                    users[target.get('connection', {}).get('credential_id')].add('schedule')
        for target, binding in bindings.items():
            credential = binding.get('credential_id')
            current = matched[target].identity
            if not credential or binding.get('machine_identity') != current:
                continue
            if credential not in revisions:
                row = con.execute("SELECT value FROM records WHERE kind='credentials' AND id=?", (credential,)).fetchone()
                revisions[credential] = manager.decode(row['value']).get('updated') if row else None
            logins[target] = dict(credential_use='shared' if users[credential] - {target} else 'linked',
                                  verified_at=management.verified_login_time(binding, current, revisions[credential]))
    return busy, logins


def check_identity(client, resources, role, expected) -> tuple[str, LiveGuest | None]:
    if not expected:
        return 'unrecorded', None
    guests = [r for r in resources if r.get('vmid') == role['vmid']]
    if not guests:
        return 'missing', None
    if len(guests) != 1 or guests[0].get('type') != 'qemu':
        return 'changed', None
    guest = guests[0]
    if guest.get('node') != role['node']:
        return 'moved', None
    try:
        config = client.call('GET', vm_path(role)+'/config')
    except (RuntimeError, requests.RequestException, ValueError, KeyError) as exc:
        diagnostics.event('lab.inspection_unavailable', vmid=role['vmid'], **diagnostics.failure(exc))
        return 'unavailable', None
    identity = lab_machine_identity(config) if isinstance(config, dict) else None
    if not identity:
        return 'unavailable', None
    current = reviewed_target_identity(config) if role['mode'] == 'existing' else identity
    if current != expected:
        return 'changed', None
    return 'matched', LiveGuest(guest, config, identity)


def protected_reason(role, guest, config, busy):
    if role['mode'] == 'existing':
        return 'existing'
    if guest.get('template') or config.get('template'):
        return 'template'
    if role['vmid'] in busy:
        return 'busy'
    if (any(source.get('lock') or source.get('protection') for source in (guest, config))
            or config.get('name') != role['name'] or guest.get('name', role['name']) != role['name']):
        return 'protected'


def cleanup_reason(role, guest, config, busy):
    reason = protected_reason(role, guest, config, busy)
    if reason:
        return reason
    if guest.get('status') == 'running':
        return 'running'
    return 'review' if guest.get('status') == 'stopped' else 'protected'


def inspect(manager, run, roles):
    identities = recorded_identities(manager, run, roles)
    result, matched = [], {}
    with operations.proxmox_session() as client:
        resources = client.resources()
        for role in roles:
            key = role['key']
            match, live = check_identity(client, resources, role, identities.get(key))
            result.append(dict(key=key, identity=match, cleanup='unverified'))
            if live:
                matched[management.target_id(role)] = live
    if not matched:
        return result
    busy, logins = current_usage(manager, matched)
    for role, row in zip(roles, result):
        if row['identity'] != 'matched':
            continue
        target = management.target_id(role)
        live = matched[target]
        guest, config = live.guest, live.config
        row.update(power=guest.get('status') or 'unknown', current_name=config.get('name') or guest.get('name'),
                   cleanup=cleanup_reason(role, guest, config, busy), verified_at=None, credential_use='none')
        if guest.get('template') or config.get('template'):
            continue
        row.update(logins.get(target, {}))
        if row['power'] == 'running':
            row['console_url'] = '/api/simple/labs/runs/'+run['id']+'/console?'+urlencode({'job_id':role['job_id']})
    return result
