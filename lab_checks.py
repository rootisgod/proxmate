"""Fixed, guest-local readiness checks. No operator-provided endpoints or commands."""
import re

from guest_tasks import DOMAIN_CONTROLLER, DOMAIN_MEMBER
import lab_office


CATALOG = {
    'login': ('both', 'Guest sign-in', 'Verify the saved address, guest identity and login.'),
    'web': ('both', 'Website', 'Request the local home page and expect HTTP 200.'),
    'domain': ('windows', 'Domain controller', 'Check AD DS, Netlogon, DNS records and directory shares.'),
    'member': ('windows', 'Domain membership', 'Check domain DNS discovery and the computer’s secure channel.'),
    'directory': ('windows', 'Practice directory', 'Check the five departments, groups and sample user memberships.'),
    'shares': ('windows', 'Department shares', 'Check the five SMB shares and their sample documents.'),
    'postgres': ('linux', 'PostgreSQL', 'Ask the local PostgreSQL server whether it accepts connections.'),
    'mariadb': ('linux', 'MariaDB', 'Use the local database socket to check that MariaDB responds.'),
    'dns': ('linux', 'DNS server', 'Resolve localhost through the guest’s own DNS server.'),
}


def catalog():
    return [dict(id=key,platform=p,label=name,detail=description)
            for key,(p,name,description) in CATALOG.items()]


def platform(machine):
    return 'windows' if machine['os']=='windows' else 'linux'


def working(machine):
    return machine['source']['kind']!='existing' and machine.get('settings',{}).get('purpose')!='template'


def validate(machine):
    checks = machine.get('checks', [])
    if (not isinstance(checks,list) or len(checks)>8 or not all(isinstance(k,str) for k in checks)
            or len(set(checks))!=len(checks)):
        raise ValueError('Choose up to eight distinct readiness checks per machine.')
    if checks and not working(machine):
        raise ValueError('Readiness checks require a new working VM.')
    for key in checks:
        if re.fullmatch(r'service:[a-zA-Z0-9][a-zA-Z0-9_.@-]{0,62}',key):
            continue
        if key not in CATALOG or CATALOG[key][0] not in ('both',platform(machine)):
            raise ValueError('Choose readiness checks for this guest’s operating system.')


def label(key):
    if key.startswith('service:'):
        return 'Service · '+key.split(':',1)[1]
    return CATALOG[key][1]


def hint(key):
    """A next step, not a diagnosis based on untrusted module output."""
    if key.startswith('service:'):
        return 'Check the exact service name and running state inside the guest.'
    return {
        'login':'Check the original VM, its address and the guest agent. Verify the saved login in Inventory.',
        'web':'Open http://127.0.0.1/ inside this guest. The site must return HTTP 200 without a redirect.',
        'domain':'Check the forest name, AD DS, DNS and Netlogon, then check the SYSVOL and NETLOGON shares.',
        'member':'Check the domain name, member DNS and clock, then test the computer’s secure channel.',
        'directory':'In Active Directory Users and Computers, check the five practice OUs, user counts and PM- group memberships.',
        'shares':'Check the five local SMB shares, Welcome.txt files and Change permission for each PM- group.',
        'postgres':'Check that pg_isready is installed and PostgreSQL accepts local connections on port 5432.',
        'mariadb':'Check the MariaDB service, local socket and mariadb-admin client.',
        'dns':'Check that dig is installed and the local DNS server resolves localhost to 127.0.0.1.'
    }[key]


def services(role):
    return set(role.get('services', ())) | set(role.get('checks', ()))


def reviewed(machine, selections, capture):
    """Pin known services for on-demand tests. Only explicit checks or a baseline schedule a job."""
    if not working(machine):
        return {}
    result = dict(platform=platform(machine))
    checks = machine.get('checks', [])
    if checks or capture:
        result['checks']=['login', *(key for key in checks if key != 'login')]
    installed=set()
    for step in selections:
        task=step['item']['id']
        if task in (DOMAIN_CONTROLLER,DOMAIN_MEMBER):
            result['expected_domain']=step['params']['domain_name']
            installed.add('domain' if task==DOMAIN_CONTROLLER else 'member')
        elif task==lab_office.DIRECTORY:
            installed.add('directory')
        elif task==lab_office.SHARES:
            installed.add('shares')
        elif task==lab_office.SITE or (task=='windows-feature' and step['params']['feature'].lower()=='web-server'):
            installed.add('web')
    if installed:
        result['services']=sorted(installed)
    return result


DOMAIN = r"""
$computer = Get-CimInstance Win32_ComputerSystem
if (-not $computer.PartOfDomain) { throw 'Not a domain member.' }
if ($ExpectedDomain -and $computer.Domain -ne $ExpectedDomain) { throw 'Unexpected domain.' }
$records = Resolve-DnsName -Name "_ldap._tcp.dc._msdcs.$($computer.Domain)." -Type SRV -DnsOnly -ErrorAction Stop
if (-not ($records | Where-Object Type -eq SRV)) { throw 'Domain controller DNS records unavailable.' }
"""
WINDOWS = {
    'domain': DOMAIN + r"""
if ($computer.DomainRole -lt 4) { throw 'Not a domain controller.' }
foreach ($service in 'NTDS','DNS','Netlogon') {
    if ((Get-Service -Name $service -ErrorAction Stop).Status -ne 'Running') { throw 'Service stopped.' }
}
Get-SmbShare -Name SYSVOL,NETLOGON -ErrorAction Stop | Out-Null
""",
    'member': DOMAIN + r"""
if ($computer.DomainRole -ge 4 -or -not (Test-ComputerSecureChannel -ErrorAction Stop)) { throw 'No secure channel.' }
""",
    'directory': r"""
$root = "OU=Proxmate Practice,$((Get-ADDomain -Server localhost).DistinguishedName)"
$unit = Get-ADOrganizationalUnit -Identity $root -Properties Description -Server localhost -ErrorAction Stop
if ($unit.Description -notmatch '^Proxmate practice directory v1 - (10|25|50|100) people$') { throw 'Directory not found.' }
$perTeam = [int]$Matches[1] / 5
foreach ($name in 'Finance','HR','IT','Sales','Management') {
    $base = "OU=$name,$root"
    $people = @(Get-ADUser -Filter * -SearchBase $base -Server localhost -ErrorAction Stop)
    $members = @(Get-ADGroupMember -Identity "PM-$name" -Server localhost -ErrorAction Stop)
    if ($people.Count -ne $perTeam -or $members.Count -ne $perTeam) { throw 'Unexpected department size.' }
    foreach ($person in $people) {
        if ($person.DistinguishedName -notin $members.DistinguishedName) { throw 'Incomplete membership.' }
    }
}
""",
    'shares': r"""
foreach ($name in 'Finance','HR','IT','Sales','Management') {
    $share = Get-SmbShare -Name $name -ErrorAction Stop
    if ($share.Path -ne "C:\ProxmatePractice\$name" -or
        -not (Test-Path -LiteralPath (Join-Path $share.Path 'Welcome.txt') -PathType Leaf)) { throw 'Sample share is incomplete.' }
    $access = Get-SmbShareAccess -Name $name -ErrorAction Stop
    if (-not ($access | Where-Object { $_.AccountName -like "*\PM-$name" -and $_.AccessRight -eq 'Change' -and $_.AccessControlType -eq 'Allow' })) {
        throw 'Department access missing.'
    }
}
"""
}


def steps(key, os, *, expected_domain=None):
    """Use only fixed local services. A redirect never turns a web check into a network probe."""
    if key=='login':
        return []  # The caller already verified access.
    if key=='web':
        module = 'ansible.windows.win_uri' if os=='windows' else 'ansible.builtin.uri'
        args = dict(url='http://127.0.0.1/',status_code=[200],method='GET',follow_redirects='none',use_proxy=False)
        if os=='linux':
            args.update(use_netrc=False,timeout=10)
        else:
            args['url_timeout']=10
        step = {module:args}
    elif os=='windows':
        if key.startswith('service:'):
            args = dict(script="param([string]$Service)\n$Ansible.Changed=$false\n"
                               "if ((Get-Service -Name $Service -ErrorAction Stop).Status -ne 'Running') { throw 'Service stopped.' }",
                        parameters=dict(Service=key.split(':',1)[1]))
        elif key in ('domain','member'):
            args = dict(script="param([string]$ExpectedDomain)\n$ErrorActionPreference='Stop'\n$Ansible.Changed=$false\n"+WINDOWS[key],
                        parameters=dict(ExpectedDomain=expected_domain or ''))
        else:
            args = dict(script="$ErrorActionPreference='Stop'\n$Ansible.Changed=$false\n"+WINDOWS[key])
        step = {'ansible.windows.win_powershell':args}
    else:
        commands = {
            'postgres':['pg_isready','-h','127.0.0.1','-p','5432','-t','5'],
            'mariadb':['mariadb-admin','--no-defaults','--protocol=socket','ping'],
            'dns':['dig','+time=3','+tries=1','+short','@127.0.0.1','localhost.','A']
        }
        argv=['systemctl','is-active','--quiet','--',key.split(':',1)[1]] if key.startswith('service:') else commands[key]
        step={'ansible.builtin.command':dict(argv=argv)}
        if key=='dns':
            step.update(register='pm_dns',failed_when="pm_dns.rc != 0 or '127.0.0.1' not in pm_dns.stdout_lines")
    return [dict(step, name=label(key),changed_when=False,register=step.get('register','pm_probe'),
                 until=step.get('register','pm_probe')+' is succeeded',retries=2,delay=5)]
