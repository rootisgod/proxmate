"""Fixed end-to-end tests. Only approved peers in this deployment can be destinations."""
import ipaddress
import re
import time

from werkzeug.exceptions import Conflict

import guest_tasks
import lab_checks
import lab_membership
import management
import operations


TESTS={
    'domain':('Controller services and DNS','Check the domain, DNS, Netlogon, SYSVOL and NETLOGON shares.'),
    'member':('Domain trust','Check the member DNS settings and secure channel.'),
    'login':('Guest sign-in','Check the machine address, guest agent and saved login in Inventory.'),
    'domain-path':('Find and trust the controller','Check the member’s DNS server, the controller’s A and SRV records and both clocks.'),
    'page':('Open the website','Check the website address and firewall. The home page must return HTTP 200 without a redirect.'),
    'intranet':('Read the company intranet','Check DNS and port 80 from the member. IIS must serve the reviewed company page.'),
    'file-path':('Reach the file service','Check the file server’s DNS record, SMB service and File and Printer Sharing firewall rules.'),
    'employee':('Finance account and team membership','Check Amelia Bennett’s practice OU, Finance group and home drive. She does not need to be enabled.'),
    'policy':('Screen saver policy linked','Check that the practice GPO is enabled and linked to the Proxmate Practice OU.'),
    'permissions':('Finance and HR permissions','Check SMB and NTFS team rights on the Finance and HR folders. Verify effective access with an ordinary user.'),
    'desktop':('Remote Desktop listener','Check Remote Desktop, NLA and the RDP listener. Use the console if Windows is still starting.'),
}


def targets(run):
    return [{k:m[k] for k in ('key','name','node','vmid','job_id','checks','services','expected_domain','platform','rdp','practice_role','address')
             if k in m} for m in run['machines'] if m['mode']=='create' and m.get('platform') in ('windows','linux')]


def scenarios(roles,practice):
    result=[]
    def test(key,source,destination=None):
        result.append(dict(key=source['key'],check=key,label=TESTS[key][0],
                           **({'peer':destination['key']} if destination else {})))
    def has(role,check):
        return check in lab_checks.services(role)
    def member(source,dest):
        return (has(source,'member') and source.get('expected_domain')
                and source['expected_domain']==dest.get('expected_domain'))
    def client_for(dest):
        peers=[m for m in roles if m is not dest]
        def priority(m):
            return (not member(m,dest),has(m,'web') or has(m,'shares'),has(m,'domain'))
        return min(peers,key=priority,default=None)
    for role in roles:
        test('login',role)
    for role in roles:
        if role.get('rdp') and role['platform']=='windows':
            test('desktop',role)
        if has(role,'domain'):
            test('domain',role)
        if has(role,'member'):
            controllers=[m for m in roles if has(m,'domain') and member(role,m)]
            if len(controllers)==1:
                test('domain-path',role,controllers[0])
            else:
                test('member',role)
        if has(role,'directory') and practice and practice['controller']==role['key']:
            test('employee',role)
            test('policy',role)
        peer=client_for(role)
        if has(role,'web'):
            branded=practice and member(peer or {},role) and role.get('practice_role')=='site'
            if peer:
                test('intranet' if branded else 'page',peer,role)
            else:
                test('page',role)
        if has(role,'shares'):
            if peer and member(peer,role):
                test('file-path',peer,role)
            if practice and practice['files']==role['name']:
                test('permissions',role)
    return result


RESOLVE=r"""
if ($Fqdn) {
    $ips = @(Resolve-DnsName -Name "$Fqdn." -Type A -DnsOnly |
             Where-Object Type -eq A | Select-Object -ExpandProperty IPAddress -Unique)
    if ($ips.Count -ne 1 -or $ips[0] -ne $Address) { throw 'Unexpected DNS answer' }
}
"""
WINDOWS={
    'domain-path':RESOLVE+r"""
$machine = Get-CimInstance Win32_ComputerSystem
if (!$machine.PartOfDomain -or $machine.Domain -ne $Domain -or $machine.DomainRole -ge 4) { throw 'Wrong domain' }
$records = Resolve-DnsName -Name "_ldap._tcp.dc._msdcs.$Domain." -Type SRV -DnsOnly
if (!($records | Where-Object { $_.Type -eq 'SRV' -and $_.NameTarget.TrimEnd('.') -eq $Fqdn })) { throw 'Controller not advertised' }
if (!(Test-ComputerSecureChannel -Server $Fqdn)) { throw 'No trust' }
""",
    'page':RESOLVE+r"""
$request = [Net.HttpWebRequest]::Create("http://$Address/")
if ($Fqdn) { $request.Host = $Fqdn }
$request.AllowAutoRedirect = $false
$request.UseDefaultCredentials = $false
$request.Proxy = $null
$request.Timeout = 10000
$request.ReadWriteTimeout = 10000
$response = $request.GetResponse()
try {
    if ([int]$response.StatusCode -ne 200) { throw 'Unexpected response' }
    if ($Company) {
        $reader = [IO.StreamReader]::new($response.GetResponseStream())
        try {
            $buffer = [char[]]::new(8192)
            $read = $reader.ReadBlock($buffer,0,$buffer.Length)
        } finally { $reader.Dispose() }
        $html = [string]::new($buffer,0,$read)
        $name = [Net.WebUtility]::HtmlEncode($Company)
        if (!$html.Contains("<title>$name | Staff intranet</title>") -or !$html.Contains($Domain)) { throw 'Wrong company page' }
    }
} finally { $response.Dispose() }
""",
    'file-path':RESOLVE+r"""
$socket = [Net.Sockets.TcpClient]::new()
try {
    if (!$socket.ConnectAsync([Net.IPAddress]::Parse($Address),445).Wait(5000) -or !$socket.Connected) { throw 'SMB unavailable' }
} finally { $socket.Dispose() }
""",
    'employee':r"""
Import-Module ActiveDirectory
$ad = Get-ADDomain -Server localhost
if ($ad.DNSRoot -ne $Domain) { throw 'Wrong company forest' }
$user = Get-ADUser -Identity 'amelia.bennett' -Properties Department,Company,MemberOf,HomeDrive,HomeDirectory -Server localhost
$root = "OU=Proxmate Practice,$($ad.DistinguishedName)"
if ($user.Department -ne 'Finance' -or $user.Company -ne $Company -or
    $user.DistinguishedName -ne "CN=Amelia Bennett,OU=Finance,$root" -or
    "CN=PM-Finance,OU=Finance,$root" -notin $user.MemberOf -or "CN=PM-HR,OU=HR,$root" -in $user.MemberOf) {
    throw 'Check the practice account and team assignments'
}
if ($Files -and ($user.HomeDrive -ne 'H:' -or $user.HomeDirectory -ne "\\$Files.$Domain\Finance")) { throw 'Home drive mismatch' }
""",
    'policy':r"""
Import-Module GroupPolicy
$ad = Get-ADDomain -Server localhost
if ($ad.DNSRoot -ne $Domain) { throw 'Wrong company forest' }
$root = "OU=Proxmate Practice,$($ad.DistinguishedName)"
$gpo = Get-GPO -Name 'Proxmate Practice - Screen saver' -Domain $Domain
$links = (Get-GPInheritance -Target $root -Domain $Domain).GpoLinks
if ($gpo.GpoStatus -in 'AllSettingsDisabled','UserSettingsDisabled' -or
    !($links | Where-Object { $_.GpoId -eq $gpo.Id -and $_.Enabled -eq $true })) { throw 'Missing policy link' }
$key = 'HKCU\Software\Policies\Microsoft\Windows\Control Panel\Desktop'
if ((Get-GPRegistryValue -Guid $gpo.Id -Key $key -ValueName 'ScreenSaveActive' -Domain $Domain).Value -ne '1') { throw 'Policy inactive' }
""",
    'permissions':r"""
foreach ($team in 'Finance','HR') {
    $folder = "C:\ProxmatePractice\$team"
    $share = Get-SmbShare -Name $team
    if ($share.Path -ne $folder -or $share.Description -ne 'Proxmate practice shares v1') { throw 'Check share path' }
    $group = [Security.Principal.NTAccount]::new($Domain,"PM-$team").Translate([Security.Principal.SecurityIdentifier]).Value
    $aces = @(Get-SmbShareAccess -Name $team)
    $teamShare = $false
    foreach ($ace in $aces) {
        $id = [Security.Principal.NTAccount]::new($ace.AccountName).Translate([Security.Principal.SecurityIdentifier]).Value
        if ($ace.AccessControlType -ne 'Allow' -or $id -notin $group,'S-1-5-32-544') { throw 'Review share access' }
        if ($id -eq $group -and $ace.AccessRight -eq 'Change') { $teamShare = $true }
    }
    $teamFolder = $false
    $acl = Get-Acl -LiteralPath $folder
    foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        $id = $rule.IdentityReference.Value
        if ($rule.AccessControlType -ne 'Allow' -or $id -notin $group,'S-1-5-32-544','S-1-5-18') { throw 'Review folder access' }
        $modify = [Security.AccessControl.FileSystemRights]::Modify
        if ($id -eq $group -and ($rule.FileSystemRights -band $modify) -eq $modify) { $teamFolder = $true }
    }
    if (!$teamFolder -or !$teamShare -or !(Test-Path -LiteralPath "$folder\Welcome.txt" -PathType Leaf)) { throw 'Team access missing' }
}
""",
    'desktop':r"""
if ((Get-Service TermService).Status -ne 'Running') { throw 'Desktop service stopped' }
$settings = Get-CimInstance -Namespace root\cimv2\TerminalServices -ClassName Win32_TSGeneralSetting -Filter "TerminalName='RDP-tcp'"
if (!$settings.UserAuthenticationRequired -or !(Get-NetTCPConnection -State Listen -LocalPort 3389)) { throw 'Check desktop listener and NLA' }
"""
}


def steps(case,source,dest,host,practice):
    key=case['check']
    address=str(ipaddress.IPv4Address(host))
    if key in ('member','domain'):
        return lab_checks.steps(key,'windows',expected_domain=source.get('expected_domain'))
    if key=='page' and source['platform']=='linux':
        step,=lab_checks.steps('web','linux')
        step['ansible.builtin.uri']['url']='http://'+address+'/'
        step['name']=case['label']
        return [step]
    if source['platform']!='windows':
        raise Conflict('Check the original client platform.')
    domain=source.get('expected_domain','')
    if key in ('employee','policy','permissions'):
        domain=practice['domain']
    fqdn=''
    if case.get('peer') and domain and domain==dest.get('expected_domain'):
        fqdn=dest['name']+'.'+domain
        if not re.fullmatch(r'[A-Za-z0-9.-]{1,253}',fqdn):
            raise Conflict('Check the original machine name and domain.')
    if key in ('domain-path','file-path','intranet') and not fqdn:
        raise Conflict('Use a client and service in the same reviewed domain.')
    params=dict(Address=address,Fqdn=fqdn,Domain=domain,
                Company=practice['company'] if key in ('intranet','employee') else '',
                Files=practice['files'] if key=='employee' else '')
    script=("param([string]$Address,[string]$Fqdn,[string]$Domain,[string]$Company,[string]$Files)\n"
            "$ErrorActionPreference='Stop'\n$Ansible.Changed=$false\n"+WINDOWS['page' if key=='intranet' else key])
    return [{'name':case['label'],'changed_when':False,
             'ansible.windows.win_powershell':dict(script=script,parameters=params)}]

def execute(manager,run,plan,job_id,log,resolve):
    roles={r['key']:dict(r,mode='create') for r in plan['targets']}
    identities=lab_membership.recorded_identities(manager,run,roles.values())
    practice=plan.get('practice')
    if plan['scenarios']!=scenarios(plan['targets'],practice):
        raise Conflict('The available tests changed. Review the deployment again.')
    report=dict(id=job_id,run_id=run['id'],server_id=run['server_id'],results=[])
    with operations.proxmox_session() as client:
        def current(key):
            pin,binding,credential=resolve(manager,client,roles[key],identities.get(key),initial=False,address=True)
            if plan['pins'][key]!=pin:
                raise Conflict('Machine, address or login changed.')
            return binding,credential

        verified={}
        for case in plan['scenarios']:
            key=case['key']
            peer=case.get('peer',key)
            test=case['check']
            label=key+(' → '+peer if key!=peer else '')+' · '+case['label']
            status='skipped'
            if test=='login' or key in verified and peer in verified:
                try:
                    binding,credential=current(key)
                    if test=='login':
                        target=dict(roles[key],identity=plan['pins'][key]['identity'])
                        connection=management.verify_guest_access(client,target,binding,credential,lambda _:None,lab_existing=True)
                        current(key)
                        verified[key]=connection
                    else:
                        if peer!=key:
                            current(peer)
                        tasks=steps(case,roles[key],roles[peer],plan['pins'][peer]['address'],practice)
                        guest_tasks.run_guest(verified[key],credential,tasks,lambda _:None)
                        current(key)
                        if peer!=key:
                            current(peer)
                    status='passed'
                except Exception:
                    # Guest output can include secrets. Only publish the fixed outcome and next step.
                    status='failed'
            result=dict(case,status=status)
            if status=='failed':
                result['hint']=TESTS[test][1]
            elif status=='skipped':
                result['hint']='Verify both machines and their logins first.'
            report['results'].append(result)
            manager.put('lab-reports',dict(report,checked_at=time.time()))
            log(label+' · '+status)
    if any(r['status']!='passed' for r in report['results']):
        raise RuntimeError('Some lab tests need attention. Check the affected machines and try again.')
