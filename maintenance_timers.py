"""One-off, server-bound approvals for snapshot expiry, temporary VMs and labs."""
import time
import uuid

from flask import jsonify, request

import job_queue
import operations


def arm(manager, con, *, scope, label, due, payload, ident=None):
    if any(item['enabled'] and item['scope'] == scope for item in records(manager, con)):
        raise ValueError('This action already has a timer. Cancel the earlier timer before scheduling another.')
    timer = dict(id=ident or uuid.uuid4().hex, scope=scope, label=label, due=due, enabled=True,
                 payload=payload, server_id=operations.connection_provider.current()['id'])
    con.execute("INSERT INTO records VALUES ('maintenance-timers',?,?)",(timer['id'],manager.encode(timer)))
    return public(timer)


def records(manager, con):
    for row in con.execute("SELECT value FROM records WHERE kind='maintenance-timers'"):
        yield manager.decode(row['value'])


def public(item):
    result={k:item[k] for k in ('id','scope','label','due','enabled','job_id','outcome') if k in item}
    target=item.get('payload',{})
    if target.get('action')=='temporary-vm':
        result['temporary']=dict(node=target['node'], vmid=target['vmid'], name=target['name'],
                                 identity=target['machine'], action=target['operation'], build_id=target['build_id'])
    return result


def validate_hours(hours):
    if type(hours) is not int or hours not in (1,4,8,24,72,168):
        raise ValueError('Choose 1, 4, 8, 24, 72 or 168 hours.')


def matching_vm_timers(timers, target, identity):
    server_id=operations.connection_provider.current()['id']
    for timer in timers:
        payload=timer.get('payload',{})
        if (timer['enabled'] and timer['server_id']==server_id and payload.get('action')=='temporary-vm'
                and payload['machine']==identity and all(payload[k]==target[k] for k in ('node','vmid'))):
            yield timer


def for_machine(manager, target, identity):
    timer=next(matching_vm_timers(manager.all('maintenance-timers'),target,identity),None)
    return public(timer) if timer else None


def pending(manager, con, data):
    if not isinstance(data.get('id'),str) or data.get('confirmed') is not True:
        raise ValueError('Confirm the timer change.')
    server_id=operations.connection_provider.current()['id']
    for timer in records(manager,con):
        if timer['id']==data['id'] and timer['server_id']==server_id and timer['enabled']:
            return timer
    raise ValueError('This timer is no longer pending. Check Activity.')


def retire_vm(manager, con, target):
    for timer in list(matching_vm_timers(records(manager,con),target,target['machine'])):
        save(manager,con,timer,'VM removed')


def save(manager, con, item, outcome):
    item.update(enabled=False, outcome=outcome)
    con.execute("UPDATE records SET value=? WHERE kind='maintenance-timers' AND id=?",
                (manager.encode(item),item['id']))


def tick(manager, now=None):
    # A disabled timer and its job become visible together. Never replay an overdue
    # destructive action after a long outage or retry an uncertain worker result.
    now = time.time() if now is None else now
    server_id = operations.connection_provider.current()['id']
    with manager.db() as con:
        con.execute('BEGIN IMMEDIATE')
        for item in list(records(manager,con)):
            if not item['enabled'] or item['due'] > now:
                continue
            if item['server_id'] != server_id or now > item['due'] + 900:
                save(manager,con,item,'Missed window or server changed. Review again.')
                continue
            payload = item['payload']
            if job_queue.busy_ids(con,manager.decode,job_queue.target_ids(payload)):
                continue
            payload.update(server_id=server_id, deadline=item['due']+900)
            ident = item['id']
            con.execute('INSERT INTO jobs VALUES (?,?,?,?,?,?,?)',
                        (ident,payload['action'],'queued',now,now,manager.encode(payload),'Scheduled · '+item['label']))
            item['job_id'] = ident
            save(manager,con,item,'Queued')


def register(app, manager):
    @app.get('/api/simple/timers')
    def timers():
        server_id = operations.connection_provider.current()['id']
        return jsonify(sorted([public(t) for t in manager.all('maintenance-timers') if t['server_id']==server_id],
                              key=lambda t:t['due'], reverse=True))

    @app.post('/api/simple/timers/cancel')
    def cancel_timer():
        data = request.get_json()
        with manager.db() as con:
            con.execute('BEGIN IMMEDIATE')
            timer = pending(manager,con,data)
            save(manager,con,timer,'Cancelled')
        return jsonify(public(timer))

    @app.post('/api/simple/timers/extend')
    def extend_timer():
        data=request.get_json()
        validate_hours(data.get('hours'))
        with manager.db() as con:
            con.execute('BEGIN IMMEDIATE')
            timer=pending(manager,con,data)
            if timer['payload'].get('action')!='temporary-vm':
                raise ValueError('Only temporary VM timers can be extended.')
            if (set(data)!={'id','due','hours','confirmed'} or type(data.get('due')) is not int or
                    timer['due']!=data['due'] or timer['due']<=time.time()):
                raise ValueError('The expiry has changed or passed. Refresh Schedules.')
            timer['due']+=data['hours']*3600
            con.execute("UPDATE records SET value=? WHERE kind='maintenance-timers' AND id=?",
                        (manager.encode(timer),timer['id']))
        return jsonify(public(timer))
