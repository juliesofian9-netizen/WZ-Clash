param([ValidateSet('identity','owner','recover-register','recover-unregister','elevate','kill-owned')] [string]$Action)
$ErrorActionPreference='Stop'
$OutputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$payload=[Console]::In.ReadToEnd() | ConvertFrom-Json
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
if($Action -eq 'identity'){
  $parent=Get-Process -Id ([int]$payload.pid)
  @{sid=$identity.User.Value;admin=([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator);startedAt=$parent.StartTime.ToUniversalTime().ToFileTimeUtc().ToString();executable=$parent.Path} | ConvertTo-Json -Compress
} elseif($Action -eq 'kill-owned'){
  $target=Get-Process -Id ([int]$payload.pid) -ErrorAction SilentlyContinue
  $changed=$false
  if($target -and $target.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -eq [string]$payload.startedAt){$target.Kill();$changed=$true}
  @{changed=$changed}|ConvertTo-Json -Compress
} elseif($Action -eq 'owner'){
  $root=[IO.Path]::GetFullPath([string]$payload.root)
  if(![IO.Directory]::Exists($root) -or ((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Data root must be an ordinary owned directory'}
  $file=Join-Path $root '.clash-verge-service-owner-token'
  if(Test-Path -LiteralPath $file){if((Get-Item -LiteralPath $file).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Token cannot be a link'}}
  if(!(Test-Path -LiteralPath $file)){[IO.File]::WriteAllBytes($file,[byte[]]::new(32))}
  $security=[Security.AccessControl.FileSecurity]::new()
  $security.SetOwner($identity.User);$security.SetAccessRuleProtection($true,$false)
  foreach($sid in @($identity.User,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'),[Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))){$security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.AccessControlType]::Allow))}
  [IO.File]::SetAccessControl($file,$security)
  $bytes=[IO.File]::ReadAllBytes($file)
  if($bytes.Length -ne 32 -or !($bytes | Where-Object {$_ -ne 0})){$bytes=[byte[]]::new(32);$rng=[Security.Cryptography.RandomNumberGenerator]::Create();try{$rng.GetBytes($bytes)}finally{$rng.Dispose()};[IO.File]::WriteAllBytes($file,$bytes)}
  @{ok=$true} | ConvertTo-Json -Compress
} elseif($Action -eq 'recover-register'){
  $key=[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Software\Microsoft\Windows\CurrentVersion\RunOnce')
  try{$key.SetValue('WZClashProxyRecovery',('"'+[string]$payload.exe+'" --recover-only'),[Microsoft.Win32.RegistryValueKind]::String)}finally{$key.Dispose()}
  @{ok=$true}|ConvertTo-Json -Compress
} elseif($Action -eq 'recover-unregister'){
  $key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\RunOnce',$true)
  if($key){try{$key.DeleteValue('WZClashProxyRecovery',$false)}finally{$key.Dispose()}}
  @{ok=$true}|ConvertTo-Json -Compress
} elseif($Action -eq 'elevate'){
  $exe=[IO.Path]::GetFullPath([string]$payload.exe)
  $arguments=@($payload.args | ForEach-Object {if([string]$_ -match '["\r\n]'){throw 'Invalid argument'};'"'+[string]$_+'"'})
  try{$process=Start-Process -FilePath $exe -ArgumentList ($arguments -join ' ') -Verb RunAs -WindowStyle Hidden -PassThru -Wait;@{ok=($process.ExitCode -eq 0);exitCode=$process.ExitCode}|ConvertTo-Json -Compress}
  catch [ComponentModel.Win32Exception]{if($_.Exception.NativeErrorCode -eq 1223){@{ok=$false;cancelled=$true}|ConvertTo-Json -Compress}else{throw}}
}
