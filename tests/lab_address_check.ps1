# Run only the address helper with simulated Windows networking cmdlets.
$ErrorActionPreference='Stop'
. .\address.ps1
$adapter=[pscustomobject]@{ifIndex=4;Status='Up'}
$db=@{adapters=@($adapter);addresses=@();routes=@();writes=@();state='Preferred'}
function Get-NetAdapter([switch]$Physical) {
    if (!$Physical) { throw 'Expected physical adapters' }
    $db.adapters
}
function Get-NetIPAddress($InterfaceIndex,$AddressFamily,$IPAddress) {
    if ($InterfaceIndex -ne $adapter.ifIndex) { throw 'Wrong adapter' }
    if ($IPAddress) {
        return $db.addresses | Where-Object IPAddress -eq $IPAddress
    }
    $db.addresses
}
function New-NetIPAddress($InterfaceIndex,$IPAddress,$PrefixLength) {
    if ($InterfaceIndex -ne 4 -or $IPAddress -ne '10.77.40.10' -or $PrefixLength -ne 24) { throw 'Unexpected address' }
    $db.writes+='ip'
    $db.addresses+= [pscustomobject]@{IPAddress=$IPAddress;PrefixLength=$PrefixLength;PrefixOrigin='Manual';AddressState=$db.state}
}
function Get-NetRoute($InterfaceIndex,$DestinationPrefix) {
    if ($InterfaceIndex -ne 4) { throw 'Wrong route adapter' }
    $db.routes | Where-Object DestinationPrefix -eq $DestinationPrefix
}
function New-NetRoute($InterfaceIndex,$DestinationPrefix,$NextHop) {
    if ($InterfaceIndex -ne 4 -or $NextHop -ne '10.77.40.1') { throw 'Unexpected gateway' }
    $db.writes+=$DestinationPrefix
    $db.routes+=[pscustomobject]@{DestinationPrefix=$DestinationPrefix;NextHop=$NextHop}
}
function Set-DnsClientServerAddress($InterfaceIndex,$ServerAddresses) {
    if ($InterfaceIndex -ne 4) { throw 'Wrong DNS adapter' }
    $db.writes+=$ServerAddresses
}
function Start-Sleep($Seconds) {
    $db.writes+='wait'
    $db.addresses[0].AddressState='Preferred'
}
function Test-Offline { Set-ProxmateAddress '10.77.40.10' 24 '10.77.40.1' '192.168.1.2/32' '' }
function Assert-Blocked($Message) {
    try { Test-Offline } catch {
        if ($_.Exception.Message -like "*$Message*") { return }
        throw
    }
    throw "Unexpected success for $Message"
}
$db.state='Tentative'
Test-Offline
Test-Offline
if (($db.writes -join ',') -ne 'ip,wait,192.168.1.2/32') { throw 'Unexpected offline route or repeated address write' }
$db.routes[0].NextHop='10.77.40.2'
Assert-Blocked 'different next hop'
$db.addresses[0].AddressState='Duplicate'
Assert-Blocked 'Duplicate'
$db.addresses[0].IPAddress='10.77.40.77'
Assert-Blocked 'different static'
$db.adapters+=$adapter
Assert-Blocked 'one connected'
$db.adapters=@($adapter)
$db.addresses=@()
$db.routes=@()
$db.writes=@()
$db.state='Preferred'
Set-ProxmateAddress '10.77.40.10' 24 '10.77.40.1' '0.0.0.0/0' '10.77.40.2'
if (($db.writes -join ',') -ne 'ip,0.0.0.0/0,10.77.40.2') { throw 'Unexpected outbound route or resolver' }
Assert-Blocked 'unexpected default route'
