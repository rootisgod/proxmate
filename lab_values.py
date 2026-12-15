"""Portable, non-secret script inputs shared at review or resolved from a predecessor."""
import copy
import re

from guest_tasks import validate_input


SECRET_FIELD = re.compile(r'password|passphrase|private_key|api_key|secret|credential|token', re.I)
VALUE_KEY = re.compile(r'[a-z][a-z0-9_]{0,39}')


def validate(key, value, spec, *, bundled):
    """Structured input is opt-in and never a templating language."""
    if SECRET_FIELD.search(key):
        raise ValueError('Do not use a lab value for a credential or secret.')
    kind = spec.get('type', 'text')
    if set(value) == {'shared', 'default'}:
        name = value['shared']
        if (kind not in ('text', 'dns_domain', 'company', 'choice') or not isinstance(name, str)
                or not VALUE_KEY.fullmatch(name) or SECRET_FIELD.search(name)):
            raise ValueError('Choose a short, lowercase name for a shared, non-secret input.')
        validate_input(key, value['default'], spec)
        return
    if (not bundled or kind != 'text' or set(value) != {'from', 'field'}
            or not isinstance(value['from'], str) or value['field'] not in ('ipv4', 'hostname')):
        raise ValueError('Use a shared value or a preceding machine’s IPv4 or hostname in a text script input.')


def references(machine):
    for task in machine.get('tasks', ()):
        for key, value in task.get('with', {}).items():
            if isinstance(value, dict) and 'prompt' not in value:
                yield key, value


def definitions(machines):
    """Check relationships after all roles, input schemas and dependencies are valid."""
    defaults = {}
    for name, machine in machines.items():
        for _, value in references(machine):
            if 'shared' in value:
                key, default = value['shared'], value['default']
                if defaults.setdefault(key, default) != default:
                    raise ValueError('Use the same default everywhere for the shared input ' + key + '.')
                continue
            source = value['from']
            if (source not in machine.get('after', ()) or machines[source]['source']['kind'] == 'existing'
                    or machines[source].get('settings', {}).get('purpose') == 'template'):
                raise ValueError(f'{name} must start after the new working VM that supplies its script input.')
    if len(defaults) > 40:
        raise ValueError('Use at most 40 shared inputs per lab.')
    return defaults


def apply(manifest, supplied):
    """Substitute before normal task validation. The saved pack never changes."""
    defaults = definitions(manifest['machines'])
    if (not isinstance(supplied, dict) or set(supplied) - defaults.keys()
            or any(not isinstance(s, str) for s in supplied.values())):
        raise ValueError('Supply only the named shared lab inputs as text.')
    values = {**defaults, **supplied}
    if not values:
        return manifest, values
    bound = copy.deepcopy(manifest)
    for machine in bound['machines'].values():
        for task in machine.get('tasks', ()):
            for key, value in task.get('with', {}).items():
                if isinstance(value, dict) and 'shared' in value:
                    task['with'][key] = values[value['shared']]
    return bound, values


def bind(selections, run_id, role):
    for step in selections:
        if any(isinstance(v, dict) and 'from' in v for v in step['params'].values()):
            # Keep references in the frozen task. Recovery must redo the live checks.
            step['lab_inputs'] = dict(run_id=run_id, role=role)
