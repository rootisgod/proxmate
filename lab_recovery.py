"""Follow task continuations and explicitly review jobs that have never run."""
import time
import uuid

from werkzeug.exceptions import Conflict

import job_queue
import lab_inspection
import lab_membership
import lab_power
import lab_readiness
import management
import operations
from guest_tasks import public_params
from simple_flow import require_unbound_target, reserved_targets
from vm_config import json_digest, reviewed_target_identity, target


def attempt(manager, con, run, role, job):
    """A successful retry completes the role. Its creation record and failed log stay intact."""
    resolved = {}
    key = management.target_id(role)
    seen = set()
    while job['status'] in ('failed','interrupted') and job['id'] not in seen:
        seen.add(job['id'])
        remaining = manager.progress.report(con,job['id'],run['server_id'])
        if len(remaining)!=1 or remaining[0]['target']!=key:
            break
        progress = remaining[0]
        if not progress['successor']:
            if role['key'] not in run.get('removed',[]):
                resolved['retry'] = dict(job_id=job['id'],**progress)
            break
        successor = con.execute("SELECT id,status,payload FROM jobs WHERE id=? AND action='manage'",
                                (progress['successor'],)).fetchone()
        if not successor:
            break
        payload = manager.decode(successor['payload'])
        plan = payload['plan']
        source = plan.get('recovery',{})
        if (payload.get('server_id')!=run['server_id'] or payload.get('lab_run_id',run['id'])!=run['id']
                or source.get('job_id')!=job['id'] or source.get('target')!=key
                or plan['operation']!='tasks' or len(plan['targets'])!=1
                or target(plan['targets'][0])!=target(role) or plan['targets'][0]['identity']!=source['identity']):
            break
        job = successor
        resolved.update(last_attempt=job['id'],status=job['status'])
    return resolved


def can_continue(run):
    if run.get('removed') or run.get('retired_at'):
        return False
    states = {r['status'] for r in run['machines']}
    checks = run.get('readiness')
    if checks and checks['status']!='blocked':
        return False
    return states == {'succeeded','blocked'} or (states == {'succeeded'} and bool(checks))


def scope(run):
    if not can_continue(run):
        raise Conflict('Resolve failed steps before continuing. A removed machine requires a new deployment.')
    return [(r['key'],r['job_id'],r['status'],r.get('last_attempt')) for r in run['machines']]


def frozen(manager, con, run, role):
    row = con.execute("""SELECT j.payload FROM jobs j JOIN lab_jobs l ON j.id=l.job_id
                         WHERE j.id=? AND l.run_id=? AND j.status='blocked'""",
                      (role['job_id'],run['id'])).fetchone()
    if not row:
        raise Conflict('Only blocked jobs that never started can continue.')
    payload = manager.decode(row['payload'])
    plan = payload['plan']
    create = role['mode']=='create'
    if (payload.get('lab_run_id')!=run['id'] or payload.get('server_id')!=run['server_id']
            or (create and (payload['action']!='simple' or role.get('owned')))
            or (not create and (payload['action']!='manage' or not plan.get('lab_existing')
                                or len(plan.get('targets',[]))!=1))):
        raise Conflict('The original job no longer matches its deployment.')
    cfg = plan['config'] if create else plan['targets'][0]
    if target(cfg)!=target(role) or cfg['name']!=role['name']:
        raise Conflict('The machine no longer matches the blocked job.')
    return payload


def check_login(manager, con, role, payload):
    plan = payload['plan']
    if role['mode']=='existing':
        t = plan['targets'][0]
        login = t['connection']
        if not manager.login_unchanged(con,management.target_id(role),login['updated'],
                                       login['credential_id'],t['credential_revision']):
            raise Conflict('An existing guest login changed. Review a fresh deployment.')
        return t['credential_revision']
    cfg = plan['config']
    require_unbound_target(con,cfg)
    credential = con.execute("SELECT value FROM records WHERE kind='credentials' AND id=?",
                             (cfg['bootstrap']['credential_id'],)).fetchone()
    if not credential:
        raise Conflict('The original build login is missing. Review a fresh deployment.')
    revision = manager.decode(credential['value'])['updated']
    if plan.get('build_credential_revision',plan.get('lab_credential_revision',revision))!=revision:
        raise Conflict('The build login changed. Review a fresh deployment.')
    return revision


def validate_live(manager, run, role, *, pins=None, setup=False):
    """Verify predecessors and destination at review and again immediately before work."""
    previous = [m for m in run['machines'] if m['key'] in role['after']]
    if len(previous)!=len(role['after']):
        raise Conflict('The prerequisite list changed.')
    existing = role['mode']=='existing' or setup
    members = previous + ([role] if existing else [])
    identities = lab_membership.recorded_identities(manager,run,members)
    result = {}
    with lab_power.power_session() as client:
        resources = client.resources()
        if not existing and any(g.get('vmid')==role['vmid'] or (g.get('name') or '').lower()==role['name'].lower()
                                for g in resources):
            raise Conflict('The original name or ID of '+role['key']+' is taken. Use a fresh deployment.')
        for member in members:
            if member['status']=='blocked' and member is not role and pins is None:
                continue  # It must finish its own newly approved job first.
            key = member['key']
            _,live = lab_inspection.check_identity(client,resources,member,identities.get(key))
            if (not live or live.config.get('name')!=member['name'] or live.guest.get('status')!='running'
                    or any(v.get('lock') or v.get('template') for v in (live.config,live.guest))
                    or member is not role and member['status']!='succeeded'):
                raise Conflict('Check the identity, locks and power of '+key+' before continuing.')
            result[key] = reviewed_target_identity(live.config)
        if pins is not None and any(result.get(k)!=v for k,v in pins.items()):
            raise Conflict('A machine changed after the continuation review.')
    return result


def remaining_work(role,plan):
    """Describe frozen work with the same public-parameter filter used on the original review."""
    item={k:role[k] for k in ('key','after','name','node','vmid','mode','job_id','address','dns_from','rdp') if k in role}
    item['tasks']=[dict(name=t['item']['name'],params=public_params(t)) for t in plan['tasks']]
    if role['mode']=='existing':
        item['credential_name']=plan['targets'][0].get('credential_name','')
        item['snapshot_before']=plan.get('snapshot_before',False)
    else:
        cfg=plan['config']
        item.update({k:cfg[k] for k in ('bridge','storage','cores','memory','disk')})
        item.update(source=plan['source'],edition=plan.get('edition'),purpose=plan['purpose'],
                    disks=len(cfg.get('data_disks',[])))
    return item


def review(manager, run):
    signature = json_digest(scope(run))
    blocked = [r for r in run['machines'] if r['status']=='blocked']
    members = []
    pins = {r['key']:validate_live(manager,run,r) for r in blocked}
    proofs = {}
    ident = uuid.uuid4().hex
    with manager.db() as con:
        con.execute('BEGIN IMMEDIATE')
        lab_power.check_idle(con,manager,run['machines'])
        for role in blocked:
            payload = frozen(manager,con,run,role)
            revision = check_login(manager,con,role,payload)
            proofs[role['key']] = dict(digest=json_digest(payload),revision=revision)
            members.append(remaining_work(role,payload['plan']))
        plan = dict(operation='continue-lab',lab_run_id=run['id'],server_id=run['server_id'],
                    signature=signature,pins=pins,proofs=proofs,existing=any(m['mode']=='existing' for m in members),
                    baseline=bool(run.get('baseline')),checks=any(m.get('checks') for m in run['machines']))
        now = time.time()
        con.execute('INSERT INTO plans VALUES (?,?,?)',(ident,now,manager.encode(plan)))
    return dict(id=ident,run_id=run['id'],name=run['name'],server_id=run['server_id'],machines=members,
                expires=now+management.REVIEW_SECONDS,existing=plan['existing'],baseline=plan['baseline'],checks=plan['checks'])


def setup_role(run, key):
    if run['status'] in ('failed','interrupted') and not run.get('removed') and isinstance(key,str):
        for role in run['machines']:
            if role['key']==key and role.get('retry_setup'):
                return role
    raise Conflict('Choose an original VM that still needs its first verified sign-in.')


def setup_payload(manager, con, run, role):
    lab_power.check_idle(con,manager,[role])
    row = con.execute("""SELECT j.payload FROM jobs j JOIN lab_jobs l ON l.job_id=j.id
            WHERE j.id=? AND l.run_id=? AND j.action='simple' AND j.status IN ('failed','interrupted')""",
            (role['job_id'],run['id'])).fetchone()
    if not row:
        raise Conflict('The original build is unavailable.')
    payload = manager.decode(row['payload'])
    cfg = payload['plan']['config']
    if (target(cfg)!=target(role) or cfg['name']!=role['name'] or not cfg.get('bootstrap',{}).get('verify')
            or payload.get('server_id')!=run['server_id'] or payload.get('lab_run_id')!=run['id']):
        raise Conflict('The original setup does not match this machine.')
    return payload,check_login(manager,con,role,payload)


def review_setup(manager, run, key):
    role = setup_role(run,key)
    pins = validate_live(manager,run,role,setup=True)
    identity = lab_membership.recorded_identities(manager,run,[role]).get(key)
    ident,now = uuid.uuid4().hex,time.time()
    with manager.db() as con:
        con.execute('BEGIN IMMEDIATE')
        original,revision = setup_payload(manager,con,run,role)
        plan = dict(operation='retry-lab-setup',lab_run_id=run['id'],server_id=run['server_id'],key=key,
                    last=role.get('last_attempt'),build_id=role['job_id'],pins=pins,identity=identity,
                    revision=revision,digest=json_digest(original))
        con.execute('INSERT INTO plans VALUES (?,?,?)',(ident,now,manager.encode(plan)))
    item=dict(remaining_work(role,original['plan']),setup=True)
    return dict(id=ident,run_id=run['id'],name=run['name'],server_id=run['server_id'],machines=[item],
                expires=now+management.REVIEW_SECONDS,existing=False,baseline=False,checks=False)


def queue_setup(manager, con, stored, run, plan, ident):
    role = setup_role(run,plan['key'])
    original,revision = setup_payload(manager,con,run,role)
    if (role.get('last_attempt')!=plan['last'] or role['job_id']!=plan['build_id']
            or json_digest(original)!=plan['digest'] or revision!=plan['revision']):
        raise Conflict('The guest setup changed. Review it again.')
    payload = dict(original,action='lab-setup',build_id=plan['build_id'],pins=plan['pins'])
    now = time.time()
    con.execute('INSERT INTO jobs VALUES (?,?,?,?,?,?,?)',(ident,'lab-setup','waiting',now,now,
                manager.encode(payload),'Retrying the first guest login on the original VM.'))
    con.execute('INSERT INTO lab_jobs VALUES (?,?)',(ident,run['id']))
    job_queue.park(con,ident,dict(server_id=run['server_id'],**target(role),identity=plan['identity'],
        credential_revision=revision,connection_revision=None,
        deadline=now+payload['plan']['config']['bootstrap']['timeout']))
    record = next(r for r in stored['machines'] if r['key']==role['key'])
    if record.get('setup_job'):
        record.setdefault('previous_jobs',[]).append(record['setup_job'])
    record['setup_job']=ident


def check_setup(manager, run, payload, job_id):
    role = next((r for r in run['machines'] if r.get('setup_job')==job_id),None)
    if (not role or run.get('removed') or role['job_id']!=payload['build_id']
            or manager.get('builds',role['job_id']).get('bootstrap_verified')):
        raise Conflict('The original setup has changed.')
    validate_live(manager,run,role,pins=payload['pins'],setup=True)


def confirm(labs, ident, data):
    manager = labs.manager
    review_id = management.word(data.get('plan_id'),'continuation review')
    if data.get('confirmed') is not True or data.get('risk_confirmed') is not True:
        raise ValueError('Review the remaining work and explicitly approve the listed tasks.')
    with manager.db() as con:
        con.execute('BEGIN IMMEDIATE')
        row = con.execute("SELECT value FROM records WHERE kind='lab-runs' AND id=?",(ident,)).fetchone()
        if not row:
            raise ValueError('Choose an existing deployment.')
        stored = manager.decode(row['value'])
        if stored['server_id']!=operations.connection_provider.current()['id']:
            raise Conflict('Reopen the original server to continue this deployment.')
        run = labs.status(con,stored)
        if review_id in stored.get('continuations',[]):
            return run
        plan = manager.load_plan(review_id)
        if plan.get('lab_run_id')!=ident or plan.get('server_id')!=run['server_id']:
            raise ValueError('Choose a continuation review from this deployment.')
        if plan.get('operation')=='retry-lab-setup':
            queue_setup(manager,con,stored,run,plan,review_id)
            stored.setdefault('continuations',[]).append(review_id)
            con.execute("UPDATE records SET value=? WHERE kind='lab-runs' AND id=?",(manager.encode(stored),ident))
            return labs.status(con,stored)
        if plan.get('operation')!='continue-lab' or plan['signature']!=json_digest(scope(run)):
            raise Conflict('The deployment changed. Review its remaining work again.')
        if plan['existing'] and data.get('existing_confirmed') is not True:
            raise ValueError('Confirm the listed existing machines separately.')
        if plan['baseline'] and data.get('baseline_confirmed') is not True:
            raise ValueError('Approve the clean reset point and restart again.')
        lab_power.check_idle(con,manager,run['machines'])
        ids,names = reserved_targets(con,manager.decode)
        jobs = {}
        for record,role in zip(stored['machines'],run['machines']):
            key = role['key']
            if role['status']!='blocked':
                jobs[key] = role.get('last_attempt',role['job_id'])
                continue
            payload = frozen(manager,con,run,role)
            proof = plan['proofs'][key]
            if (json_digest(payload)!=proof['digest'] or check_login(manager,con,role,payload)!=proof['revision']
                    or role['vmid'] in ids or role['name'].lower() in names):
                raise Conflict('A job, reservation or login changed. Review the remaining work again.')
            job_id = jobs[key] = uuid.uuid4().hex
            payload['continued'] = dict(key=key,pins=plan['pins'][key])
            if role['mode']=='create':
                payload['plan']['lab_credential_revision'] = proof['revision']
            else:
                manager.progress.initialize(con,job_id,payload['plan'],run['server_id'])
            now = time.time()
            con.execute('INSERT INTO jobs VALUES (?,?,?,?,?,?,?)',(job_id,payload['action'],'queued',now,now,
                        manager.encode(payload),'Queued the reviewed work that had not started.'))
            con.execute('INSERT INTO lab_jobs VALUES (?,?)',(job_id,ident))
            con.executemany('INSERT INTO job_dependencies VALUES (?,?)',[(job_id,jobs[k]) for k in role['after']])
            record.setdefault('previous_jobs',[]).append(role['job_id'])
            record.update(job_id=job_id,url='/api/jobs/'+job_id)
        stored.setdefault('continuations',[]).append(review_id)
        con.execute("UPDATE records SET value=? WHERE kind='lab-runs' AND id=?",(manager.encode(stored),ident))
        lab_readiness.after_builds(manager,con,stored,dependencies=list(jobs.values()))
        return labs.status(con,stored)


def before_start(manager, run, payload, job_id):
    binding = payload['continued']
    role = next((m for m in run['machines'] if m['key']==binding['key'] and m['job_id']==job_id),None)
    if not role or run.get('removed') or role['status']!='running':
        raise Conflict('This job no longer belongs to an intact deployment.')
    validate_live(manager,run,role,pins=binding['pins'])
