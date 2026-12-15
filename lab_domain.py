"""Optional DNS handoff between two new Windows machines in one reviewed deployment."""
from guest_tasks import DOMAIN_CONTROLLER, DOMAIN_MEMBER


def _domain(machine_spec, step):
    if (machine_spec['os'] != 'windows' or machine_spec['source']['kind'] != 'iso'
            or machine_spec.get('settings', {}).get('purpose') == 'template'):
        return None
    changes = [t for t in machine_spec.get('tasks', ()) if t.get('run') in (DOMAIN_CONTROLLER, DOMAIN_MEMBER)]
    if len(changes) == 1 and changes[0]['run'] == step:
        value = changes[0]['with']['domain_name']
        return (value['default'] if isinstance(value, dict) else value).lower()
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
