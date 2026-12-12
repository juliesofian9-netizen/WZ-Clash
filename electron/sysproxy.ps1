param(
  [ValidateSet('read','apply','restore','admin','clear-test')] [string]$Action,
  [ValidatePattern('^[a-fA-F0-9-]{36}$')] [string]$TestId
)
$ErrorActionPreference = 'Stop'
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$registryPath='Software\Microsoft\Windows\CurrentVersion\Internet Settings'
if($TestId){$registryPath='Software\WZ Clash\TestProxy\'+$TestId}
if($Action -eq 'clear-test'){
  if(!$TestId){throw 'A test id is required'}
  [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($registryPath,$false)
  @{changed=$true}|ConvertTo-Json -Compress
  exit 0
}
$key = if($TestId){[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($registryPath)}else{[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($registryPath, $Action -notin @('read','admin'))}
function Snapshot {
  $result = [ordered]@{}
  foreach ($name in @('ProxyEnable','ProxyServer','ProxyOverride','AutoConfigURL','WZClashLease')) {
    $exists = $key.GetValueNames() -contains $name
    $result[$name] = @{ exists=$exists; value=$(if($exists){$key.GetValue($name,$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)}else{$null}); kind=$(if($exists){$key.GetValueKind($name).ToString()}else{$null}) }
  }
  return $result
}
function EqualEntry($a, $b) {
  return ([bool]$a.exists -eq [bool]$b.exists) -and (!$a.exists -or ([string]$a.value -ceq [string]$b.value -and [string]$a.kind -eq [string]$b.kind))
}
function EqualSnapshot($a, $b) {
  foreach($name in @('ProxyEnable','ProxyServer','ProxyOverride','AutoConfigURL','WZClashLease')) {
    if (!(EqualEntry $a[$name] $b.$name)) { return $false }
  }
  return $true
}
function WriteEntry($name,$entry) {
  if($entry.exists) { $key.SetValue($name,$entry.value,([Microsoft.Win32.RegistryValueKind]$entry.kind)) }
  else { $key.DeleteValue($name,$false) }
}
function Notify {
  if($TestId){return}
  Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class WZWinInet { [DllImport("wininet.dll", SetLastError=true)] public static extern bool InternetSetOption(IntPtr h, int o, IntPtr b, int l); }'
  [void][WZWinInet]::InternetSetOption([IntPtr]::Zero,39,[IntPtr]::Zero,0)
  [void][WZWinInet]::InternetSetOption([IntPtr]::Zero,95,[IntPtr]::Zero,0)
  [void][WZWinInet]::InternetSetOption([IntPtr]::Zero,37,[IntPtr]::Zero,0)
}
$mutex=$null;$locked=$false
try {
  if($Action -eq 'read') { Snapshot | ConvertTo-Json -Depth 5 -Compress; exit 0 }
  if($Action -eq 'admin') {
    $id=[Security.Principal.WindowsIdentity]::GetCurrent()
    @{admin=([Security.Principal.WindowsPrincipal]::new($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)} | ConvertTo-Json -Compress
    exit 0
  }
  $payload = [Console]::In.ReadToEnd() | ConvertFrom-Json
  $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $mutex=[Threading.Mutex]::new($false,('Global\WZClashProxy-'+$sid+$(if($TestId){'-'+$TestId}else{''})))
  try{$locked=$mutex.WaitOne(10000)}catch [Threading.AbandonedMutexException]{$locked=$true}
  if(!$locked){throw 'Proxy ownership lock timed out'}
  $now = Snapshot
  $proxyValues=[ordered]@{
    ProxyServer=@{exists=$true;value=[string]$payload.endpoint;kind='String'}
    ProxyOverride=@{exists=$true;value=$(if($payload.bypass){[string]$payload.bypass}else{'<local>;localhost;127.*;[::1]'});kind='String'}
    AutoConfigURL=@{exists=[bool]$payload.pacURL;value=$payload.pacURL;kind='String'}
    ProxyEnable=@{exists=$true;value=$(if($payload.pacURL){0}else{1});kind='DWord'}
  }
  if ($Action -eq 'apply') {
    if (!(EqualSnapshot $now $payload.before)) { throw 'System proxy changed concurrently; retry after disabling other proxy clients.' }
    if($payload.sessionId){$key.SetValue('WZClashLease',[string]$payload.sessionId,[Microsoft.Win32.RegistryValueKind]::String)}
    foreach($name in $proxyValues.Keys){WriteEntry $name $proxyValues[$name]}
    Notify
    @{changed=$true; current=(Snapshot)} | ConvertTo-Json -Depth 6 -Compress
  } elseif($Action -eq 'restore') {
    $markerMatches=if($payload.sessionId){$now.WZClashLease.exists -and $now.WZClashLease.value -eq $payload.sessionId}else{!$now.WZClashLease.exists}
    $original=if($payload.original){$payload.original}else{$payload.before}
    $matchesManual=EqualEntry $now.ProxyServer $proxyValues.ProxyServer
    $matchesPAC=EqualEntry $now.AutoConfigURL $proxyValues.AutoConfigURL
    $routeUnchanged=($matchesManual -or (EqualEntry $now.ProxyServer $original.ProxyServer)) -and ($matchesPAC -or (EqualEntry $now.AutoConfigURL $original.AutoConfigURL))
    $legacyOwned=!$payload.sessionId -and $(if($payload.pacURL){$matchesPAC}else{$matchesManual -and $matchesPAC -and (EqualEntry $now.ProxyEnable $proxyValues.ProxyEnable)})
    $changed=$false
    if($markerMatches -and ($legacyOwned -or ($payload.sessionId -and $routeUnchanged))) {
      foreach($name in $proxyValues.Keys) {
        if(($legacyOwned -or (EqualEntry $now[$name] $proxyValues[$name])) -and !(EqualEntry $now[$name] $payload.before.$name)){
          WriteEntry $name $payload.before.$name
          $changed=$true
        }
      }
      if($payload.sessionId){WriteEntry 'WZClashLease' $original.WZClashLease}
    } elseif($markerMatches -and $payload.sessionId) {
      # A different route took over. Remove any endpoint that still belongs to this session.
      if($matchesManual){
        WriteEntry 'ProxyServer' $payload.before.ProxyServer
        if(EqualEntry $now.ProxyEnable $proxyValues.ProxyEnable){WriteEntry 'ProxyEnable' $payload.before.ProxyEnable}
        $changed=$true
      }
      if($payload.pacURL -and $matchesPAC){WriteEntry 'AutoConfigURL' $null;$changed=$true}
      $key.DeleteValue('WZClashLease',$false)
    }
    if($changed){Notify}
    @{changed=$changed} | ConvertTo-Json -Compress
  }
} finally {if($locked){$mutex.ReleaseMutex()};if($mutex){$mutex.Dispose()};$key.Dispose()}
