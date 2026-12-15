"""Revalidate both ends of a reviewed guest-to-guest handoff on every attempt."""
import ipaddress

import lab_inspection
import lab_membership
import machine
import management
import operations
from vm_config import lab_machine_identity, reviewed_target_identity, vm_path


def predecessor(manager, client, source, identity, *, address, label):
    _, live = lab_inspection.check_identity(client, client.resources(), source, identity)
    if (not live or live.guest.get('template') or live.config.get('template') or live.guest.get('status') != 'running'
            or live.config.get('name') != source['name'] or live.guest.get('lock') or live.config.get('lock')):
        raise ValueError(f'The original {label} must still be present, unchanged and running.')
    build = manager.get('builds', source['job_id'])
    connection = manager.get('connections', management.target_id(source))
    credential = manager.find('credentials', connection.get('credential_id')) or {}
    if (not build.get('bootstrap_verified') or build.get('machine_identity') != identity
            or connection.get('machine_identity') != identity or not credential.get('updated')
            or connection.get('credential_revision') != credential['updated']
            or connection['updated'] != build.get('connection_revision')):
        raise ValueError(f'The {label} connection changed after provisioning. Check the source machine.')
    if not address:
        return {'hostname': source['name']}
    reported = machine.guest_addresses(client, source, live.config)
    addresses = {a['host'] for a in reported if a.get('vm_nic') and ipaddress.ip_address(a['host']).version == 4}
    if connection['host'] not in addresses:
        raise ValueError(f'The {label} must still report its verified IPv4 address on a VM network adapter.')
    current = client.call('GET', vm_path(source) + '/config')
    if (current.get('template') or current.get('lock') or lab_machine_identity(current) != identity
            or current.get('name') != source['name']
            or any(live.config.get(k) != current.get(k) for k in set(current) | set(live.config) if k.startswith('net'))):
        raise ValueError(f'The {label} changed during address discovery.')
    with manager.db() as con:
        if not manager.login_unchanged(con, connection['id'], connection['updated'], credential['id'], credential['updated']):
            raise ValueError(f'The {label} login changed during address discovery.')
    return dict(hostname=source['name'], ipv4=connection['host'])


def resolve(manager, client, selection, target, config):
    dns = selection.get('lab_dns')
    context = dns or selection['lab_inputs']
    run = manager.get('lab-runs', context['run_id'])
    machines = {m['key']: m for m in run['machines']}
    receiver = machines.get(context['member'] if dns else context['role'])
    if (run['server_id'] != operations.connection_provider.current()['id'] or not receiver
            or management.target(target) != management.target(receiver)
            or dns and (receiver['mode'] != 'create' or receiver.get('dns_from') != dns['controller'])):
        raise ValueError('This input does not match the reviewed deployment.')
    refs = {key: v for key, v in selection['params'].items() if isinstance(v, dict)}
    sources = {dns['controller']} if dns else {v['from'] for v in refs.values()}
    if any(k not in receiver['after'] or k not in machines or machines[k]['mode'] != 'create' for k in sources):
        raise ValueError('Choose a preceding machine created by this deployment.')
    identities = lab_membership.recorded_identities(manager, run, [receiver, *(machines[k] for k in sources)])
    expected = reviewed_target_identity(config) if receiver['mode'] == 'existing' else lab_machine_identity(config)
    if not expected or identities.get(receiver['key']) != expected:
        raise ValueError('The receiving machine changed before resolving its inputs.')
    resolved = {}
    for key in sources:
        address = bool(dns) or any(r['from'] == key and r['field'] == 'ipv4' for r in refs.values())
        resolved[key] = predecessor(manager, client, machines[key], identities.get(key), address=address,
                                    label='DNS controller' if dns else key)
    current = client.call('GET', vm_path(target) + '/config')
    if (current.get('template') or current.get('lock') or
            reviewed_target_identity(current) != reviewed_target_identity(config)):
        raise ValueError('The receiving machine changed while resolving its inputs.')
    if dns:
        source = resolved[dns['controller']]
        return selection['params'], dict(name=source['hostname'], address=source['ipv4'])
    params = selection['params'].copy()
    for name, ref in refs.items():
        params[name] = resolved[ref['from']][ref['field']]
    return params, None
