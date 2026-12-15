# Local doubles only. Executed in a disposable test directory with synthetic PS1 files.
$ErrorActionPreference = 'Stop'
$Ansible = @{}
$computer = @{ Name='dc01'; Domain='lab.example.test'; DomainRole=5; PartOfDomain=$true }
function Get-CimInstance($ClassName) {
    if ($ClassName -eq 'Win32_TSGeneralSetting') { return @{UserAuthenticationRequired=$db.nla} }
    $computer
}
function Get-NetTCPConnection { [pscustomobject]@{LocalPort=3389} }
function Test-ComputerSecureChannel { $true }
function Resolve-DnsName($Name) {
    if ($Name -eq 'dc01.lab.example.test.') { return [pscustomobject]@{ Type='A'; IPAddress='192.0.2.10' } }
    if ($Name -ne '_ldap._tcp.dc._msdcs.lab.example.test.') { throw 'Unexpected DNS lookup' }
    [pscustomobject]@{ Type='SRV'; NameTarget='dc01.lab.example.test.' }
}
function Get-Service { [pscustomobject]@{ Status='Running' } }
function Import-Module {}
function Get-ADDomain { @{ DNSRoot=$computer.Domain; Forest=$computer.Domain; DistinguishedName='DC=lab,DC=example,DC=test' } }
function Get-ADObject($LDAPFilter) { $db.entries[$LDAPFilter.Split('=')[1].TrimEnd(')')] }
function Get-ADOrganizationalUnit($Identity, $Filter, $SearchBase) {
    if ($Filter) { $Identity = 'OU=' + $Filter.Split("'")[1] + ',' + $SearchBase }
    $db.units[$Identity]
}
function New-ADOrganizationalUnit($Name, $Path, $Description, $ProtectedFromAccidentalDeletion) {
    if ($ProtectedFromAccidentalDeletion -ne $true) { throw 'Unprotected practice OU' }
    $id = "OU=$Name,$Path"
    $db.units.Add($id, @{ Description=$Description; DistinguishedName=$id })
}
function New-ADGroup($Name, $Path, $SamAccountName, $Description, $GroupScope, $GroupCategory) {
    if ($GroupScope -ne 'Global' -or $GroupCategory -ne 'Security') { throw 'Wrong group type' }
    $db.entries.Add($SamAccountName,@{ Description=$Description; ObjectClass='group'; DistinguishedName="CN=$Name,$Path"; member=@() })
}
function New-ADUser($Name, $Path, $SamAccountName, $Enabled, $HomeDirectory, $HomeDrive, $Description, $Company, $Department, $UserPrincipalName) {
    if ($Enabled -ne $false -or $Company -ne 'Day & Night' -or $SamAccountName.Length -gt 20 -or
        $UserPrincipalName -ne "$SamAccountName@lab.example.test" -or $Path -notlike "OU=$Department,*") { throw 'Invalid employee' }
    if ($setup.FilesHost) {
        if ($HomeDrive -ne 'H:' -or $HomeDirectory -ne "\\store.lab.example.test\$Department") { throw 'Unexpected drive' }
    } elseif ($HomeDirectory -or $HomeDrive) { throw 'Mapped a missing share' }
    $db.entries.Add($SamAccountName,@{ Description=$Description; ObjectClass='user'; DistinguishedName="CN=$Name,$Path"; Path=$Path
        Company=$Company; Department=$Department; HomeDirectory=$HomeDirectory; HomeDrive=$HomeDrive })
}
function Get-ADUser($SearchBase,$Identity) {
    if ($Identity) {
        $user=$db.entries[$Identity]
        $user.MemberOf=@($db.entries.Values | Where-Object { $_.member -contains $user.DistinguishedName } | ForEach-Object { $_.DistinguishedName })
        return $user
    }
    $db.entries.Values | Where-Object Path -eq $SearchBase
}
function Get-ADGroup($Identity) { $db.entries[$Identity] }
function Add-ADGroupMember($Identity, $Members) {
    foreach ($sam in $Members) { $Identity.member += $db.entries[$sam].DistinguishedName }
}
function Get-ADGroupMember($Identity) {
    foreach ($member in $db.entries[$Identity].member) { [PSCustomObject]@{ DistinguishedName=$member } }
}
function Get-GPO { $db.gpo }
function New-GPO($Name,$Comment) {
    if ($db.gpo) { throw 'Repeated policy' }
    $db.gpo = [pscustomobject]@{ DisplayName=$Name; Id=[guid]::NewGuid(); Description=$Comment }
    $db.gpo
}
function Get-GPInheritance { @{ GpoLinks=$db.links } }
function Get-GPRegistryValue($ValueName) { @{Value=$db.policy[$ValueName]} }
function Set-GPRegistryValue($Guid, $Key, $ValueName, $Value) {
    if ($Guid -ne $db.gpo.Id -or $Key -notlike 'HKCU\Software\Policies\*') { throw 'Wrong policy' }
    $db.policy.Add($ValueName,$Value)
}
function New-GPLink($Guid,$Target) {
    if ($Target -notlike 'OU=Proxmate Practice,DC=*') { throw 'Policy outside the lab OU' }
    $db.links = [pscustomobject]@{ GpoId=$Guid; Enabled=$true }
}
function Assert-Fails([scriptblock]$Action, [string]$Text) {
    try { & $Action } catch { if ($_.Exception.Message -like "*$Text*") { return }; throw }
    throw "Expected failure $Text"
}
$common = @{ Company='Day & Night'; DomainName=$computer.Domain; ComputerName=$computer.Name }
foreach ($count in 10,25,50,100) {
    $db = @{ entries=@{}; units=@{}; policy=@{} }
    $setup = @{ Employees=$count; FilesHost='store' }
    if ($count -eq 10) { $setup.FilesHost = '' }
    & .\windows-practice-directory.ps1 @common @setup
    if (-not $Ansible.Changed -or $db.units.Count -ne 6 -or $db.entries.Count -ne ($count+5) -or
        $db.policy.ScreenSaveTimeOut -ne '600' -or -not $db.links) { throw 'Incomplete practice directory' }
    & .\directory.ps1
    & .\test-employee.ps1 -Domain $computer.Domain -Company $common.Company -Files $setup.FilesHost
    Assert-Fails { & .\test-employee.ps1 -Domain $computer.Domain -Company $common.Company -Files 'wrong' } 'Home drive'
    & .\test-policy.ps1 -Domain $computer.Domain
    $db.links.Enabled=$false
    Assert-Fails { & .\test-policy.ps1 -Domain $computer.Domain } 'Missing policy link'
    $db.links.Enabled=$true
    & .\windows-practice-directory.ps1 @common @setup
    if ($Ansible.Changed) { throw 'Unexpected repeat change' }
    $db.entries['PM-HR'].Description = 'unrelated'
    Assert-Fails { & .\windows-practice-directory.ps1 @common @setup } 'Conflicting directory'
    $db.units.Values | ForEach-Object { $_.Description = 'unrelated' }
    Assert-Fails { & .\windows-practice-directory.ps1 @common @setup } 'Conflicting practice OU'
}
function Get-SmbShare($Name) {
    if ($Name -contains 'SYSVOL' -and $Name -contains 'NETLOGON') { return }
    if ($Name) { $db.smb[$Name] } else { $db.smb.Values }
}
function Get-SmbShareAccess($Name) {
    [PSCustomObject]@{ AccountName=$db.smb[$Name].User; AccessRight='Change'; AccessControlType='Allow' }
}
function New-SmbShare($Name,$Path,$Description,$FullAccess,$ChangeAccess,$FolderEnumerationMode) {
    if ($ChangeAccess -ne "LAB\PM-$Name" -or -not $FullAccess -or $FolderEnumerationMode -ne 'AccessBased') { throw 'Wrong SMB permissions' }
    $db.smb.Add($Name,[PSCustomObject]@{Name=$Name;Path=$Path;Description=$Description;User=$ChangeAccess})
}
function Get-TestSid($Team) {
    if ($Team -eq 'HR') { return 'S-1-5-12' }
    'S-1-5-11'
}
function Get-Acl($LiteralPath) { $db.acls[$LiteralPath] }
function New-TestFolder($Path,$Acl) {
    $db.acls[$Path]=$Acl
    $rules = $Acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
    $expected = if ($Path -eq (Join-Path $PWD team)) { 2 } else { 3 }
    if (-not $Acl.AreAccessRulesProtected -or $rules.Count -ne $expected) { throw 'Unexpected ACL' }
    $expectedSid=Get-TestSid (Split-Path $Path -Leaf)
    if ($expected -eq 3 -and -not ($rules | Where-Object { $_.FileSystemRights.HasFlag([Security.AccessControl.FileSystemRights]::Modify) -and $_.IdentityReference.Value -eq $expectedSid })) {
        throw 'Team permission missing'
    }
    [IO.Directory]::CreateDirectory($Path)
}
Assert-Fails { & .\windows-practice-shares.ps1 @common } 'membership'
& .\domain.ps1 -ExpectedDomain 'lab.example.test'
Assert-Fails { & .\domain.ps1 -ExpectedDomain 'another.test' } 'Unexpected domain'
Assert-Fails { & .\member.ps1 -ExpectedDomain 'lab.example.test' } 'secure channel'
$common.ComputerName = 'store'
$computer.Name = 'store'
$computer.DomainRole = 3
$pathTest = @{ Domain=$computer.Domain; Fqdn="dc01.$($computer.Domain)"; Address='192.0.2.10' }
& .\test-domain-path.ps1 @pathTest
$db.nla=$true
& .\test-desktop.ps1
$db.nla=$false
Assert-Fails { & .\test-desktop.ps1 } 'desktop listener'
function New-TestClient {
    $client=[pscustomobject]@{Connected=$true}
    $client | Add-Member ScriptMethod ConnectAsync {
        param($ip,$port)
        if ($ip.ToString() -ne '192.0.2.10' -or $port -ne 445) { throw 'Wrong SMB endpoint' }
        [Threading.Tasks.Task]::CompletedTask
    }
    $client | Add-Member ScriptMethod Dispose {}
    return $client
}
& .\test-file-path.ps1 @pathTest
$pathTest.Address='192.0.2.11'
Assert-Fails { & .\test-file-path.ps1 @pathTest } 'DNS answer'
$pathTest.Address='192.0.2.10'
& .\member.ps1 -ExpectedDomain 'lab.example.test'
Assert-Fails { & .\member.ps1 -ExpectedDomain 'another.test' } 'Unexpected domain'
Assert-Fails { & .\domain.ps1 -ExpectedDomain 'lab.example.test' } 'controller'
$db.smb = @{}
$db.acls = @{}
& .\windows-practice-shares.ps1 @common
if ($db.smb.Count -ne 5 -or -not $Ansible.Changed) { throw 'Missing practice shares' }
& .\shares.ps1
& .\test-permissions.ps1 -Domain $computer.Domain
$db.smb.Finance.User='LAB\PM-HR'
Assert-Fails { & .\test-permissions.ps1 -Domain $computer.Domain } 'share access'
$db.smb.Finance.User='LAB\PM-Finance'
& .\windows-practice-shares.ps1 @common
if ($Ansible.Changed) { throw 'Unexpected repeat change to shares' }
$db.smb.HR.Description = 'unrelated'
Assert-Fails { & .\windows-practice-shares.ps1 @common } 'share name'
New-Item -ItemType Directory -Path .\inetpub\wwwroot | Out-Null
& .\windows-practice-intranet.ps1 @common
if (-not $Ansible.Changed -or (Get-Content -Raw .\inetpub\wwwroot\index.html) -notlike '*Day &amp; Night*') { throw 'Intranet missing' }
function New-TestRequest($Url) {
    if ($Url -ne 'http://192.0.2.10/') { throw 'Unexpected website' }
    $request=[pscustomobject]@{Host='';AllowAutoRedirect=$true;UseDefaultCredentials=$true;Proxy='auto';Timeout=0;ReadWriteTimeout=0}
    $request | Add-Member ScriptMethod GetResponse {
        if ($this.AllowAutoRedirect -or $this.Proxy -or $this.UseDefaultCredentials -or $this.Host -ne $pathTest.Fqdn) { throw 'Unsafe request' }
        $response=[pscustomobject]@{StatusCode=200}
        $response | Add-Member ScriptMethod GetResponseStream {
            [IO.File]::OpenRead((Resolve-Path .\inetpub\wwwroot\index.html).Path)
        }
        $response | Add-Member ScriptMethod Dispose {}
        $response
    }
    $request
}
& .\test-page.ps1 @pathTest -Company $common.Company
Assert-Fails { & .\test-page.ps1 @pathTest -Company 'Wrong' } 'Wrong company page'
& .\windows-practice-intranet.ps1 @common
if ($Ansible.Changed) { throw 'Unexpected repeat change to intranet' }
Set-Content -LiteralPath .\inetpub\wwwroot\index.html -Value 'unrelated'
Assert-Fails { & .\windows-practice-intranet.ps1 @common } 'existing IIS'
