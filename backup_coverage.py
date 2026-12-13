"""On-demand inventory of visible QEMU archives. A VM ID match alone does not verify ownership."""
from collections import defaultdict
import math
import time

from flask import jsonify, request
from requests import RequestException

import diagnostics
import management
import operations
from lifecycle import source_vmid


READ_ERRORS = (RuntimeError, RequestException, ValueError, KeyError, TypeError, AttributeError, OverflowError)


def read_archives(client, node, storage, only_vmid=None):
    query = dict(content='backup')
    if only_vmid is not None:
        query['vmid'] = only_vmid
    entries = client.call('GET', f'nodes/{node}/storage/{storage}/content', **query)
    if not isinstance(entries, list):
        raise ValueError('Backup list unavailable')
    by_vm = defaultdict(list)
    for entry in entries:
        if not isinstance(entry, dict) or not entry.get('volid'):
            raise ValueError('Invalid backup entry')
        vmid = source_vmid(entry)
        if vmid is None:
            if entry['volid'].startswith((storage+':backup/vzdump-lxc-', storage+':backup/ct/', storage+':backup/host/')):
                continue
            raise ValueError('Unrecognized backup format')
        if only_vmid is not None and vmid != only_vmid:
            continue  # Some storage drivers don't filter the returned rows.
        stamp = entry.get('ctime')
        if type(stamp) not in (int, float) or not math.isfinite(stamp) or stamp <= 0:
            raise ValueError('Missing archive creation date')
        size = entry.get('size')
        item = dict(ctime=stamp, size=size if type(size) is int and size>=0 else None)
        if only_vmid is None:
            item['storage'] = storage
        else:
            item.update(volid=entry['volid'], protected=entry.get('protected'))
        by_vm[vmid].append(item)
    return by_vm


def scan_node(client, node, online, shared, *, only_vmid=None):
    result = dict(node=node, status='unavailable', stores=[])
    archives = defaultdict(list)
    if not online:
        return result, archives
    try:
        eligible = [(management.word(s['storage'], 'backup storage'), s) for s in operations.backup_stores(client, node)]
    except READ_ERRORS as exc:
        diagnostics.event('backup.inventory_failed', node=node, **diagnostics.failure(exc))
        return result, archives
    for name, store in eligible:
        item = dict(storage=name, status='offline')
        result['stores'].append(item)
        if not store.get('active'):
            continue
        try:
            # Shared stores are listed once, and only applied to nodes where active.
            rows = shared.get((name,only_vmid)) if store.get('shared') else None
            if rows is None:
                rows = read_archives(client, node, name, only_vmid)
                if store.get('shared'):
                    shared[name,only_vmid] = rows
            for vmid, entries in rows.items():
                archives[vmid].extend(entries)
            item['status'] = 'checked'
        except READ_ERRORS as exc:
            diagnostics.event('backup.storage_failed', node=node, storage=name, **diagnostics.failure(exc))
            item['status'] = 'unavailable'
    checked = sum(s['status']=='checked' for s in result['stores'])
    if not eligible:
        result['status'] = 'unconfigured'
    elif checked:
        result['status'] = 'complete' if checked==len(eligible) else 'partial'
    return result, archives


def machine_archives(client, target):
    vmid = target['vmid']
    report, rows = scan_node(client, target['node'], True, {}, only_vmid=vmid)
    archives = sorted(rows[vmid], key=lambda row:row['ctime'], reverse=True)
    latest = {k:archives[0][k] for k in ('volid','ctime','size')} if archives else None
    return dict(latest=latest, archives=archives, coverage=report)


def coverage(client, resources=None):
    if resources is None:
        resources = client.resources()
    online = {r['node'] for r in resources if r.get('type')=='node' and r.get('status')=='online'}
    guests = defaultdict(list)
    for row in resources:
        if row.get('type')=='qemu' and not row.get('template'):
            guests[row['node']].append(row)
    shared, nodes, machines = {}, [], []
    for node, rows in guests.items():
        report, archives = scan_node(client, management.word(node,'node'), node in online, shared)
        nodes.append(report)
        for vm in rows:
            entries = archives[vm['vmid']]
            status = 'found' if entries else 'missing' if report['status']=='complete' else 'unknown'
            machines.append(dict(node=node, vmid=vm['vmid'], name=vm.get('name'), status=status,
                                 count=len(entries), latest=max(entries, key=lambda a:a['ctime'], default=None)))
    return dict(checked_at=time.time(), nodes=nodes, machines=machines)


def register(app):
    @app.post('/api/simple/backup-coverage')
    def backup_inventory():
        if request.get_json() != {}:
            raise ValueError('Supply an empty JSON object to check VM backups.')
        selected = operations.connection_provider.current()['id']
        try:
            with operations.proxmox_session() as client:
                return jsonify(server_id=selected, **coverage(client))
        except READ_ERRORS as exc:
            diagnostics.event('backup.scan_failed', **diagnostics.failure(exc))
            return jsonify(error='Could not read the machine inventory. Check Proxmox and try again.'), 502
