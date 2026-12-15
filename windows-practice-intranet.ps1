param([string]$Company, [string]$DomainName, [string]$ComputerName)
$ErrorActionPreference = 'Stop'
$Ansible.Changed = $false
$machine = Get-CimInstance Win32_ComputerSystem
if ($machine.Name -ne $ComputerName -or $machine.DomainRole -ne 3 -or $machine.Domain -ne $DomainName -or
    -not (Test-ComputerSecureChannel)) { throw 'Check the reviewed intranet server and domain membership.' }

$name = [Net.WebUtility]::HtmlEncode($Company)
$folder = 'C:\inetpub\wwwroot'
foreach ($path in 'C:\inetpub',$folder) {
    $item = Get-Item -LiteralPath $path -Force
    if (-not $item.PSIsContainer -or $item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Check the default IIS directory.' }
}
$file = Join-Path $folder 'index.html'
$html = @"
<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>$name | Staff intranet</title>
<style>
body{background:#101b2a;color:#edf5ff;font:1.1rem/1.6 system-ui,sans-serif;margin:auto;max-width:48rem;padding:10vh 6vw}
header{color:#70e1c7;font-weight:650}h1{font-size:clamp(2rem,6vw,3.8rem);line-height:1.1;letter-spacing:-.04em}
section{background:#1b2b40;border:1px solid #344960;border-radius:1rem;padding:1.5rem}h2{margin:0;font-size:1.25rem}
li+li{margin-top:.7rem}footer{color:#a1b7ce;margin-top:2rem;font-size:.9rem}
</style></head><body><header>$name &nbsp; / &nbsp; Staff intranet</header>
<h1>Good to have you here.</h1>
<section><h2>This week at $name</h2><ul>
<li>HR and IT welcome new starters on Monday. Bring your equipment checklist.</li>
<li>Send training estimates to Finance before Thursday's budget review.</li>
<li>Sales and Management meet on Friday to plan the next quarter.</li>
</ul></section><footer>$DomainName &middot; Fictional company for lab practice</footer></body></html>
"@
if (Test-Path -LiteralPath $file) {
    if ((Get-Item -LiteralPath $file -Force).Attributes -band [IO.FileAttributes]::ReparsePoint -or
        [IO.File]::ReadAllText($file) -cne $html) { throw 'An existing IIS home page has been left in place.' }
    return
}
$writer = [IO.StreamWriter]::new([IO.File]::Open($file, 'CreateNew', 'Write', 'None'))
try { $writer.Write($html) } finally { $writer.Dispose() }
$Ansible.Changed = $true
