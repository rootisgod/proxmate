"""Reviewed, guest-local service checks for a specific deployment and its original logins."""
import time
import uuid

from werkzeug.exceptions import Conflict

import guest_tasks
import lab_checks
import lab_inspection
import lab_maintenance
import lab_membership
import lab_power
import management
import operations
from vm_config import configured_platform, reviewed_target_identity


def targets(run):
    return [{k:m[k] for k in ('key','node','vmid','name','job_id','checks','platform','expected_domain') if k in m}
            for m in run['machines'] if m.get('checks') and m['mode']=='create']


def make_plan(run):
    return dict(operation='lab-readiness', direction='check-lab', server_id=run['server_id'], lab_run_id=run['id'],
                name=run['name'], targets=targets(run))


def enqueue(manager, con, plan, ident, dependencies=()):
    now = time.time()
    payload = dict(action='lab-readiness', lab_run_id=plan['lab_run_id'], server_id=plan['server_id'], plan=plan)
    con.execute('INSERT INTO jobs VALUES (?,?,?,?,?,?,?)', (ident, 'lab-readiness', 'queued', now, now,
                manager.encode(payload), 'Queued the reviewed lab checks.'))
    con.execute('INSERT INTO lab_jobs VALUES (?,?)', (ident, plan['lab_run_id']))
    con.executemany('INSERT INTO job_dependencies VALUES (?,?)', [(ident, job) for job in dependencies])


def after_builds(manager, con, run):
    plan = make_plan(run)
    if plan['targets']:
        if run.get('baseline'):
            plan.update(baseline=run['baseline'],direction='check-and-save-lab')
        enqueue(manager,con,plan,uuid.uuid4().hex,[m['job_id'] for m in run['machines']])


def latest(manager, con, run, jobs):
    job = max((j for j in jobs if j['action']=='lab-readiness'), key=lambda j:j['created'], default=None)
    if not job:
        return {}
    info = dict(id=job['id'], status=job['status'], updated=job['updated'], results=[])
    row = con.execute("SELECT value FROM records WHERE kind='lab-reports' AND id=?", (job['id'],)).fetchone()
    if row:
        record = manager.decode(row['value'])
        if record['server_id']==run['server_id'] and record['run_id']==run['id']:
            info.update(results=record['results'],checked_at=record['checked_at'])
    info['stale'] = bool(run.get('removed') or job['created'] < run.get('restored_at',0))
    if run.get('baseline'):
        info['checkpoint_saved'] = bool(con.execute(
            "SELECT 1 FROM records WHERE kind='lab-checkpoints' AND id=?",
            (run['baseline']['checkpoint_id'],)).fetchone())
    return dict(readiness=info)


def resolve(manager, client, target, identity, *, initial):
    role = dict(target,mode='create')
    _, live = lab_inspection.check_identity(client,client.resources(),role,identity)
    if (not live or live.guest.get('status')!='running' or any(g.get('lock') or g.get('template')
            for g in (live.config,live.guest)) or live.config.get('name')!=role['name']
            or configured_platform(live.config) not in (None,role['platform'])):
        raise Conflict('Check machine identity, name, power and locks on '+role['key']+'.')
    binding = manager.find('connections',management.target_id(target)) or {}
    credential = manager.find('credentials',binding.get('credential_id')) or {}
    if (binding.get('platform')!=role['platform'] or credential.get('platform')!=role['platform']
            or not management.verified_login_time(binding,identity,credential.get('updated'))):
        raise Conflict('Verify the guest login on '+role['key']+' before checking the lab.')
    if initial:
        build = manager.get('builds',role['job_id'])
        if (not build.get('bootstrap_verified') or build['machine_identity']!=identity
                or binding['updated']!=build.get('connection_revision')):
            raise Conflict('The login changed after provisioning. Review a new check.')
    pin = dict(identity=reviewed_target_identity(live.config),machine=identity,connection_revision=binding['updated'],
               credential_revision=credential['updated'],credential_id=credential['id'])
    return pin,binding,credential


def verify_scope(run, plan):
    if (run.get('removed') or run['status']!='succeeded' or plan['operation']!='lab-readiness'
            or run['server_id']!=operations.connection_provider.current()['id'] or run['server_id']!=plan['server_id']
            or plan['lab_run_id']!=run['id'] or not plan['targets'] or plan['targets']!=targets(run)):
        raise Conflict('Review the original, complete deployment on the selected server.')


def review(manager, run):
    plan = make_plan(run)
    verify_scope(run,plan)
    roles = [m for m in run['machines'] if m.get('checks')]
    identities = lab_membership.recorded_identities(manager,run,roles)
    plan['pins'] = {}
    machines = []
    with operations.proxmox_session() as client:
        for target in plan['targets']:
            key = target['key']
            pin,_,credential = resolve(manager,client,target,identities.get(key),initial=False)
            plan['pins'][key] = pin
            machines.append(dict(target,credential_name=credential['name']))
    ident = uuid.uuid4().hex
    with manager.db() as con:
        con.execute('BEGIN IMMEDIATE')
        lab_power.check_idle(con,manager,plan['targets'])
        con.execute('INSERT INTO plans VALUES (?,?,?)',(ident,time.time(),manager.encode(plan)))
    return dict(id=ident,server_id=run['server_id'],run_id=run['id'],machines=machines)


def confirm(manager, run, data):
    ident=management.word(data.get('plan_id'),'readiness review')
    if data.get('confirmed') is not True:
        raise ValueError('Confirm these checks and guest logins first.')
    result=dict(id=ident,url='/api/jobs/'+ident)
    with manager.db() as con:
        con.execute('BEGIN IMMEDIATE')
        row=con.execute('SELECT payload FROM jobs WHERE id=?',(ident,)).fetchone()
        if row:
            job=manager.decode(row['payload'])
            if (job.get('action')=='lab-readiness' and job.get('lab_run_id')==run['id']
                    and job.get('server_id')==run['server_id'] and 'pins' in job['plan']):
                return result
            raise ValueError('Choose a reviewed check for this deployment.')
        plan=manager.load_plan(ident)
        if plan.get('operation')!='lab-readiness' or 'pins' not in plan or 'baseline' in plan:
            raise ValueError('Review these lab checks first.')
        verify_scope(run,plan)
        lab_power.check_idle(con,manager,plan['targets'])
        for target in plan['targets']:
            pin=plan['pins'][target['key']]
            if not manager.login_unchanged(con,management.target_id(target),pin['connection_revision'],
                                           pin['credential_id'],pin['credential_revision']):
                raise Conflict('A login changed. Check the machines and review again.')
        enqueue(manager,con,plan,ident)
    return result


def execute(manager, run, plan, job_id, log):
    verify_scope(run,plan)
    initial = 'pins' not in plan
    roles = [m for m in run['machines'] if m.get('checks')]
    identities = lab_membership.recorded_identities(manager,run,roles)
    report = dict(id=job_id, server_id=run['server_id'], run_id=run['id'], results=[])
    verified = {}
    with operations.proxmox_session() as client:
        for target in plan['targets']:
            key = target['key']
            def current():
                return resolve(manager,client,target,identities.get(key),initial=initial)
            try:
                pin,binding,credential = current()
                if not initial and plan['pins'][key]!=pin:
                    raise Conflict('Login changed.')
                log(key+' · Checking the verified guest login.')
                connection=management.verify_guest_access(client,dict(target,identity=pin['identity']),binding,
                                                          credential,lambda _:None,lab_existing=True)
                if current()[0]!=pin:
                    raise Conflict('Guest changed.')
                verified[key]=pin
            except Exception:
                # No remote or module errors in the public report, including credential data.
                log(key+' · Check guest identity, power, guest agent and saved login.')
            for check in target['checks']:
                label=lab_checks.label(check)
                status='skipped'
                if check=='login':
                    status='passed' if key in verified else 'failed'
                elif key in verified:
                    try:
                        if current()[0]!=pin:
                            raise Conflict('Guest changed.')
                        steps=lab_checks.steps(check,target['platform'],expected_domain=target.get('expected_domain'))
                        guest_tasks.run_guest(connection,credential,steps,lambda _:None)
                        if current()[0]!=pin:
                            raise Conflict('Guest changed.')
                        status='passed'
                    except Exception:
                        status='failed'
                log(key+' · '+label+' · '+status)
                result = dict(key=key,check=check,label=label,status=status)
                if status == 'failed':
                    result['hint'] = lab_checks.hint(check)
                report['results'].append(result)
                manager.put('lab-reports',dict(report,checked_at=time.time()))
        if any(r['status']!='passed' for r in report['results']):
            raise RuntimeError('Lab readiness checks failed. Check the listed services and logins. No checkpoint was started.')
        if plan.get('baseline'):
            for target in plan['targets']:
                key=target['key']
                if resolve(manager,client,target,identities.get(key),initial=True)[0]!=verified[key]:
                    raise Conflict('A machine or its login changed before the initial checkpoint.')
    if plan.get('baseline'):
        log('All lab checks passed. Preparing the approved reset point.')
        lab_maintenance.initial_checkpoint(manager,run,plan['baseline'],log)
    else:
        log('All lab checks passed.')
