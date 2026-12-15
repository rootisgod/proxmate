"""Approve and execute deployment-scoped checkpoints, cleanup and one-time timers."""
import time
import uuid

from werkzeug.exceptions import Conflict

import diagnostics
import lab_baseline
import lab_checkpoints
import lab_membership
import lab_power
import maintenance_timers
import management
import vm_actions
import vm_snapshots
from vm_config import config_identity, lab_machine_identity, reviewed_target_identity


TIMERS = ('auto-shutdown','expire-lab')
PARTIAL = ('shutdown-partial','delete-partial')
REMOVE = ('delete-lab','expire-lab','delete-partial')
CHECKPOINT = ('restore-checkpoint','delete-checkpoint','reset-lab')
FIELDS = {
    'checkpoint': {'snapshot','description'},
    'restore-checkpoint': {'checkpoint_id'},
    'reset-lab': {'checkpoint_id'},
    'delete-checkpoint': {'checkpoint_id'},
    'delete-lab': set(),
    'shutdown-partial': set(),
    'delete-partial': {'scope'},
    'auto-shutdown': {'after_hours'},
    'expire-lab': {'after_hours'},
}


def state(manager, run):
    timers=[maintenance_timers.public(t) for t in manager.all('maintenance-timers')
            if t['server_id']==run['server_id'] and t['scope'].startswith(lab_membership.timer_scope(run['id']))]
    return dict(run_id=run['id'],server_id=run['server_id'],checkpoints=lab_checkpoints.for_run(manager,run),
                timers=sorted(timers,key=lambda t:t['due'],reverse=True))


def pending(manager, con, server_id):
    result = {}
    for item in maintenance_timers.records(manager,con):
        if not item['enabled'] or item['server_id']!=server_id or not item['scope'].startswith('lab/'):
            continue
        payload=item['payload']
        run=result.setdefault(payload['lab_run_id'],{})
        key='expires_at' if payload['plan']['direction']=='expire-lab' else 'shutdown_at'
        run[key]=item['due']
    return result


def settings(manager, run, data):
    action = data.get('operation')
    if not isinstance(action,str) or action not in FIELDS or set(data)-{'operation'}-FIELDS[action]:
        raise ValueError('Supply the expected lab maintenance operation and settings.')
    options = dict(direction=action,dangerous=action in REMOVE+CHECKPOINT)
    if action=='delete-partial':
        if data.get('scope') not in ('failed','all'):
            raise ValueError('Choose failed machines or all recorded machines for cleanup.')
        options['scope']=data['scope']
    if action=='checkpoint':
        options.update(vm_snapshots.settings(data),checkpoint_id=uuid.uuid4().hex)
    elif action in CHECKPOINT:
        ident = management.word(data.get('checkpoint_id'),'checkpoint ID')
        record = lab_checkpoints.read(manager,run,ident)
        options.update(checkpoint_id=ident,snapshot=record['snapshot'],description=record['description'])
    elif action in TIMERS:
        hours = data.get('after_hours')
        if type(hours) is not int or not 1<=hours<=8760:
            raise ValueError('Choose a delay of 1 to 8,760 hours.')
        options['due'] = int(time.time()+hours*3600)
    if options['dangerous']:
        options['confirmation'] = options['snapshot'] if action=='delete-checkpoint' else run['name']
    return options


def ordered_roles(run, action):
    if action in PARTIAL:
        if run['status'] not in ('failed','interrupted') or run.get('retired_at'):
            raise Conflict('Partial cleanup requires a failed or interrupted deployment with no active builds.')
        return run['machines'][::-1]
    roles=lab_power.deployment_roles(run,cleaning=action=='delete-lab')
    if action in REMOVE or action=='auto-shutdown':
        roles=roles[::-1]
    return roles


def active_roles(roles, run, options):
    active = [r for r in roles if r['mode']=='create' and r['key'] not in run.get('removed',[])]
    if options['direction'] in PARTIAL:
        eligible = ('failed','interrupted') if options.get('scope')=='failed' else ('failed','interrupted','succeeded')
        return [r for r in active if r['owned'] and r['status'] in eligible]
    return active


def inspect_one(client, resources, role, identities, plan, checkpoint):
    cfg,status=lab_power.verified_guest(client,resources,role,identities.get(role['key']))
    action=plan['direction']
    if action in ('restore-checkpoint','delete-lab') and status!='stopped':
        raise Conflict('Shut down the lab first. All created VMs must be stopped for this operation.')
    target={k:role[k] for k in ('key','node','vmid','name','job_id')}
    if action in PARTIAL:
        target.update(attempt=role.get('last_attempt'),outcome=role['status'])
    target.update(status=status,machine=lab_machine_identity(cfg),revision=config_identity(cfg),
                  identity=reviewed_target_identity(cfg))
    try:
        if action in REMOVE:
            target['deletion']=vm_actions.deletion(client,role,cfg)
        elif action=='checkpoint':
            if 'baseline' in plan:
                if status!='running' and not plan.get('stopping'):
                    raise Conflict('Start all lab machines before saving the initial reset point.')
                lab_baseline.verify(client,role,cfg,plan['baseline'][role['job_id']])
            else:
                lab_checkpoints.check_config(cfg)
            vm_snapshots.find(client,role,plan['snapshot'],creating=True)
        elif action in CHECKPOINT:
            target['snapshot_identity']=lab_checkpoints.prove(client,role,cfg,checkpoint,reset=action=='reset-lab')
    except ValueError as exc:
        raise Conflict(f"VM {role['vmid']}: {exc}") from None
    return target,cfg


def inspect_all(client, roles, identities, plan, checkpoint):
    resources=client.resources()
    return [inspect_one(client,resources,role,identities,plan,checkpoint)[0] for role in roles]


def describe(role, targets, action, removed):
    item = {k:role[k] for k in ('key','node','vmid','name')}
    target=targets.get(role['key'])
    if not target:
        return dict(item,action='existing' if role['mode']=='existing' else 'removed' if role['key'] in removed else 'keep')
    item.update(status=target['status'],action=action)
    if 'deletion' in target:
        item.update(disks=target['deletion']['disks'],snapshots=target['deletion']['snapshots'])
    return item


def review(manager, run, data):
    options = settings(manager,run,data)
    action = options['direction']
    roles = ordered_roles(run,action)
    owned = active_roles(roles,run,options)
    if not owned:
        raise Conflict('There are no remaining machines owned by this deployment.')
    identities=lab_membership.recorded_identities(manager,run,owned)
    checkpoint=lab_checkpoints.read(manager,run,options['checkpoint_id']) if action in CHECKPOINT else None
    with lab_power.power_session() as client:
        targets=inspect_all(client,owned,identities,options,checkpoint)
    plan=dict(operation='lab-maintenance',server_id=run['server_id'],lab_run_id=run['id'],name=run['name'],
              targets=targets,**options)
    ident,now=uuid.uuid4().hex,time.time()
    with manager.db() as con:
        con.execute('BEGIN IMMEDIATE')
        lab_power.check_idle(con,manager,targets)
        con.execute('INSERT INTO plans VALUES (?,?,?)',(ident,now,manager.encode(plan)))
    by_key={t['key']:t for t in targets}
    public={k:options[k] for k in ('dangerous','confirmation','snapshot','description','due','scope') if k in options}
    return dict(id=ident,expires=now+management.REVIEW_SECONDS,operation=action,server_id=run['server_id'],
                run_id=run['id'],name=run['name'],machines=[describe(r,by_key,action,run.get('removed',[])) for r in roles],**public)


def confirm(manager, run, data):
    ident=management.word(data.get('plan_id'),'reviewed lab action')
    if data.get('confirmed') is not True:
        raise ValueError('Confirm this lab maintenance plan first.')
    job=dict(id=ident,url='/api/jobs/'+ident)
    with manager.db() as con:
        con.execute('BEGIN IMMEDIATE')
        # A lost response must not create a second job or re-arm a cancelled timer.
        timer=con.execute("SELECT value FROM records WHERE kind='maintenance-timers' AND id=?",(ident,)).fetchone()
        saved=con.execute('SELECT payload FROM jobs WHERE id=?',(ident,)).fetchone()
        if timer or saved:
            item=manager.decode(timer['value']) if timer else None
            payload=item['payload'] if item else manager.decode(saved['payload'])
            if (payload['action']!='lab-maintenance' or payload.get('lab_run_id')!=run['id']
                    or payload.get('server_id')!=run['server_id']):
                raise ValueError('Choose a maintenance plan for this deployment.')
            return dict(timer=maintenance_timers.public(item)) if item else job
        plan=manager.load_plan(ident)
        if (plan.get('operation')!='lab-maintenance' or plan.get('lab_run_id')!=run['id']
                or plan.get('server_id')!=run['server_id']):
            raise ValueError('Choose a maintenance plan for this deployment.')
        if plan['dangerous'] and (data.get('risk_confirmed') is not True or data.get('confirmation')!=plan['confirmation']):
            raise ValueError('Acknowledge the risk and enter the exact name shown at review.')
        lab_power.check_idle(con,manager,plan['targets'])
        payload=dict(action='lab-maintenance',server_id=run['server_id'],lab_run_id=run['id'],plan=plan)
        action=plan['direction']
        if action in TIMERS:
            label=('Shut down ' if action=='auto-shutdown' else 'Expire and delete ')+run['name']
            return dict(timer=maintenance_timers.arm(manager,con,scope=lab_membership.timer_scope(run['id'])+action,ident=ident,
                        label=label,due=plan['due'],payload=payload))
        now=time.time()
        con.execute('INSERT INTO jobs VALUES (?,?,?,?,?,?,?)',(ident,'lab-maintenance','queued',now,now,
                    manager.encode(payload),'Queued reviewed lab maintenance.'))
    diagnostics.event('job.queued',job_id=ident,action='lab-maintenance')
    return job


def require_unchanged(expected, current):
    if current!=expected:
        raise Conflict('A machine, disk, snapshot or power state changed. Review the lab again.')


def initial_checkpoint(manager, run, requested, log):
    """Apply only the opt-in checkpoint frozen at deployment, after all checks passed."""
    roles=ordered_roles(run,'checkpoint')
    if (run.get('baseline')!=requested or not requested or any(r['mode']!='create' for r in roles)):
        raise Conflict('This lab has no approved initial checkpoint for these machines.')
    plan=dict(operation='lab-maintenance',direction='checkpoint',server_id=run['server_id'],lab_run_id=run['id'],
              name=run['name'],description='Verified lab before practice',baseline=lab_baseline.evidence(manager,roles),
              **requested)
    identities=lab_membership.recorded_identities(manager,run,roles)
    with lab_power.power_session() as client:
        plan['targets']=inspect_all(client,roles,identities,plan,None)
    execute(manager,run,plan,log)


def execute(manager, run, plan, log):
    action=plan['direction']
    if (action not in FIELDS or plan['server_id']!=run['server_id'] or plan['lab_run_id']!=run['id'] or
            plan['operation']!='lab-maintenance'):
        raise Conflict('The reviewed maintenance action does not belong to this deployment.')
    roles=active_roles(ordered_roles(run,action),run,plan)
    identities=lab_membership.recorded_identities(manager,run,roles)
    record=lab_checkpoints.read(manager,run,plan['checkpoint_id']) if action in CHECKPOINT else None
    with lab_power.power_session() as client:
        # A timer covers both running and stopped guests. Every other part of the
        # reviewed machine and storage list remains frozen until the worker starts.
        targets=inspect_all(client,roles,identities,plan,record)
        expected=plan['targets']
        if action in TIMERS:
            expected=[dict(t,status=live['status']) for t,live in zip(expected,targets,strict=True)]
        require_unchanged(expected,targets)

        def checked(role, target):
            live,cfg=inspect_one(client,client.resources(),role,identities,plan,record)
            require_unchanged(target,live)
            return cfg

        if action in TIMERS+PARTIAL or action in ('checkpoint','reset-lab'):
            if any(t['status']=='running' for t in targets):
                lab_power.invalidate_tests(manager,run)
            pairs=list(zip(roles,targets))
            if action in ('checkpoint','reset-lab'):
                pairs.reverse()
            for role,target in pairs:
                if target['status']=='running':
                    checked(role,target)
                    lab_power.change_state(client,role,'shutdown',log)
            if action in ('auto-shutdown','shutdown-partial'):
                log('The reviewed machines are stopped.')
                return
            # Never snapshot or remove the first machine until every VM is down.
            stopped=[dict(t,status='stopped') for t in targets]
            if 'baseline' in plan:
                plan=dict(plan,stopping=True)
            require_unchanged(stopped,inspect_all(client,roles,identities,plan,record))
        else:
            stopped=targets

        if action in ('restore-checkpoint','reset-lab') and (run.get('readiness') or run.get('experience')):
            # A partial restore also invalidates any earlier readiness report.
            manager.put('lab-runs',dict(manager.get('lab-runs',run['id']),restored_at=time.time()))
        members={}
        for role,target in zip(roles,stopped):
            cfg=checked(role,target)
            if action in REMOVE:
                vm_actions.delete_guest(manager,client,target,cfg,log,member=lab_membership.link(run,role))
            elif action=='checkpoint':
                volume=plan.get('baseline',{}).get(role['job_id'],{}).get('volume')
                if volume:
                    cfg=lab_baseline.finish_setup(client,target,cfg,volume,log)
                    target['identity']=reviewed_target_identity(cfg)
                members[role['key']]=lab_checkpoints.capture(manager,client,target,cfg,plan,log)
            elif action in CHECKPOINT:
                restore=action in ('restore-checkpoint','reset-lab')
                operation='restore' if restore else 'delete-snapshot'
                vm_snapshots.apply(manager,client,target,cfg,dict(operation=operation,snapshot=plan['snapshot']),log)
                if restore:
                    if lab_power.power_state(client,role)!='stopped':
                        raise Conflict('VM started unexpectedly. Check the restored machines before continuing.')
                    restored=lab_checkpoints.restored(manager,client,run,target,cfg,record)
                    if action=='reset-lab':
                        identities[role['key']]=lab_machine_identity(restored)
                        target.update(machine=identities[role['key']],revision=config_identity(restored),
                                      identity=reviewed_target_identity(restored))
        if action=='checkpoint':
            lab_checkpoints.complete(manager,run,plan,members)
            log('Checkpoint saved. Starting only machines which were running before this job.')
            for role,target,original in zip(roles,stopped,targets):
                if original['status']=='running':
                    cfg,status=lab_power.verified_guest(client,client.resources(),role,target['machine'])
                    if status!='stopped' or reviewed_target_identity(cfg)!=target['identity']:
                        raise Conflict('The VM changed during the checkpoint. Check the lab before starting it.')
                    lab_power.change_state(client,role,'start',log)
        elif action=='reset-lab':
            # All original disks must be restored before even the first VM is started.
            require_unchanged(stopped,inspect_all(client,roles,identities,plan,record))
            for role,target in zip(roles,stopped):
                checked(role,target)
                lab_power.change_state(client,role,'start',log)
            log('Reset complete. Created VMs started in dependency order. Verify guest logins and services again.')
        elif action=='delete-checkpoint':
            with manager.db() as con:
                con.execute("DELETE FROM records WHERE kind='lab-checkpoints' AND id=?",(record['id'],))
        elif action=='restore-checkpoint':
            log('Checkpoint restored. The lab remains off. Check service dependencies and verify guest logins after startup.')
        elif action in REMOVE:
            log('Reviewed machines removed. Existing machines, backups, saved credentials and lab definition retained.')
