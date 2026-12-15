"""Read-only job history. Search the same public fields the dashboard displays."""
import hashlib

from cryptography.fernet import InvalidToken
from flask import jsonify, request

import diagnostics
import linux_install


PAGE_SIZE = 100
ACTIVE = ('queued', 'running', 'waiting')
ATTENTION = ('failed', 'interrupted', 'blocked')
FILTERS = {'all': (), 'active': ACTIVE, 'attention': ATTENTION}
LABELS = {
    'shutdown-partial':'Shut down partial lab', 'delete-partial':'Clean up incomplete lab', 'lab-setup':'Retry guest setup',
    'lab-network':'Create lab network','remove-network':'Remove lab network',
    'test-lab':'Test my lab',
    'simple': 'Build machine', 'tasks': 'Run scripts', 'readiness': 'Check connection',
    'linux-template': 'Create Linux template', 'convert-template': 'Convert to template',
    'upload-iso': 'Copy ISO', 'ansible': 'Ansible playbook', 'finish-setup': 'Finish setup',
    'winrm-setup': 'Set up WinRM', 'start': 'Power on', 'shutdown': 'Shut down',
    'iso-upload':'Upload ISO', 'iso-download':'Download ISO', 'iso-delete':'Delete ISO', 'iso-checksum':'Check ISO checksum',
    'auto-shutdown':'Scheduled lab shutdown', 'expire-lab':'Expire and delete lab', 'delete-lab':'Delete lab machines',
    'temporary-shutdown':'Shut down temporary VM', 'temporary-delete':'Delete temporary VM',
    'check-updates':'Check guest updates', 'install-updates':'Install guest updates',
    'check-lab':'Check lab readiness', 'check-and-save-lab':'Verify lab and save reset point', 'reset-lab':'Reset lab',
    'checkpoint':'Save lab checkpoint','restore-checkpoint':'Restore lab checkpoint','delete-checkpoint':'Delete lab checkpoint',
}


def public_fields(payload, status):
    """Shared projection for legacy jobs, single-job detail and paged history."""
    action = payload['action']
    if action=='lab-network':
        return dict(operation='remove-network' if payload.get('remove') else 'lab-network',
                    target=dict(name=payload['name'],node=payload['network']['node']),
                    lab_run_id=payload['lab_run_id'],server_id=payload['server_id'])
    if action=='lab-setup':
        return dict(operation=action,target={k:payload[k] for k in ('node','vmid','name')},
                    lab_run_id=payload['lab_run_id'],server_id=payload['server_id'])
    if action=='temporary-vm':
        return dict(operation='temporary-'+payload['operation'], server_id=payload['server_id'],
                    target={k:payload[k] for k in ('node','vmid','name')})
    if action=='guest-updates':
        plan=payload['plan']
        targets=[{k:t[k] for k in ('node','vmid','name')} for t in plan['targets']]
        return dict(operation=plan['mode']+'-updates',server_id=payload['server_id'],targets=targets,
                    target=targets[0] if len(targets)==1 else {},snapshot_before=plan['snapshot_before'],reboot=plan['reboot'])
    if action=='iso-job':
        return dict(operation=payload['plan']['operation'],target=dict(node=payload['node'],filename=payload['filename']))
    if action in ('lab-power','lab-maintenance','lab-readiness','lab-experience'):
        plan = payload['plan']
        return dict(operation=plan['direction'], target=dict(name=plan['name']),
                    lab_run_id=payload['lab_run_id'], server_id=payload['server_id'],
                    targets=[{k:t[k] for k in ('node','vmid','name')} for t in plan['targets']
                             if t.get('action') != 'unchanged'])
    if action not in ('manage', 'lifecycle', 'simple'):
        return dict(target={k: payload[k] for k in ('node', 'vmid', 'source', 'name', 'filename') if k in payload})
    plan = payload.get('plan', {})
    target = plan.get('config', plan)
    result = dict(operation=plan.get('operation', action),
                  target={k: target[k] for k in ('node', 'vmid', 'name', 'label', 'archive') if k in target})
    if action != 'simple':
        return result
    result['server_id'] = payload.get('server_id')
    kind = target.get('kind')
    if kind == 'windows' and 'build_credential_revision' in plan:
        result['reusable_answer_only'] = True
    answer = {'ubuntu-iso': 'has_autoinstall', 'debian-iso': 'has_preseed', 'rocky-iso': 'has_kickstart'}.get(kind)
    if answer:
        result[answer] = True
    if status == 'succeeded' and plan.get('purpose') == 'vm':
        if kind in ('linux-cloud', *linux_install.ISO_KINDS, *linux_install.CLONE_KINDS):
            result['remote_kind'] = 'ssh'
        elif target.get('windows', {}).get('rdp') or any(t.get('item', {}).get('id') == 'enable-rdp' for t in plan.get('tasks', [])):
            result['remote_kind'] = 'rdp'
    return result


def display_name(job):
    if job['action'] == 'lab-power' and job.get('operation'):
        return {'start':'Start lab','restart':'Restart lab','shutdown':'Shut down lab'}[job['operation']]
    operation = job['action'] if job['action'] == 'simple' else job.get('operation') or job['action']
    return LABELS.get(operation) or operation.replace('-', ' ').capitalize()


def activity_fields(row, payload):
    result = public_fields(payload, row['status'])
    if row['action'] == 'manage':
        result['targets'] = [{k: t[k] for k in ('node', 'vmid', 'name') if k in t}
                             for t in payload['plan'].get('targets', [])]
    if row['run_id']:
        result.update(lab_run_id=row['run_id'], server_id=payload.get('server_id'))
    return result


def summary(row, decode):
    result = {k: row[k] for k in ('id', 'action', 'status', 'created', 'updated')}
    result['has_answer'] = bool(row['has_answer'])
    if row['wait_deadline'] is not None:
        result['wait_deadline'] = row['wait_deadline']
    if row['remaining']:
        result['prerequisites_remaining'] = row['remaining']
    try:
        fields = activity_fields(row, decode(row['payload']))
        label = display_name({**result, **fields})
    except (InvalidToken, ValueError, KeyError, TypeError, AttributeError) as exc:
        # Isolate unreadable history. Never expose partial plans or change the stored job.
        diagnostics.event('activity.unavailable', job_id=row['id'], **diagnostics.failure(exc))
        fields = dict(target={}, summary_unavailable=True)
        label = display_name(result)
    return dict(result, **fields, display_name=label)


def matches(job, query):
    fields = [job['id'], job['action'], job['display_name'], job['status'], job.get('operation', ''), job.get('lab_run_id', '')]
    for target in [job['target'], *job.get('targets', [])]:
        fields.extend(target.values())
    return any(query in str(value).casefold() for value in fields)


def read_rows(con, statuses, before, *, limit=True):
    sql = """SELECT j.id,j.action,j.status,j.created,j.updated,j.payload,l.run_id,
                    CASE WHEN j.status='waiting' THEN w.deadline END AS wait_deadline,
                    CASE WHEN j.status='queued' THEN (
                      SELECT count(*) FROM job_dependencies d LEFT JOIN jobs p ON p.id=d.prerequisite
                      WHERE d.job_id=j.id AND p.status IS NOT 'succeeded'
                    ) END AS remaining,
                    EXISTS(SELECT 1 FROM windows_answers a WHERE a.job_id=j.id) AS has_answer
             FROM jobs j LEFT JOIN lab_jobs l ON l.job_id=j.id
             LEFT JOIN job_waits w ON w.job_id=j.id WHERE 1=1"""
    args = []
    if statuses:
        sql += ' AND j.status IN (' + ','.join('?' for _ in statuses) + ')'
        args.extend(statuses)
    if before:
        sql += ' AND (j.created,j.id) < (?,?)'
        args.extend((before['created'], before['id']))
    sql += ' ORDER BY j.created DESC,j.id DESC'
    if limit:
        sql += ' LIMIT ?'
        args.append(PAGE_SIZE + 1)
    return con.execute(sql, args).fetchall()


def search(con, decode, rows, statuses, query):
    # End each SQLite read before decrypting a batch so long searches do not hold up the worker.
    found = []
    while rows:
        for row in rows:
            job = summary(row, decode)
            if matches(job, query):
                found.append(job)
                if len(found) > PAGE_SIZE:
                    return found
        if len(rows) <= PAGE_SIZE:
            break
        rows = read_rows(con, statuses, rows[-1])
    return found


def poll_tag(counts, rows, older):
    # Hash the encrypted inputs, including progress timestamps. No plaintext cache survives a restore.
    digest = hashlib.sha256(str(counts).encode())
    for row in rows + older:
        digest.update(str(tuple(row)).encode())
    return digest.hexdigest()


def register(app, manager):
    @app.get('/api/activity')
    def activity_history():
        group = request.args.get('filter', 'all')
        if group not in FILTERS:
            raise ValueError('Choose all, active or attention for the job filter.')
        query = request.args.get('q', '')
        if len(query) > 128:
            raise ValueError('Search with up to 128 characters.')
        query = query.strip().casefold()
        cursor = request.args.get('before')
        dashboard = group == 'all' and not query and not cursor
        older = []
        with manager.db() as con:
            con.execute('BEGIN')
            before = None
            if cursor:
                before = con.execute('SELECT created,id FROM jobs WHERE id=?', (cursor,)).fetchone()
                if not before:
                    raise ValueError('That page is no longer available. Return to the newest jobs.')
            totals = dict(con.execute('SELECT status,count(*) FROM jobs GROUP BY status'))
            counts = dict(all=sum(totals.values()), active=sum(totals.get(s, 0) for s in ACTIVE),
                          attention=sum(totals.get(s, 0) for s in ATTENTION))
            rows = read_rows(con, FILTERS[group], before)
            if dashboard and counts['active'] > sum(r['status'] in ACTIVE for r in rows[:PAGE_SIZE]):
                older = read_rows(con, ACTIVE, rows[PAGE_SIZE-1], limit=False)
            con.commit()
            tag = poll_tag(counts, rows, older) if dashboard else None
            if tag and request.if_none_match.contains_weak(tag):
                return '', 304, {'ETag': '"' + tag + '"'}
            if query:
                rows = search(con, manager.decode, rows, FILTERS[group], query)
                jobs = rows[:PAGE_SIZE]
            else:
                jobs = [summary(row, manager.decode) for row in rows[:PAGE_SIZE]]
        response = jsonify(jobs=jobs, counts=counts, older_active=[summary(r, manager.decode) for r in older],
                           next_before=jobs[-1]['id'] if len(rows) > PAGE_SIZE else None)
        if tag:
            response.set_etag(tag)
        return response
