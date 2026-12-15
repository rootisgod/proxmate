"""Editable starting points for the normal pack authoring API. No local bindings."""

from guest_tasks import DOMAIN_CONTROLLER, DOMAIN_MEMBER
from lab_office import DIRECTORY, SHARES, SITE


def _step(ident, **params):
    return dict(id=ident, params=params)


def _vm(key, os, *tasks, after=(), checks=(), memory=None, disk=32, cores=2):
    if memory is None:
        memory = 2048 if os == 'ubuntu' else 4096
    return dict(key=key, os=os, source=dict(kind='cloud' if os == 'ubuntu' else 'iso'),
                settings=dict(cores=cores, memory=memory, disk=disk), after=list(after), tasks=list(tasks),
                **({'checks':list(checks)} if checks else {}))


def _windows(key, *tasks, after=(), checks=()):
    return _vm(key, 'windows', *tasks, after=after, checks=checks, disk=64)


def _service(package, service=None):
    return (_step('linux-package', package=package),
            _step('linux-service', service=service or package, state='started'))


def _blueprint(key, category, name, summary, guidance, *machines):
    return dict(id=key, category=category, summary=summary, guidance=guidance,
                design=dict(name=name, machines=list(machines)))


def catalog():
    domain = dict(shared='domain', default='lab.example.test')
    dc = _windows('dc01', _step(DOMAIN_CONTROLLER, domain_name=domain), checks=['domain'])
    join = _step(DOMAIN_MEMBER, domain_name=domain, join_user='Administrator')
    member = _windows('member01', join, after=['dc01'], checks=['member'])
    files = _step('windows-feature', feature='FS-FileServer')
    iis = _step('windows-feature', feature='Web-Server')
    web = _vm('web01', 'ubuntu', *_service('nginx'), checks=['web'])
    database = _vm('db01', 'ubuntu', *_service('postgresql'), checks=['postgres'])
    office_dc = _windows('dc01', _step(DOMAIN_CONTROLLER, domain_name=domain),
                         _step(DIRECTORY, company=dict(shared='company',default='Pinebrook Works'),
                               employees=dict(shared='employees',default='50')), checks=['domain','directory'])
    dns = ('Use Windows Server with Desktop Experience. Reserve the controller address, '
           'choose dc01 for member DNS and supply a domain account with join rights at setup.')
    return [
        _blueprint('ad-pair', 'Active Directory', 'Domain controller & member',
                   'Create a forest, then join a member server and verify its secure channel.', dns,
                   dc, member),
        _blueprint('ad-company', 'Active Directory', 'Small business',
                   'Run a fictional company with 50 staff, five departments, team drives, an intranet and a practice desktop.',
                   dns + ' Staff accounts start disabled. Set an individual password before enabling one. '
                   'The desktop is a Windows Server member with Desktop Experience.',
                   office_dc,
                   _windows('files01', join, files, _step(SHARES), after=['dc01'], checks=['member','shares']),
                   _windows('web01', join, iis, _step(SITE), after=['dc01'], checks=['member','web']),
                   _windows('desk01', join, after=['dc01'], checks=['member'])),
        _blueprint('web-db', 'Web & data', 'Web & database',
                   'Start PostgreSQL on one Ubuntu VM and Nginx on a second.',
                   'Find the verified database hostname and IPv4 in /etc/lab-database.env on web01. '
                   'Add your own app and access policy. PostgreSQL stays local by default.',
                   database, _vm('web01', 'ubuntu', *_service('nginx'),
                                 _step('example-linux-database', hostname={'from':'db01','field':'hostname'},
                                       address={'from':'db01','field':'ipv4'}), after=['db01'], checks=['web'])),
        _blueprint('linux-practice', 'Linux', 'Ansible practice',
                   'Two Ubuntu guests with a shared tools path and a release report on each.',
                   'Try one script on both machines. Look for /opt/lab-tools and /var/tmp/lab-os-release.',
                   *[_vm(key, 'ubuntu', _step('example-linux-folder'), _step('example-linux-shell'))
                     for key in ('node01', 'node02')]),
        _blueprint('ad-office', 'Active Directory', 'Small office domain',
                   'Join a file server and an IIS server to a new domain after the controller is ready.',
                   dns + ' Configure shares, permissions and site content separately.',
                   dc, _windows('files01', join, files, after=['dc01'], checks=['member']),
                   _windows('web01', join, iis, after=['dc01'], checks=['member','web'])),
        _blueprint('ad-directory', 'Active Directory', 'Practice directory',
                   'Explore users, teams and Group Policy on a single domain controller.',
                   'Use Desktop Experience. Open Active Directory Users and Computers and expand Proxmate Practice. '
                   'Set an individual password before enabling a sample account.', office_dc),
        _blueprint('ad-guided', 'Active Directory', 'Practise a domain join',
                   'Promote the controller and put a join helper on the member’s desktop.',
                   'Reserve the controller address. Set member DNS and run Join-LabDomain.ps1 as administrator to finish the join.',
                   dc, _windows('member01', _step('example-win-join', domain=domain), after=['dc01'])),
        _blueprint('ad-mixed', 'Active Directory', 'Windows domain & Linux client',
                   'Build a domain pair and an independent Ubuntu guest with DNS tools.',
                   dns + ' Use dig on the Linux guest to test the controller. Joining Linux is a manual exercise.',
                   dc, member, _vm('client01', 'ubuntu', _step('linux-package', package='dnsutils'), after=['dc01'])),
        _blueprint('windows-web', 'Windows', 'IIS web server',
                   'Install IIS and management tools on a standalone Windows Server.',
                   'Visit the default site from the guest. Add your own site, certificate and network rules separately.',
                   _windows('iis01', iis, checks=['web'])),
        _blueprint('windows-files', 'Windows', 'File services',
                   'Install the file server role and create a folder for share exercises.',
                   'C:\\LabShare starts as a local folder. Choose sharing and access permissions yourself.',
                   _windows('files01', files, _step('example-win-folder', name='LabShare'))),
        _blueprint('windows-practice', 'Windows', 'PowerShell practice',
                   'Create a tools folder and record the Windows version in JSON.',
                   'Inspect C:\\LabTools and the lab-system.json report under ProgramData.',
                   _windows('winlab01', _step('example-win-folder', name='LabTools'), _step('example-win-report'))),
        _blueprint('mixed-web', 'Web & data', 'IIS vs Nginx',
                   'Compare the default IIS and Nginx sites on Windows and Ubuntu.',
                   'Test each default page locally first. External access depends on your network and firewall.',
                   _windows('iis01', iis, checks=['web']), web),
        _blueprint('web-pool', 'Web & data', 'Load balancing practice',
                   'Start two Nginx backends and install HAProxy on a third guest.',
                   'Add the backend addresses and listener to HAProxy after deployment, then start the service.',
                   web, _vm('web02', 'ubuntu', *_service('nginx'), checks=['web']),
                   _vm('proxy01', 'ubuntu', _step('linux-package', package='haproxy'), after=['web01', 'web02'])),
        _blueprint('sql-pair', 'Web & data', 'Compare SQL engines',
                   'Run PostgreSQL and MariaDB on separate Ubuntu guests.',
                   'Use local clients for the first connection. Create your own databases, users and grants.',
                   database, _vm('db02', 'ubuntu', *_service('mariadb-server', 'mariadb'), checks=['mariadb'])),
        _blueprint('web-small', 'Web & data', 'Small web server',
                   'One Ubuntu cloud guest with Nginx installed and started.',
                   'Serve a test page or practise a reverse proxy. Network access depends on your firewall.',
                   _vm('web01', 'ubuntu', *_service('nginx'), cores=1, memory=1024, disk=16, checks=['web'])),
        _blueprint('distro-tour', 'Linux', 'Three Linux distributions',
                   'Compare Ubuntu, Debian and Rocky Linux with the same release-report script.',
                   'Provide Debian and Rocky installers. Compare /var/tmp/lab-os-release on each guest.',
                   *[_vm(os+'01', os, _step('example-linux-shell')) for os in ('ubuntu', 'debian', 'rocky')]),
        _blueprint('linux-dev', 'Linux', 'Development sandbox',
                   'Prepare an Ubuntu workspace with Git, Python virtual environments and build tools.',
                   'Create a virtual environment in your home directory and bring your own repository.',
                   _vm('dev01', 'ubuntu', *[_step('linux-package', package=package)
                                           for package in ('git', 'python3-venv', 'build-essential')], memory=4096)),
        _blueprint('linux-dns', 'Linux', 'DNS practice',
                   'Install BIND on Debian and DNS query tools on a separate Ubuntu client.',
                   'Supply a Debian installer. Configure a test zone, then point dig at the server to check it.',
                   _vm('dns01', 'debian', _step('linux-package', package='bind9'), _step('linux-package', package='dnsutils'), checks=['dns']),
                   _vm('client01', 'ubuntu', _step('linux-package', package='dnsutils'), after=['dns01'])),
    ]
