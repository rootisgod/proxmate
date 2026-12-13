"""Optional DNS handoff between two new Windows machines in one reviewed deployment."""
import ipaddress

from guest_tasks import DOMAIN_CONTROLLER, DOMAIN_MEMBER
import lab_inspection
import lab_membership
import machine
import management
import operations
from vm_config import lab_machine_identity, vm_path


def _domain(machine_spec, step):
    if (machine_spec['os'] != 'windows' or machine_spec['source']['kind'] != 'iso'
            or machine_spec.get('settings', {}).get('purpose') == 'template'):
        return None
    changes = [t for t in machine_spec.get('tasks', ()) if t.get('run') in (DOMAIN_CONTROLLER, DOMAIN_MEMBER)]
    if len(changes) == 1 and changes[0]['run'] == step:
        return changes[0]['with']['domain_name'].lower()
    return None


def dns_sources(machines, member):
    """Only direct, same-domain predecessors can supply a controller's address."""
    domain = _domain(member, DOMAIN_MEMBER)
    if not domain:
        return []
    return [key for key in member.get('after', ()) if _domain(machines[key], DOMAIN_CONTROLLER) == domain]


def bind_dns(machines, key, source, selections, run_id):
    if source not in dns_sources(machines, machines[key]):
        raise ValueError('Choose a new controller for this domain that runs before the new member.')
    join, = (s for s in selections if s['item']['id'] == DOMAIN_MEMBER)
    join['item'] = dict(join['item'], name=f'Use {source} for DNS and join the Windows domain')
    # The checkpoint keeps the approved relationship. Each attempt rechecks the live address.
    join['lab_dns'] = dict(run_id=run_id, member=key, controller=source)


def resolve_controller(manager, client, binding, target, config):
    """Resolve the approved controller just before the join, including on task recovery."""
    run = manager.get('lab-runs', binding['run_id'])
    machines = {m['key']: m for m in run['machines']}
    member, controller = machines.get(binding['member']), machines.get(binding['controller'])
    if (run['server_id'] != operations.connection_provider.current()['id'] or not member or not controller
            or member['mode'] != 'create' or controller['mode'] != 'create'
            or member.get('dns_from') != controller['key'] or controller['key'] not in member['after']
            or management.target(target) != management.target(member)):
        raise ValueError('The DNS binding does not match the reviewed deployment.')
    identities = lab_membership.recorded_identities(manager, run, [member, controller])
    identity = identities.get(controller['key'])
    if not identities.get(member['key']) or identities[member['key']] != lab_machine_identity(config):
        raise ValueError('The member identity changed before DNS setup.')
    _, live = lab_inspection.check_identity(client, client.resources(), controller, identity)
    if not live or live.guest.get('template') or live.config.get('template') or live.guest.get('status') != 'running':
        raise ValueError('The original DNS controller must be present and running.')
    build = manager.get('builds', controller['job_id'])
    connection = manager.get('connections', management.target_id(controller))
    if (not build.get('bootstrap_verified') or connection.get('machine_identity') != identity
            or connection['updated'] != build.get('connection_revision')):
        raise ValueError('The controller connection changed after provisioning. Check its identity and DNS manually.')
    reported = machine.guest_addresses(client, controller, live.config)
    addresses = {a['host'] for a in reported if a.get('vm_nic') and ipaddress.ip_address(a['host']).version == 4}
    if connection['host'] not in addresses:
        raise ValueError('The controller must still report its verified IPv4 address on a VM network adapter.')
    current = client.call('GET', vm_path(controller) + '/config')
    if current.get('template') or lab_machine_identity(current) != identity:
        raise ValueError('The controller changed during address discovery.')
    return dict(name=controller['name'], address=connection['host'])
