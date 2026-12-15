"""Review a portable pack against one server and commit its guided builds atomically."""
import time
import uuid
from urllib.parse import urlencode

from flask import jsonify, redirect, request
from requests import RequestException
from werkzeug.exceptions import NotFound

import diagnostics
import guest_review
import lab_checks
import lab_domain
import lab_inspection
import lab_maintenance
import lab_network
import lab_office
import lab_pack
import lab_power
import lab_readiness
import lab_recovery
import lab_sdn
import lab_values
import lab_workspace
import management
import operations


def fields(value, allowed, label):
    if not isinstance(value, dict) or set(value) - set(allowed):
        raise ValueError('Supply only the expected fields for ' + label + '.')
    return value


def machine_draft(key, machine, binding, login):
    os_name = machine['os']
    source_kind = machine['source']['kind']
    allowed = {'name', 'node', 'storage', 'bridge', 'iso_storage'}
    if source_kind == 'template':
        allowed.add('template_id')
        if os_name == 'windows':
            allowed.add('generalized')
    if source_kind == 'iso':
        allowed.add('source')
        if os_name == 'windows':
            allowed.update(('edition', 'edition_identity', 'agent_iso'))
    if os_name == 'windows':
        allowed.add('management_cidr')
        if machine.get('settings',{}).get('purpose')!='template':
            allowed.add('rdp')
    fields(binding, allowed, key + ' mapping')
    fields(login, {'inputs', 'password', 'build_credential_id'} if os_name == 'windows' else
           {'inputs', 'linux_password', 'ssh_public_key', 'github_username', 'build_credential_id'}, key + ' login')
    for field, value in binding.items():
        if field == 'rdp':
            if type(value) is not bool:
                raise ValueError('Choose whether to enable Remote Desktop.')
        elif field == 'generalized':
            if not isinstance(value, bool):
                raise ValueError('Confirm whether the Windows template was generalized.')
        elif field in ('edition', 'template_id'):
            if type(value) not in (str, int):
                raise ValueError('Choose a mapped edition or template.')
        elif not isinstance(value, str):
            raise ValueError('Supply text for ' + field + '.')
    if any(not isinstance(v, str) for k, v in login.items() if k != 'inputs'):
        raise ValueError('Enter guest login fields as text.')
    if source_kind == 'iso' and not binding.get('source'):
        raise ValueError('Map the installer ISO for ' + key + ' to media on this server.')
    if source_kind == 'template' and not binding.get('template_id'):
        raise ValueError('Map the source template for ' + key + ' on this server.')
    settings = dict(machine.get('settings', {}))
    requires_password = settings.pop('password_login', False)
    requires_key = settings.pop('key_login', False)
    has_login = login.get('password') or login.get('linux_password') or (os_name == 'windows' and login.get('build_credential_id'))
    if requires_password and not has_login:
        raise ValueError('Enter a fresh guest password for ' + key + '.')
    if requires_key and not any(login.get(k, '').strip() for k in ('ssh_public_key', 'github_username')):
        raise ValueError('Supply a workstation public key or GitHub username for ' + key + '.')
    return {**settings, 'os': os_name, 'name': key, 'source_kind': source_kind, **binding,
            'agent_manual': bool(binding.get('agent_iso')), 'scope_edited': bool(binding.get('management_cidr')),
            **{k: v for k, v in login.items() if k != 'inputs'}}


class LabRuns:
    def __init__(self, manager, simple):
        self.manager = manager
        self.simple = simple

    def existing_operation(self, key, binding, login, selections):
        fields(binding, ('node','vmid'), key+' target')
        target=management.target(binding)
        fields(login, ('inputs','credential_id','credential'), key+' login')
        if not selections:
            raise ValueError('Select at least one guest task for an existing machine.')
        if 'credential' in login and 'credential_id' in login:
            raise ValueError('Choose one saved or new login for the target.')
        if 'credential_id' in login:
            management.word(login['credential_id'],'saved guest login')
        if 'credential' in login:
            fields(login['credential'], ('platform','username','password','private_key','become_password','ca_pem'),
                   'guest credential')
        return guest_review.prepare(self.manager, [target], selections, login, lab_existing=True)

    def review(self, data):
        fields(data, ('pack_id', 'bindings', 'secrets', 'values', 'baseline','network'), 'lab review')
        pack_id = management.word(data.get('pack_id'), 'imported lab ID')
        pack = self.manager.get('lab-packs', pack_id)
        server_id = operations.connection_provider.current()['id']
        if pack['server_id'] != server_id:
            raise ValueError('Import the pack for the selected server.')
        manifest, values = lab_values.apply(pack['manifest'], data.get('values', {}))
        machines = manifest['machines']
        office = lab_office.layout(machines)
        bindings = fields(data.get('bindings', {}), machines, 'machine mappings')
        secrets = fields(data.get('secrets', {}), machines, 'machine logins')
        inventory = None
        ident = uuid.uuid4().hex
        capture = data.get('baseline',False)
        if type(capture) is not bool or capture and not all(lab_checks.working(m) for m in machines.values()):
            raise ValueError('A clean reset point requires a lab of new working VMs only.')
        baseline = dict(checkpoint_id=uuid.uuid4().hex,snapshot='clean-'+ident[:12]) if capture else None
        reviews, summaries, configs = [], [], []
        existing_ids = set()
        for key in lab_pack.ordered_vms(manifest, stored_order=pack.get('order')):
            machine = machines[key]
            login = secrets.get(key, {})
            try:
                if not isinstance(login, dict): raise ValueError('Supply guest login fields as an object.')
                selections = lab_pack.resolve_tasks(machine, manifest, pack['scripts'], login.get('inputs', {}))
                lab_values.bind(selections, ident, key)
                binding = bindings.get(key,{})
                after = machine.get('after', [])
                if machine['source']['kind']=='existing':
                    mode='existing'
                    work=self.existing_operation(key,binding,login,selections)
                    summary=self.manager.summary(work['operation'])
                    target,=work['operation']['targets']
                    if target['vmid'] in existing_ids: raise ValueError('Map each existing machine to a different VM ID.')
                    existing_ids.add(target['vmid'])
                    reviews.append(dict(key=key, after=after, mode=mode, **work))
                else:
                    mode='create'
                    details = {}
                    if key in (office.get(lab_office.SHARES), office.get(lab_office.SITE)):
                        if not isinstance(binding, dict) or binding.get('dns_from', office[lab_office.DIRECTORY]) != office[lab_office.DIRECTORY]:
                            raise ValueError('Use the practice company controller for DNS.')
                        binding = dict(binding, dns_from=office[lab_office.DIRECTORY])
                    if isinstance(binding, dict) and 'dns_from' in binding:
                        binding = dict(binding)
                        source = binding.pop('dns_from')
                        lab_domain.bind_dns(machines, key, source, selections, ident)
                        details = {'dns_from': source}
                    draft = machine_draft(key, machine, binding, login)
                    if inventory is None: inventory=operations.inventory(include_backups=False)
                    plan, summary = self.simple.review_build(draft,selections=selections,inventory=inventory,other_configs=configs)
                    edition = machine['source'].get('edition')
                    if edition and edition != summary['edition']:
                        raise ValueError('The selected Windows edition must match the pack edition: ' + edition)
                    cfg, = plan['configs']
                    configs.append(cfg)
                    details.update(lab_checks.reviewed(machine,selections,capture))
                    if office.get(lab_office.SITE)==key:
                        details['practice_role']='site'
                    if machine['os']=='windows':
                        details['rdp']=summary['rdp']
                    if capture:
                        plan['capture_baseline']=True
                    reviews.append(dict(key=key, after=after, mode=mode, build=plan, **details))
                    summary.update(details)
                    summary['source'] = dict(kind=machine['source']['kind'],
                                             value=cfg.get('template', {}).get('source', plan['source']))
                    summary['iso_storage'] = cfg.get('iso_storage') or cfg['bootstrap'].get('seed_storage')
                summaries.append(dict(key=key, after=after, mode=mode, plan=summary))
            except ValueError as exc:
                raise ValueError(key + ': ' + str(exc)) from None
        lab_office.bind(office, reviews)
        network=lab_network.configure(self.manager,data.get('network',{}),reviews,summaries,inventory,ident,server_id)
        if any(cfg['vmid'] in existing_ids for cfg in configs):
            raise ValueError('An existing target occupied a proposed new VM ID. Review the lab again.')
        dangerous = any(row['plan']['dangerous'] for row in summaries)
        plan = dict(operation='lab-build', name=manifest['name'], server_id=server_id, pack_id=pack_id,
                    machines=reviews, dangerous=dangerous, existing=bool(existing_ids))
        if baseline:
            plan['baseline']=baseline
        if network:
            plan['network']=network
        with self.manager.db() as con:
            con.execute('INSERT INTO plans VALUES (?,?,?)', (ident, time.time(), self.manager.encode(plan)))
        return dict(id=ident, name=manifest['name'], machines=summaries, dangerous=dangerous, existing=bool(existing_ids),
                    **({'network':network} if network else {}),
                    **({'baseline':baseline} if baseline else {}),
                    **({'values':values} if values else {}))

    def confirm(self, data):
        fields(data, ('plan_id', 'confirmed', 'risk_confirmed','existing_confirmed','baseline_confirmed','network_confirmed'), 'lab confirmation')
        ident = management.word(data.get('plan_id'), 'reviewed lab ID')
        if data.get('confirmed') is not True:
            raise ValueError('Confirm the reviewed machines, source mappings, software and licensing.')
        server_id = operations.connection_provider.current()['id']
        with self.manager.db() as con:
            con.execute('BEGIN IMMEDIATE')
            saved = con.execute("SELECT value FROM records WHERE kind='lab-runs' AND id=?", (ident,)).fetchone()
            plan = self.manager.decode(saved['value']) if saved else self.manager.load_plan(ident)
            if plan.get('server_id') != server_id or (not saved and plan.get('operation') != 'lab-build'):
                raise ValueError('Review the lab on the selected server before deploying it.')
            if plan['dangerous'] and data.get('risk_confirmed') is not True:
                raise ValueError('Confirm the reviewed sensitive settings or trusted scripts.')
            if plan.get('existing') and data.get('existing_confirmed') is not True:
                raise ValueError('Confirm that the listed tasks will change the selected existing machines.')
            if plan.get('baseline') and data.get('baseline_confirmed') is not True:
                raise ValueError('Approve the initial checkpoint, Windows answer ISO removal and lab restart.')
            if plan.get('network',{}).get('addresses') and data.get('network_confirmed') is not True:
                raise ValueError('Confirm the address plan, routing and any private network changes.')
            if saved:
                return self.status(con, plan)
            jobs = {}
            machines = []
            for row in plan['machines']:
                key = row['key']
                mode = row.get('mode','create')
                if mode=='existing':
                    job=guest_review.queue_lab_role(con,self.manager,row,server_id,ident)
                    cfg, = row['operation']['targets']
                else:
                    build=row['build']
                    job, = self.simple.queue_build(con, build, ident + ':' + key, server_id, lab_run_id=ident)
                    cfg, = build['configs']
                jobs[key] = job['id']
                con.execute('INSERT INTO lab_jobs VALUES (?,?)', (job['id'], ident))
                con.executemany('INSERT INTO job_dependencies VALUES (?,?)',
                                [(job['id'], jobs[p]) for p in row['after']])
                machines.append(dict(key=key, mode=mode, after=row['after'], name=cfg['name'], node=cfg['node'],
                                     **{k:row[k] for k in ('dns_from','checks','services','platform','expected_domain','rdp','address','practice_role') if k in row},
                                     vmid=cfg['vmid'], job_id=job['id'], url=job['url']))
            run = dict(id=ident, server_id=server_id, pack_id=plan['pack_id'], name=plan['name'],
                       dangerous=plan['dangerous'], existing=plan.get('existing', False), created=time.time(), machines=machines)
            if plan.get('baseline'):
                run['baseline']=plan['baseline']
            if plan.get('network'):
                run['network']=plan['network']
                lab_network.queue(self.manager,con,run)
            lab_readiness.after_builds(self.manager,con,run)
            con.execute("INSERT INTO records VALUES ('lab-runs',?,?)", (ident, self.manager.encode(run)))
            result = self.status(con, run)
        for row in machines:
            diagnostics.event('job.queued', job_id=row['job_id'], plan_id=ident,
                              action='manage' if row['mode']=='existing' else 'simple')
        return result

    def status(self, con, run):
        machines = []
        states = {}
        jobs = {r['id']:r for r in con.execute("""SELECT j.id,j.status,j.action,j.created,j.updated,
                    EXISTS(SELECT 1 FROM records WHERE kind='builds' AND id=j.id) AS owned
                FROM lab_jobs l JOIN jobs j ON l.job_id=j.id WHERE l.run_id=?""", (run['id'],))}
        for row in run['machines']:
            job = jobs[row['job_id']]
            current = jobs.get(row.get('setup_job'),job)
            attempt = lab_recovery.attempt(self.manager,con,run,row,current)
            if current is not job:
                attempt.setdefault('last_attempt',current['id'])
            status = attempt.pop('status',current['status'])
            if (status in ('failed','interrupted') and row.get('mode','create')=='create' and job['owned']
                    and not attempt.get('retry') and row['key'] not in run.get('removed',[])):
                build = con.execute("SELECT value FROM records WHERE kind='builds' AND id=?",(job['id'],)).fetchone()
                if not self.manager.decode(build['value']).get('bootstrap_verified'):
                    attempt['retry_setup'] = True
            if status == 'queued' and any(states[p] != 'succeeded' for p in row['after']):
                status = 'pending'
            states[row['key']] = status
            mode=row.get('mode','create')
            machines.append(dict(row, mode=mode, status=status, owned=mode=='create' and bool(job['owned']),**attempt))
        observed = set(states.values())
        if run.get('network_job'):
            network_status=jobs[run['network_job']]['status']
            observed.add(network_status)
            run=dict(run,network_status=network_status)
            if run.get('network_cleanup'):
                run['network_cleanup_status']=jobs[run['network_cleanup']]['status']
        status = 'succeeded' if observed == {'succeeded'} else 'failed'
        for candidate in ('running', 'waiting', 'queued', 'pending', 'failed', 'interrupted'):
            if candidate in observed:
                status = 'queued' if candidate == 'pending' else candidate
                break
        result = dict(run, machines=machines, status=status, workspace=True,
                      **lab_readiness.latest(self.manager,con,run,jobs.values()))
        result.pop('continuations',None)
        if lab_recovery.can_continue(result):
            result['can_continue'] = True
        return result

    def history(self, ident=None):
        server_id = operations.connection_provider.current()['id']
        with self.manager.db() as con:
            con.execute('BEGIN')
            query = "SELECT value FROM records WHERE kind='lab-runs'"
            if ident is not None:
                rows = con.execute(query+' AND id=?', (ident,))
            else:
                rows = con.execute(query)
            runs = [self.manager.decode(r['value']) for r in rows]
            pending = lab_maintenance.pending(self.manager,con,server_id)
            return [dict(self.status(con, r),**pending.get(r['id'],{})) for r in sorted(runs, key=lambda r: r['created'], reverse=True)
                    if r['server_id'] == server_id]

    def deployment(self, ident):
        matches = self.history(ident)
        if not matches:
            raise NotFound('Lab deployment not found on the selected server.')
        return matches[0]

    def setup(self, run):
        """Recover only placement hints. Credentials, approved IDs and in-place targets never carry over."""
        pack = self.manager.get('lab-packs',run['pack_id'])
        if pack['server_id']!=run['server_id']:
            raise ValueError('The original definition is unavailable on this server.')
        machines = pack['manifest']['machines']
        if set(machines)!={r['key'] for r in run['machines']}:
            raise ValueError('The saved roles changed. Open the lab definition directly.')
        bindings = {}
        with self.manager.db() as con:
            for role in run['machines']:
                if role['mode']!='create':
                    continue
                key=role['key']
                source=machines[key]['source']['kind']
                row=con.execute('''SELECT j.payload FROM jobs j JOIN lab_jobs l ON l.job_id=j.id
                                    WHERE l.run_id=? AND j.id=?''',(run['id'],role['job_id'])).fetchone()
                if not row:
                    raise ValueError('The original placement is missing. Open the lab definition directly.')
                payload=self.manager.decode(row['payload'])
                plan=payload['plan']
                cfg=plan['config']
                if (payload['action']!='simple' or payload.get('lab_run_id')!=run['id'] or
                        payload.get('server_id')!=run['server_id'] or management.target(cfg)!=management.target(role)
                        or cfg.get('name')!=role['name'] or source=='existing'):
                    raise ValueError('The original build does not match this role.')
                hints={k:cfg[k] for k in ('name','node','bridge','storage') if k in cfg}
                boot=cfg.get('bootstrap',{})
                hints['iso_storage']=cfg.get('iso_storage') or boot.get('seed_storage')
                if source=='template':
                    hints['template_id']=cfg.get('template',{}).get('source')
                elif source=='iso':
                    hints['source']=plan.get('source')
                    hints['agent_iso']=boot.get('agent_iso')
                if role.get('dns_from'):
                    hints['dns_from']=role['dns_from']
                bindings[key]={k:v for k,v in hints.items() if type(v) in (str,int)}
        return dict(run_id=run['id'],server_id=run['server_id'],pack_id=run['pack_id'],bindings=bindings)


def register(app, manager, simple):
    labs = LabRuns(manager, simple)

    @app.post('/api/simple/labs/plan')
    def lab_plan():
        return jsonify(labs.review(request.get_json()))

    @app.post('/api/simple/labs/run')
    def lab_confirm():
        return jsonify(labs.confirm(request.get_json())), 202

    @app.get('/api/simple/labs/runs')
    def lab_history():
        return jsonify(labs.history())

    @app.get('/api/simple/labs/runs/<ident>')
    def lab_run(ident):
        return jsonify(labs.deployment(ident))

    @app.get('/api/simple/labs/runs/<ident>/setup')
    def lab_setup_hints(ident):
        return jsonify(labs.setup(labs.deployment(ident)))

    @app.post('/api/simple/labs/network')
    def lab_network_suggestion():
        data=fields(request.get_json(),('node',),'private network suggestion')
        node=management.word(data.get('node'),'Proxmox node')
        return jsonify(node=node,server_id=operations.connection_provider.current()['id'],**lab_sdn.suggest(node))

    @app.post('/api/simple/labs/runs/<ident>/network/plan')
    def lab_network_removal_plan(ident):
        fields(request.get_json(),(), 'private network removal')
        return jsonify(lab_network.removal_review(manager,labs.deployment(ident)))

    @app.post('/api/simple/labs/runs/<ident>/network/run')
    def lab_network_removal(ident):
        data=fields(request.get_json(),('plan_id','confirmed','confirmation'),'private network removal')
        return jsonify(lab_network.removal_confirm(manager,labs.deployment(ident),data)),202

    @app.post('/api/simple/labs/runs/<ident>/continue/plan')
    def lab_continue_plan(ident):
        data=fields(request.get_json(), ('setup',), 'continuation review')
        run=labs.deployment(ident)
        if 'setup' in data:
            return jsonify(lab_recovery.review_setup(manager,run,data['setup']))
        return jsonify(lab_recovery.review(manager,run))

    @app.post('/api/simple/labs/runs/<ident>/continue/run')
    def lab_continue_run(ident):
        data=fields(request.get_json(),('plan_id','confirmed','risk_confirmed','existing_confirmed','baseline_confirmed'),
                    'continuation approval')
        return jsonify(lab_recovery.confirm(labs,ident,data)),202

    @app.post('/api/simple/labs/runs/<ident>/power/plan')
    def lab_power_plan(ident):
        data = fields(request.get_json(), ('operation',), 'lab power review')
        return jsonify(lab_power.review(manager, labs.deployment(ident), data.get('operation')))

    @app.post('/api/simple/labs/runs/<ident>/power/run')
    def lab_power_run(ident):
        data = fields(request.get_json(), ('plan_id','confirmed'), 'lab power confirmation')
        return jsonify(lab_power.confirm(manager, labs.deployment(ident), data)), 202

    @app.get('/api/simple/labs/runs/<ident>/maintenance')
    def lab_maintenance_state(ident):
        return jsonify(lab_maintenance.state(manager,labs.deployment(ident)))

    @app.post('/api/simple/labs/runs/<ident>/readiness/plan')
    def lab_readiness_plan(ident):
        data=fields(request.get_json(), ('mode',), 'lab checks')
        return jsonify(lab_readiness.review(manager,labs.deployment(ident),data.get('mode','local')))

    @app.post('/api/simple/labs/runs/<ident>/readiness/run')
    def lab_readiness_run(ident):
        data=fields(request.get_json(),('plan_id','confirmed'),'lab check confirmation')
        return jsonify(lab_readiness.confirm(manager,labs.deployment(ident),data)),202

    @app.post('/api/simple/labs/runs/<ident>/maintenance/plan')
    def lab_maintenance_plan(ident):
        return jsonify(lab_maintenance.review(manager,labs.deployment(ident),request.get_json()))

    @app.post('/api/simple/labs/runs/<ident>/maintenance/run')
    def lab_maintenance_run(ident):
        data=fields(request.get_json(),('plan_id','confirmed','risk_confirmed','confirmation'),'lab maintenance confirmation')
        return jsonify(lab_maintenance.confirm(manager,labs.deployment(ident),data)),202

    @app.post('/api/simple/labs/runs/<ident>/workspace')
    @app.get('/api/simple/labs/runs/<ident>/website')
    def lab_workspace_access(ident):
        run=labs.deployment(ident)
        roles=run['machines']
        if request.method=='POST':
            fields(request.get_json(), (), 'lab workspace')
        else:
            roles=[r for r in roles if r['job_id']==request.args.get('job_id') and 'web' in lab_checks.services(r)]
            if len(roles)!=1:
                raise NotFound('Choose a website in this deployment.')
        try:
            result=lab_workspace.inspect(manager,run,roles)
        except (RuntimeError, RequestException, KeyError, ValueError) as exc:
            diagnostics.event('lab.workspace_unavailable',**diagnostics.failure(exc))
            return jsonify(error='Could not refresh the live machines. Check the server connection.'),502
        if request.method=='POST':
            return jsonify(result)
        machine=result['machines'][0]
        if not machine.get('website'):
            return jsonify(error='Website unavailable. Refresh the lab and check the VM identity, power and address.'),409
        response=redirect('http://'+machine['address']+'/')
        response.headers['Referrer-Policy']='no-referrer'
        return response

    @app.post('/api/simple/labs/runs/<ident>/inspect')
    @app.get('/api/simple/labs/runs/<ident>/console')
    def lab_inspect(ident):
        console = request.method != 'POST'
        if not console:
            fields(request.get_json(), (), 'deployment inspection')
        run = labs.deployment(ident)
        roles = run['machines']
        if console:
            roles = [r for r in roles if r['job_id'] == request.args.get('job_id')]
            if not roles:
                return jsonify(error='This job does not belong to the deployment.'), 404
        try:
            checks = lab_inspection.inspect(manager, run, roles)
        except (RuntimeError, RequestException, KeyError, ValueError) as exc:
            diagnostics.event('lab.inspection_failed', **diagnostics.failure(exc))
            return jsonify(error='Could not check the deployment. Check the server connection and retry.'), 502
        if not console:
            return jsonify(id=ident, server_id=run['server_id'], checked_at=time.time(), machines=checks)
        if not checks[0].get('console_url'):
            return jsonify(error='This machine changed, stopped or is unavailable. Check the deployment again.'), 409
        role = roles[0]
        query = urlencode(dict(console='kvm', novnc=1, node=role['node'], vmid=role['vmid']))
        return redirect(operations.connection_provider.current()['url'].rstrip('/')+'/?'+query)

    return labs
