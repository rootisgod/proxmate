"""Reviewed scans and guest OS updates. Never accept a host, script or login from the request."""
import time
import uuid

from flask import jsonify, request
from requests import RequestException

import management
import operations
import update_tasks
import vm_actions
import vm_snapshots
from vm_config import configured_platform, lab_machine_identity, target, vm_path, word


SCOPE={'windows':'Security and critical Windows updates', 'linux':'Installed packages from APT or DNF'}
RESULT_KEYS=('job_id','mode','status','checked_at','available','changed','rebooted','reboot_required','snapshot','reason')
REASONS={
    'identity':'The VM, its power state or its verified login changed. Refresh the machine and review again.',
    'access':'Could not verify guest access. Check the current address and test the saved login.',
    'snapshot':'Could not verify the pre-update snapshot. Check Snapshots and free space. No updates were started.',
    'check':'Could not check for updates. Verify administrator access, the package manager and update sources.',
    'install':'Update or verification failed. Check the guest and scan again before retrying. Changes may have been applied.'
}


def verified(cfg, binding, credential):
    platform=binding.get('platform')
    return bool(platform in SCOPE and credential.get('platform')==platform
                and configured_platform(cfg) in (None,platform)
                and management.verified_login_time(binding,lab_machine_identity(cfg),credential.get('updated')))


def inventory(manager, client):
    server_id=operations.connection_provider.current()['id']
    bindings={b['id']:b for b in manager.all('connections')}
    credentials={c['id']:c for c in manager.all('credentials')}
    results={r['id']:r for r in manager.all('guest-updates') if r['server_id']==server_id}
    guests=[g for g in client.resources() if g.get('type')=='qemu' and not g.get('template')]

    def read(p,guest):
        item=dict(**target(guest),name=guest.get('name',''),status=guest.get('status','unknown'),
                  ready=False,reason='Verify guest login')
        key=management.target_id(item)
        binding=bindings.get(key,{})
        if item['status']!='running': item['reason']='Start the VM'
        if not binding and key not in results: return item
        try:
            cfg=p.call('GET',vm_path(item)+'/config')
        except (ValueError,RuntimeError,RequestException):
            return dict(item,reason='Check VM access')
        identity=lab_machine_identity(cfg)
        if not identity or cfg.get('template') or (cfg.get('name') and cfg['name']!=item['name']):
            return dict(item,reason='Check VM identity')
        item.update(identity=identity,platform=configured_platform(cfg))
        last=results.get(key)
        if last and last['identity']==identity:
            item['last']={k:last[k] for k in RESULT_KEYS if k in last}
        if guest.get('lock') or cfg.get('lock'):
            return dict(item,reason='VM locked')
        if verified(cfg,binding,credentials.get(binding.get('credential_id'),{})):
            item['platform']=binding['platform']
            if item['status']=='running':
                item.update(ready=True,reason='')
        return item

    return dict(server_id=server_id, machines=operations.read_guest_inventory(client,guests,read),
                scope=SCOPE,limit=20)


def reviewed_target(manager, client, resources, selected):
    cfg,live=vm_actions.inspect(client,resources,selected,'guest-updates')
    key=management.target_id(live)
    binding=manager.find('connections',key) or {}
    credential=manager.find('credentials',binding.get('credential_id')) or {}
    if (live['status']!='running' or live['machine']!=selected.get('identity')
            or not verified(cfg,binding,credential)):
        raise ValueError(f'{key} needs a running VM and a current verified guest login. Refresh Guest updates.')
    reviewed=dict(**target(live),name=live['name'],identity=live['machine'],revision=manager.identity(cfg),
                  platform=binding['platform'], credential_name=credential['name'],
                  credential_revision=credential['updated'], connection_revision=binding['updated'],
                  credential_id=credential['id'])
    return reviewed, cfg, binding, credential


def review(manager, data):
    mode=data.get('mode')
    if mode not in ('check','install') or set(data)-{'mode','targets','snapshot_before','reboot'}:
        raise ValueError('Choose check or install and select the VMs to update.')
    snapshot=data.get('snapshot_before',mode=='install')
    reboot=data.get('reboot',False)
    if type(snapshot) is not bool or type(reboot) is not bool or mode=='check' and (snapshot or reboot):
        raise ValueError('Snapshots and conditional reboots are only available for installation.')
    selected=data.get('targets')
    if (not isinstance(selected,list) or not 1<=len(selected)<=20 or
            any(not isinstance(t,dict) or set(t)!={'node','vmid','identity'} for t in selected)):
        raise ValueError('Choose 1–20 exact VM identities from Guest updates.')
    guests=[dict(**target(t),identity=t['identity']) for t in selected]
    if len({t['vmid'] for t in guests})!=len(guests):
        raise ValueError('Select each VM once.')
    with manager.db() as con:
        vm_actions.idle(manager,con,guests)
    plan=dict(operation='guest-updates',mode=mode,targets=[],server_id=operations.connection_provider.current()['id'],
              snapshot_before=snapshot,reboot=reboot,tasks=[],dangerous=mode=='install')
    with operations.proxmox_session() as client:
        resources=client.resources()
        for guest in guests:
            reviewed,_,_,_=reviewed_target(manager,client,resources,guest)
            if snapshot:
                reviewed['snapshot']='proxmate-update-'+uuid.uuid4().hex[:12]
                vm_snapshots.find(client,guest,reviewed['snapshot'],creating=True)
            plan['targets'].append(reviewed)
    with manager.db() as con:
        review_id=manager.store_plan(con,plan)['id']
    fields=('node','vmid','name','identity','platform','credential_name','snapshot')
    return dict(id=review_id,server_id=plan['server_id'],mode=mode,snapshot_before=snapshot,reboot=reboot,
                targets=[{k:t[k] for k in fields if k in t} for t in plan['targets']],scope=SCOPE)


def confirm(manager, data):
    ident=word(data.get('plan_id'),'update plan')
    if data.get('confirmed') is not True or set(data)-{'plan_id','confirmed','reboot_confirmed'}:
        raise ValueError('Confirm the exact update operation and reviewed machines.')
    server_id=operations.connection_provider.current()['id']
    job=dict(id=ident,url='/api/jobs/'+ident)
    with manager.db() as con:
        con.execute('BEGIN IMMEDIATE')
        row=con.execute('SELECT payload FROM jobs WHERE id=?',(ident,)).fetchone()
        if row:
            queued=manager.decode(row['payload'])
            if queued['action']=='guest-updates' and queued['server_id']==server_id:
                return job
            raise ValueError('Invalid guest update job.')
        plan=manager.load_plan(ident)
        if plan.get('operation')!='guest-updates' or plan.get('server_id')!=server_id:
            raise ValueError('Review Guest updates on this server first.')
        if plan['reboot'] and data.get('reboot_confirmed') is not True:
            raise ValueError('Confirm that guests may restart when updates require it.')
        vm_actions.idle(manager,con,plan['targets'])
        for t in plan['targets']:
            if not manager.login_unchanged(con,management.target_id(t),t['connection_revision'],
                                           t['credential_id'],t['credential_revision']):
                raise ValueError('The verified guest login changed. Review updates again.')
        payload=dict(action='guest-updates',server_id=server_id,plan=plan)
        now=time.time()
        con.execute('INSERT INTO jobs VALUES (?,?,?,?,?,?,?)',
                    (ident,'guest-updates','queued',now,now,manager.encode(payload),'Queued guest update '+plan['mode']+'.'))
    return job


def execute(manager, plan, job_id, log):
    failures=0
    for t in plan['targets']:
        key=management.target_id(t)
        result=dict(id=key,server_id=plan['server_id'],identity=t['identity'],job_id=job_id,mode=plan['mode'])
        phase='identity'

        def recheck():
            if operations.connection_provider.current()['id']!=plan['server_id']:
                raise ValueError('The selected server changed.')
            current,cfg,binding,credential=reviewed_target(manager,client,client.resources(),t)
            if any(t[k]!=value for k,value in current.items()):
                raise ValueError('The VM or verified login changed since review.')
            return cfg,binding,credential

        try:
            with operations.proxmox_session() as client:
                _,binding,credential=recheck()
                phase='access'
                log(key+' verifying the reviewed login.')
                connection=management.verify_guest_access(client,dict(t,identity=t['revision']),binding,
                                                           credential,lambda _:None,lab_existing=True)
                phase='identity'
                cfg,_,_=recheck()
                if plan['snapshot_before']:
                    phase='snapshot'
                    vm_snapshots.create(manager,client,t,cfg,dict(snapshot=t['snapshot'],expires_in_hours=0,
                                        description='Proxmate before guest updates'),log)
                    result['snapshot']=t['snapshot']
                    phase='identity'
                    recheck()
                phase=plan['mode']
                log(key+' '+('Installing' if phase=='install' else 'Checking')+' · '+SCOPE[t['platform']]+'.')
                counters=update_tasks.run(connection,credential,install=phase=='install',reboot=plan['reboot'],log=log)
                result.update(status='succeeded',**counters)
                hint={None:'unknown',True:'required',False:'not signalled'}[counters['reboot_required']]
                log(f"{key} RESULT: succeeded · {counters['available']} pending · reboot {hint}"+
                    (' · restarted' if counters['rebooted'] else '')+'.')
        except Exception:
            # Do not forward provider or module text. It can contain guest credentials.
            failures+=1
            result.update(status='failed',reason=REASONS[phase])
            log(key+' RESULT: failed - '+result['reason'])
        manager.put('guest-updates',dict(result,checked_at=time.time()))
    if failures:
        raise RuntimeError(f'{failures} of {len(plan["targets"])} guest update operations failed. Check individual results.')


def register(app, manager):
    @app.get('/api/simple/updates')
    def guest_update_inventory():
        with operations.proxmox_session() as client:
            return jsonify(inventory(manager,client))

    @app.post('/api/simple/updates/plan')
    def guest_update_plan():
        return jsonify(review(manager,request.get_json()))

    @app.post('/api/simple/updates/run')
    def guest_update_run():
        return jsonify(confirm(manager,request.get_json())),202
