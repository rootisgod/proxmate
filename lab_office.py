"""Practice company roles can only run inside a reviewed, newly created Windows lab."""
from pathlib import Path

from guest_tasks import DOMAIN_CONTROLLER, DOMAIN_MEMBER
import lab_domain


DIRECTORY = 'windows-practice-directory'
SHARES = 'windows-practice-shares'
SITE = 'windows-practice-intranet'


def _role(ident, name, description, **inputs):
    return dict(id=ident, name=name, platform='windows', kind='lab-office', builtin=True, dangerous=True,
                description=description, body=Path(__file__).with_name(ident+'.ps1').read_text(encoding='utf-8'),
                **inputs)


CATALOG = {
    DIRECTORY: _role(DIRECTORY, 'Create a practice company',
                     'After forest creation, add five departments, groups, disabled users and a scoped screen saver policy. '
                     'With department shares, assign each user an H: drive.',
                     parameters={'company':'Company name', 'employees':'Fictional employees'},
                     input_types={'company':{'type':'company'}, 'employees':{'type':'choice','choices':['10','25','50','100']}},
                     defaults={'company':'Pinebrook Works','employees':'50'}),
    SHARES: _role(SHARES, 'Create department shares',
                  'After joining the practice domain and installing FS-FileServer, add five team shares, permissions and sample documents.',
                  parameters={}),
    SITE: _role(SITE, 'Publish the practice intranet',
                'After joining the practice domain and installing Web-Server, add a company home page to IIS.',
                parameters={}),
}


def layout(machines):
    """Map each office role to its new controller. Check again after shared input substitution."""
    roles = {}
    for key, machine in machines.items():
        tasks = machine.get('tasks', ())
        selected = [t['run'] for t in tasks if t.get('run') in CATALOG]
        if not selected:
            continue
        if (len(selected) != 1 or selected[0] in roles or machine['source']['kind'] != 'iso'
                or machine.get('settings', {}).get('purpose') == 'template'):
            raise ValueError('Choose one new Windows installation per practice company role, once per lab.')
        role, = selected
        roles[role] = key
        earlier = tasks[:next(i for i,t in enumerate(tasks) if t.get('run') == role)]
        changes = [t['run'] for t in tasks if t.get('run') in (DOMAIN_CONTROLLER, DOMAIN_MEMBER)]
        required = DOMAIN_CONTROLLER if role == DIRECTORY else DOMAIN_MEMBER
        if changes != [required] or not any(t.get('run') == required for t in earlier):
            action = 'create the forest' if role == DIRECTORY else 'join the practice domain'
            raise ValueError(f'{key} must {action} before adding the practice company step.')
        if role != DIRECTORY:
            feature = 'FS-FileServer' if role == SHARES else 'Web-Server'
            if not any(t.get('run') == 'windows-feature' and t.get('with',{}).get('feature') == feature for t in earlier):
                raise ValueError(f'{key} needs the {feature} feature before its practice company step.')
    for role in (SHARES, SITE):
        if role in roles and roles.get(DIRECTORY) not in lab_domain.dns_sources(machines, machines[roles[role]]):
            raise ValueError(f'{roles[role]} must start after the new practice company controller in the same domain.')
    return roles


def bind(roles, reviews):
    """Freeze only the reviewed names and public inputs, never a login or an arbitrary share path."""
    if not roles:
        return
    builds = {r['key']: r['build'] for r in reviews if r['mode'] == 'create'}
    controller = builds[roles[DIRECTORY]]
    inputs = {s['item']['id']:s['params'] for s in controller['tasks']}
    domain = inputs[DOMAIN_CONTROLLER]['domain_name']
    settings = inputs[DIRECTORY]
    files = builds[roles[SHARES]]['configs'][0]['name'] if SHARES in roles else ''
    for role, key in roles.items():
        build = builds[key]
        step, = (s for s in build['tasks'] if s['item']['id'] == role)
        context = dict(Company=settings['company'], DomainName=domain, ComputerName=build['configs'][0]['name'])
        if role == DIRECTORY:
            context.update(Employees=int(settings['employees']), FilesHost=files)
        step['item']['office'] = context
