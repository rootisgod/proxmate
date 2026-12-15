param([string]$Company, [string]$DomainName, [string]$ComputerName)
$ErrorActionPreference = 'Stop'
$Ansible.Changed = $false
$machine = Get-CimInstance Win32_ComputerSystem
if ($machine.Name -ne $ComputerName -or $machine.DomainRole -ne 3 -or $machine.Domain -ne $DomainName -or
    -not (Test-ComputerSecureChannel)) { throw 'Check the reviewed file server and domain membership.' }

$base = 'C:\ProxmatePractice'
$marker = 'Proxmate practice shares v1'
$teams = [ordered]@{
    Finance = 'Budget review - Training 1200, Office supplies 450, Travel 900.'
    HR = 'Onboarding - Meet your manager, arrange a team introduction and request equipment.'
    IT = 'Service desk - Check the equipment register and review the backup report each Monday.'
    Sales = 'Pipeline - Orchard Co: proposal. Meadow Studio: first meeting. Lake Design: renewal.'
    Management = 'Weekly agenda - New starters, training budget, service report and sales forecast.'
}
$admin = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
$system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$groups = @{}
$shares = Get-SmbShare
$owned = Join-Path $base '.proxmate'
function Test-PracticeDirectory([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if (-not $item.PSIsContainer -or $item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'A practice folder conflicts with an existing file or link.'
    }
}
if (Test-Path -LiteralPath $base) {
    Test-PracticeDirectory $base
    if (-not (Test-Path -LiteralPath $owned -PathType Leaf) -or
        (Get-Item -LiteralPath $owned -Force).Attributes -band [IO.FileAttributes]::ReparsePoint -or
        [IO.File]::ReadAllText($owned) -ne $marker) { throw 'The practice directory is already in use.' }
}
foreach ($team in $teams.Keys) {
    $path = Join-Path $base $team
    if (Test-Path -LiteralPath $path) { Test-PracticeDirectory $path }
    $found = $shares | Where-Object Name -eq $team
    if ($found -and ($found.Path -ne $path -or $found.Description -ne $marker)) { throw 'A share name is already in use.' }
    $principal = [Security.Principal.NTAccount]::new($DomainName, "PM-$team")
    $groups[$team] = $principal.Translate([Security.Principal.SecurityIdentifier])
}
function New-PracticeDirectory([string]$Path, $Group) {
    if (Test-Path -LiteralPath $Path) { return }
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($sid in $admin,$system) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
            $sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
    }
    if ($Group) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
            $Group,'Modify','ContainerInherit,ObjectInherit','None','Allow'))
    }
    [IO.Directory]::CreateDirectory($Path,$acl) | Out-Null
    $Ansible.Changed = $true
}
function Add-PracticeDocument([string]$Path, [string]$Text) {
    if (Test-Path -LiteralPath $Path) { return }
    $writer = [IO.StreamWriter]::new([IO.File]::Open($Path, 'CreateNew', 'Write', 'None'))
    try { $writer.Write($Text) } finally { $writer.Dispose() }
    $Ansible.Changed = $true
}
New-PracticeDirectory $base
Add-PracticeDocument $owned $marker
foreach ($team in $teams.Keys) {
    $path = Join-Path $base $team
    New-PracticeDirectory $path $groups[$team]
    Add-PracticeDocument (Join-Path $path 'Welcome.txt') "Welcome to $Company. This is the $team shared drive."
    Add-PracticeDocument (Join-Path $path 'Team notes.txt') $teams[$team]
    if (-not ($shares | Where-Object Name -eq $team)) {
        $account = $groups[$team].Translate([Security.Principal.NTAccount]).Value
        $admins = $admin.Translate([Security.Principal.NTAccount]).Value
        New-SmbShare -Name $team -Path $path -Description $marker -FolderEnumerationMode AccessBased -FullAccess $admins -ChangeAccess $account | Out-Null
        $Ansible.Changed = $true
    }
}
