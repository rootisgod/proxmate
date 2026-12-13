"""Review media changes against a single storage and recheck in the job worker."""
import contextlib
import hashlib
import json
from pathlib import Path
import re
import shlex
import tempfile
import time
from urllib.parse import quote
import uuid

from flask import jsonify, request
import requests

import diagnostics
import iso_downloads
import management
import media
import operations
import vm_hardware
import vm_snapshots
from vm_config import vm_path


def storage_info(client, node, storage):
    stores = client.call('GET',f'nodes/{node}/storage')
    store = next((s for s in stores if s.get('storage')==storage and s.get('active') and
                  'iso' in s.get('content','').split(',')),None)
    if not store:
        raise ValueError('Choose available ISO storage on this node.')
    return store


def lookup(client, node, storage, volume):
    files = client.call('GET',f'nodes/{node}/storage/{storage}/content',content='iso')
    return next((item for item in files if item.get('volid')==volume),None)


def file_info(client, node, source):
    if not isinstance(source,str):
        raise ValueError('Select an ISO file.')
    if source.startswith('library:'):
        name=source[8:]
        operations.upload_iso_name(name)
        item=next((f for f in operations.local_iso_inventory() if f['name']==name),None)
        if item:
            return dict(filename=name,source=source,size=item['bytes'],revision=f"{item['mtime']}-{item['bytes']}")
    elif re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,62}:iso/[A-Za-z0-9_. -]+\.iso',source,re.I):
        storage=source.split(':')[0]
        item=lookup(client,node,storage,source)
        if item:
            return dict(filename=source.split('/')[-1],source=source,storage=storage,
                        size=item.get('size'),revision=media.volume_revision(item))
    raise ValueError('ISO not found. Refresh the library and try again.')


def attachments(client, guest, source):
    used=[]
    t=management.target(guest)
    path=vm_path(t)

    def scan(cfg, state, *, skip=None):
        if not isinstance(cfg,dict) or not cfg:
            raise ValueError('Missing VM configuration')
        for device in vm_hardware.drives(cfg):
            slot=device['slot']
            if skip and skip.get(slot)==cfg[slot]:
                continue
            if device['volume']==source:
                used.append(dict(**t,name=guest.get('name') or f"VM {t['vmid']}",template=bool(guest.get('template')),
                                 slot=slot, state=state))

    configured=client.call('GET',path+'/config')
    scan(configured,'configured')
    if guest.get('status')=='running':
        live=client.call('GET',path+'/config',current=1)
        scan(live,'running',skip=configured)
    for snap in vm_snapshots.inventory(client,t):
        if snap['name']=='current':
            continue
        name=management.word(snap['name'],'snapshot name')
        scan(client.call('GET',path+'/snapshot/'+name+'/config'),'snapshot '+name)
    return used


def usage(client, node, source):
    """Deletion fails closed if any guest or retained snapshot could not be checked."""
    info=file_info(client,node,source)
    if not info.get('storage'):
        return dict(**info, users=[],can_delete=False,reason='The mounted ISO folder is read only.')
    store = storage_info(client,node,info['storage'])
    used=[]
    reason=''
    try:
        permissions = client.call('GET','access/permissions',path='/vms')
        if not vm_hardware.enabled(permissions.get('/vms',{}).get('VM.Audit')):
            reason='VM audit access across the cluster is required to rule out other attachments.'
        resources=client.resources()
        if not isinstance(resources,list) or any(not r.get('type') for r in resources):
            raise ValueError('Missing inventory data')
        guests=[g for g in resources if g['type']=='qemu' and (vm_hardware.enabled(store.get('shared')) or g['node']==node)]
        rows=operations.read_guest_inventory(client,guests,lambda reader,vm:attachments(reader,vm,source))
        used=[item for guest in rows for item in guest]
    except (ValueError,KeyError,AttributeError,TypeError,RuntimeError,requests.RequestException) as exc:
        diagnostics.event('iso.usage_incomplete',**diagnostics.failure(exc))
        reason='One or more VM or snapshot configurations could not be checked. The ISO is protected.'
    if used:
        reason='This ISO is referenced by a guest, template or snapshot.'
    if not info.get('revision'):
        reason='No reliable file revision is available. The ISO is protected.'
    if any(prefix in info['filename'].lower() for prefix in vm_hardware.GENERATED):
        reason='This setup image belongs to a build. Use its setup cleanup workflow.'
    return dict(**info,users=used,can_delete=not reason,reason=reason)


def destination(client, plan, size=None):
    node,storage=plan['node'],plan['storage']
    store=storage_info(client,node,storage)
    volume=storage+':iso/'+plan['filename']
    if lookup(client,node,storage,volume):
        raise ValueError('That filename already exists on the selected storage. Nothing will be overwritten.')
    if size and store.get('avail') is not None and store['avail']<size:
        raise ValueError('Not enough free space on the selected ISO storage.')
    return volume


def protect_pending(manager, con, source, exclude=None):
    for row in con.execute("SELECT id,payload FROM jobs WHERE status IN ('queued','running','waiting')"):
        if row['id']==exclude:
            continue
        if source in json.dumps(manager.decode(row['payload'])):
            raise ValueError('An active or queued job still references this ISO. Wait for it to finish.')


def review(manager, uploads, data):
    op=data.get('operation')
    if op not in ('download','upload','checksum','delete'):
        raise ValueError('Choose a supported ISO operation.')
    node=management.word(data.get('node'),'node')
    expected=iso_downloads.checked_hash(data.get('sha256'))
    plan=dict(operation='iso-'+op,server_id=operations.connection_provider.current()['id'],node=node,dangerous=op=='delete')
    if op=='download':
        plan.update(iso_downloads.resolve(data.get('source'),expected))
    elif op=='upload':
        plan.update(uploads.review(data.get('upload_id')))
        if expected:
            if expected!=plan['sha256']:
                raise ValueError('The supplied SHA-256 does not match this upload.')
            plan['supplied_sha256']=True
    with operations.proxmox_session() as client:
        if op in ('download','upload'):
            plan['storage']=management.word(data.get('storage'),'ISO storage')
            plan['volume']=destination(client,plan,plan.get('size'))
        elif op=='checksum':
            info=file_info(client,node,data.get('source'))
            if not info.get('revision'):
                raise ValueError('Cannot identify this ISO revision to verify it.')
            plan.update(info,sha256=expected)
        else:
            info=usage(client,node,data.get('source'))
            if not info['can_delete']:
                raise ValueError(info['reason'])
            plan.update({k:info[k] for k in ('storage','filename','source','revision','size')},confirmation=info['filename'])
    ident=uuid.uuid4().hex
    with manager.db() as con:
        if op=='delete':
            protect_pending(manager,con,plan['source'])
        con.execute('DELETE FROM plans WHERE created < ?',(time.time()-86400,))
        con.execute('INSERT INTO plans VALUES (?,?,?)',(ident,time.time(),manager.encode(plan)))
    return dict(id=ident,**{k:v for k,v in plan.items() if k!='upload_id'})


def confirm(manager, uploads, data):
    ident=management.word(data.get('plan_id'),'media review')
    server_id=operations.connection_provider.current()['id']
    if data.get('confirmed') is not True:
        raise ValueError('Confirm the exact file and destination.')
    job=dict(id=ident,url='/api/jobs/'+ident)
    with contextlib.ExitStack() as claims, manager.db() as con:
        con.execute('BEGIN IMMEDIATE')
        row=con.execute('SELECT payload FROM jobs WHERE id=?',(ident,)).fetchone()
        if row:
            saved=manager.decode(row['payload'])
            if saved['action']=='iso-job' and saved['server_id']==server_id:
                return job
            raise ValueError('Invalid media review.')
        plan=manager.load_plan(ident)
        if (plan.get('operation') not in ('iso-download','iso-upload','iso-delete','iso-checksum')
                or plan.get('server_id')!=server_id):
            raise ValueError('Choose a media review for this server.')
        if plan.get('source')==iso_downloads.SERVER_EVAL and data.get('evaluation_confirmed') is not True:
            raise ValueError('Confirm Microsoft registration and evaluation-only use before downloading.')
        if plan['dangerous']:
            if data.get('risk_confirmed') is not True or plan['confirmation']!=data.get('confirmation'):
                raise ValueError('Confirm permanent deletion and type the exact ISO filename.')
            protect_pending(manager,con,plan['source'])
        if plan['operation']=='iso-upload':
            claims.enter_context(uploads.claim(plan['upload_id']))
        payload=dict(action='iso-job',server_id=server_id,node=plan['node'],filename=plan['filename'],plan=plan)
        now=time.time()
        con.execute('INSERT INTO jobs VALUES (?,?,?,?,?,?,?)',
                    (ident,'iso-job','queued',now,now,manager.encode(payload),'Queued '+plan['operation']+' · '+plan['filename']))
    return job


def checksum(client, plan):
    if plan['source'].startswith('library:'):
        with media.source_file(plan['source']) as stream:
            return hashlib.file_digest(stream,'sha256').hexdigest()
    # Resolve the volume on the pinned SSH node. The caller cannot supply a host path.
    with client.ssh() as ssh:
        command=('test "$(hostname -s)" = '+shlex.quote(plan['node'])+' && path=$(pvesm path '+
                 shlex.quote(plan['source'])+') && test -f "$path" && sha256sum < "$path"')
        _,stdout,_=ssh.exec_command(command,timeout=1800)
        line=stdout.read(256).decode('ascii').split()
        if stdout.channel.recv_exit_status()!=0 or not line or not re.fullmatch('[a-f0-9]{64}',line[0]):
            raise ValueError('Could not calculate the checksum. Check pinned SSH access to the selected node.')
        return line[0]


def execute(manager, uploads, plan, job_id, log):
    op,node=plan['operation'],plan['node']
    if plan['server_id']!=operations.connection_provider.current()['id']:
        raise ValueError('The selected server changed. Review the ISO again.')
    try:
        with contextlib.ExitStack() as stack:
            if op=='iso-upload':
                stream=stack.enter_context(uploads.stream(plan))
            client=stack.enter_context(operations.proxmox_session())
            if op in ('iso-upload','iso-download'):
                destination(client,plan,plan.get('size'))
                if op=='iso-download':
                    folder=Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='proxmate-download-')))
                    path=folder/plan['filename']
                    iso_downloads.fetch(plan,path,log)
                    stream=stack.enter_context(path.open('rb'))
                else:
                    log('SHA-256 '+plan['sha256']+(' · verified' if plan['supplied_sha256'] else ' · calculated only'))
                size=stream.seek(0,2)
                stream.seek(0)
                volume=destination(client,plan,size)
                operations.upload_stream(client,node,plan['storage'],plan['filename'],stream,log)
                present=lookup(client,node,plan['storage'],volume)
                if not present or present.get('size')!=size:
                    raise ValueError('Could not verify the file size on storage. Inspect the destination before retrying.')
                log('Verified on storage · '+volume+' · '+str(size)+' bytes.')
            elif op=='iso-delete':
                with manager.db() as con:
                    protect_pending(manager,con,plan['source'],job_id)
                check=usage(client,node,plan['source'])
                if not check['can_delete'] or file_info(client,node,plan['source'])['revision']!=plan['revision']:
                    raise ValueError('The ISO changed, is in use or cannot be verified. Removal cancelled.')
                path=f"nodes/{node}/storage/{plan['storage']}/content/"+quote(plan['source'],safe='')
                task=client.call('DELETE',path)
                if not operations.is_task_id(task):
                    raise ValueError('The delete task could not be confirmed. Check the ISO library before retrying.')
                client.wait(node,task,log)
                if lookup(client,node,plan['storage'],plan['source']):
                    raise ValueError('ISO still present after deletion. Check storage.')
                log('Removed '+plan['source'])
            elif op=='iso-checksum':
                digest=checksum(client,plan)
                if file_info(client,node,plan['source'])['revision']!=plan['revision']:
                    raise ValueError('The ISO changed while reading it. Review again.')
                log('SHA-256 '+digest)
                if plan['sha256'] and plan['sha256']!=digest:
                    raise ValueError('SHA-256 mismatch. Do not use this ISO until its contents are verified.')
                log('Checksum matched.' if plan['sha256'] else 'Calculated only. Compare with the publisher’s value.')
            else:
                raise ValueError('Invalid media operation.')
    except (RuntimeError,requests.RequestException,OSError) as error:
        diagnostics.event('iso.job_error', **diagnostics.failure(error))
        raise RuntimeError('ISO operation failed. Inspect storage, permissions and connectivity before retrying.') from None


def register(app, manager, uploads):
    @app.post('/api/simple/media/usage')
    def iso_usage():
        data=request.get_json()
        with operations.proxmox_session() as client:
            return jsonify(usage(client,management.word(data.get('node'),'node'),data.get('source')))

    @app.post('/api/simple/media/plan')
    def iso_plan():
        return jsonify(review(manager,uploads,request.get_json()))

    @app.post('/api/simple/media/run')
    def iso_run():
        return jsonify(confirm(manager,uploads,request.get_json())),202
