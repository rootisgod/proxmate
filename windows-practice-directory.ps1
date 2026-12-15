param(
    [string]$Company, [string]$DomainName, [string]$ComputerName,
    [ValidateSet(10,25,50,100)][int]$Employees, [string]$FilesHost
)
$ErrorActionPreference = 'Stop'
$Ansible.Changed = $false
$machine = Get-CimInstance Win32_ComputerSystem
if ($machine.Name -ne $ComputerName -or $machine.DomainRole -lt 4 -or $machine.Domain -ne $DomainName) {
    throw 'This is not the reviewed practice controller.'
}
Import-Module ActiveDirectory
Import-Module GroupPolicy
$domain = Get-ADDomain -Server localhost
if ($domain.DNSRoot -ne $DomainName -or $domain.Forest -ne $DomainName) { throw 'Check the practice forest.' }
$dn = $domain.DistinguishedName
$root = "OU=Proxmate Practice,$dn"
$marker = "Proxmate practice directory v1 - $Employees people"
$departments = 'Finance','HR','IT','Sales','Management'
$titles = 'Accounts analyst','People adviser','Support engineer','Account manager','Project lead',
          'Payroll officer','Recruiter','Systems engineer','Sales coordinator','Operations lead',
          'Finance manager','Training adviser','Service desk analyst','Sales manager','Programme manager'
$first = 'Amelia','Idris','Priya','Owen','Amir','Alice','Theo','Mai','Luca','Zara',
         'Max','Lina','Sofia','Ada','Evan','Ivy','Leo','Maya','Jonah','Isla',
         'Emma','Ravi','Hazel','Ben','Layla','Nathan','Chloe','Jamal','Isabel','David',
         'Fatima','Elliot','Carla','Sam','Grace','Aiden','Hana','Patrick','Aisha','Callum',
         'William','Jade','Dylan','Holly','Ari','Zoe','Oscar','Rosa','Adam','Lucy'
$last = 'Bennett','Shah','Morgan','Ellis','Tan','Evans','Lowe','Diaz','Fisher','Park',
        'Khan','Nolan','Reed','Jones','Clarke','Grant','Byrne','Shaw','Bell','Wong'
$users = for ($i = 0; $i -lt $Employees; $i++) {
    $team = $departments[$i % 5]
    $given = $first[$i % $first.Count]
    $family = $last[($i * 7 + [math]::Floor($i / $first.Count)) % $last.Count]
    $person = @{
        Name = "$given $family"; DisplayName = "$given $family"; GivenName = $given; Surname = $family
        SamAccountName = "$given.$family".ToLowerInvariant(); Path = "OU=$team,$root"
        Description = $marker; Department = $team; Title = $titles[$i % $titles.Count]; Company = $Company
        Enabled = $false; Server = 'localhost'
    }
    $person.UserPrincipalName = "$($person.SamAccountName)@$DomainName"
    $person.EmailAddress = $person.UserPrincipalName
    if ($FilesHost) {
        $person.HomeDrive = 'H:'
        $person.HomeDirectory = "\\$FilesHost.$DomainName\$team"
    }
    $person
}

# Preflight the entire set before adding any objects. A retry may resume only our own names.
$units = @(@{ Name='Proxmate Practice'; Path=$dn })
foreach ($team in $departments) { $units += @{ Name=$team; Path=$root } }
$present = @{}
foreach ($unit in $units) {
    if ($unit.Path -eq $root -and -not $present[$root]) { continue }
    $existing = Get-ADOrganizationalUnit -Filter "Name -eq '$($unit.Name)'" -SearchScope OneLevel -SearchBase $unit.Path -Properties Description -Server localhost
    if ($existing) {
        if ($existing.Description -ne $marker) { throw 'Conflicting practice OU.' }
        $present[$existing.DistinguishedName] = $true
    }
}
$groups = foreach ($team in $departments) {
    @{ Name="PM-$team"; SamAccountName="PM-$team"; Path="OU=$team,$root"; Description=$marker; Server='localhost' }
}
foreach ($entry in ($groups + $users)) {
    $sam = $entry.SamAccountName
    $existing = Get-ADObject -LDAPFilter "(sAMAccountName=$sam)" -Properties Description,adminCount -Server localhost
    if (-not $existing) { continue }
    $class = if ($entry.ContainsKey('Department')) { 'user' } else { 'group' }
    if ($existing.ObjectClass -ne $class -or $existing.Description -ne $marker -or $existing.adminCount -eq 1 -or
        $existing.DistinguishedName -ne "CN=$($entry.Name),$($entry.Path)") { throw "Conflicting directory entry $sam." }
    $present[$sam] = $true
}
$policy = 'Proxmate Practice - Screen saver'
$dc = "$ComputerName.$DomainName"
$gpo = Get-GPO -All -Domain $DomainName -Server $dc | Where-Object DisplayName -eq $policy
if ($gpo -and $gpo.Description -ne $marker) { throw 'Conflicting practice policy.' }

foreach ($unit in $units) {
    if (-not $present["OU=$($unit.Name),$($unit.Path)"]) {
        New-ADOrganizationalUnit @unit -Description $marker -Server localhost -ProtectedFromAccidentalDeletion $true
        $Ansible.Changed = $true
    }
}
foreach ($group in $groups) {
    if (-not $present[$group.SamAccountName]) {
        New-ADGroup @group -GroupScope Global -GroupCategory Security
        $Ansible.Changed = $true
    }
}
foreach ($person in $users) {
    if (-not $present[$person.SamAccountName]) {
        New-ADUser @person
        $Ansible.Changed = $true
    }
}
foreach ($team in $departments) {
    $group = Get-ADGroup -Identity "PM-$team" -Properties member -Server localhost
    $missing = @(foreach ($person in $users) {
        if ($person.Department -eq $team -and "CN=$($person.Name),$($person.Path)" -notin $group.member) {
            $person.SamAccountName
        }
    })
    if ($missing.Count) {
        Add-ADGroupMember -Identity $group -Members $missing -Server localhost
        $Ansible.Changed = $true
    }
}
if (-not $gpo) {
    $gpo = New-GPO -Name $policy -Comment $marker -Domain $DomainName -Server $dc
    $Ansible.Changed = $true
}
$links = (Get-GPInheritance -Target $root -Domain $DomainName -Server $dc).GpoLinks
if ($gpo.Id -notin $links.GpoId) {
    $key = 'HKCU\Software\Policies\Microsoft\Windows\Control Panel\Desktop'
    Set-GPRegistryValue -Guid $gpo.Id -Key $key -ValueName ScreenSaveActive -Type String -Value '1' -Domain $DomainName -Server $dc | Out-Null
    Set-GPRegistryValue -Guid $gpo.Id -Key $key -ValueName ScreenSaveTimeOut -Type String -Value '600' -Domain $DomainName -Server $dc | Out-Null
    New-GPLink -Guid $gpo.Id -Target $root -Domain $DomainName -Server $dc | Out-Null
    $Ansible.Changed = $true
}
