# Local doubles only. Executed in a disposable test directory with synthetic PS1 files.
$ErrorActionPreference = 'Stop'
$Ansible = @{}
$computer = @{ Name='dc01'; Domain='lab.example.test'; DomainRole=5; PartOfDomain=$true }
function Get-CimInstance { $computer }
function Test-ComputerSecureChannel { $true }
function Resolve-DnsName($Name) {
    if ($Name -ne '_ldap._tcp.dc._msdcs.lab.example.test.') { throw 'Unexpected DNS lookup' }
    [pscustomobject]@{ Type='SRV' }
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
    $db.entries.Add($SamAccountName,@{ Description=$Description; ObjectClass='user'; DistinguishedName="CN=$Name,$Path"; Path=$Path })
}
function Get-ADUser($SearchBase) { $db.entries.Values | Where-Object Path -eq $SearchBase }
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
function Set-GPRegistryValue($Guid, $Key, $ValueName, $Value) {
    if ($Guid -ne $db.gpo.Id -or $Key -notlike 'HKCU\Software\Policies\*') { throw 'Wrong policy' }
    $db.policy.Add($ValueName,$Value)
}
function New-GPLink($Guid,$Target) {
    if ($Target -notlike 'OU=Proxmate Practice,DC=*') { throw 'Policy outside the lab OU' }
    $db.links = [pscustomobject]@{ GpoId=$Guid }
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
function New-TestFolder($Path,$Acl) {
    $rules = $Acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
    $expected = if ($Path -eq (Join-Path $PWD team)) { 2 } else { 3 }
    if (-not $Acl.AreAccessRulesProtected -or $rules.Count -ne $expected) { throw 'Unexpected ACL' }
    if ($expected -eq 3 -and -not ($rules | Where-Object { $_.FileSystemRights.HasFlag([Security.AccessControl.FileSystemRights]::Modify) -and $_.IdentityReference.Value -eq 'S-1-5-11' })) {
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
& .\member.ps1 -ExpectedDomain 'lab.example.test'
Assert-Fails { & .\member.ps1 -ExpectedDomain 'another.test' } 'Unexpected domain'
Assert-Fails { & .\domain.ps1 -ExpectedDomain 'lab.example.test' } 'controller'
$db.smb = @{}
& .\windows-practice-shares.ps1 @common
if ($db.smb.Count -ne 5 -or -not $Ansible.Changed) { throw 'Missing practice shares' }
& .\shares.ps1
& .\windows-practice-shares.ps1 @common
if ($Ansible.Changed) { throw 'Unexpected repeat change to shares' }
$db.smb.HR.Description = 'unrelated'
Assert-Fails { & .\windows-practice-shares.ps1 @common } 'share name'
New-Item -ItemType Directory -Path .\inetpub\wwwroot | Out-Null
& .\windows-practice-intranet.ps1 @common
if (-not $Ansible.Changed -or (Get-Content -Raw .\inetpub\wwwroot\index.html) -notlike '*Day &amp; Night*') { throw 'Intranet missing' }
& .\windows-practice-intranet.ps1 @common
if ($Ansible.Changed) { throw 'Unexpected repeat change to intranet' }
Set-Content -LiteralPath .\inetpub\wwwroot\index.html -Value 'unrelated'
Assert-Fails { & .\windows-practice-intranet.ps1 @common } 'existing IIS'
