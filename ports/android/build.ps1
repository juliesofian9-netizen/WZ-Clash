$ErrorActionPreference='Stop'
$store=Join-Path $env:LOCALAPPDATA 'WZ Clash Builds\Android'
$null=New-Item -ItemType Directory -Force -Path $store
$env:WZ_ANDROID_KEYSTORE=Join-Path $store wzclash.p12
$pw=Join-Path $store password.dpapi
try {
    if (!(Test-Path -LiteralPath $pw)) {
        if(Test-Path -LiteralPath $env:WZ_ANDROID_KEYSTORE){throw 'Signing key exists without a password record.'}
        $secret=ConvertTo-SecureString -AsPlainText ([Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))) -Force
        ConvertFrom-SecureString $secret | Set-Content -LiteralPath $pw
    }
    $env:WZ_ANDROID_PASSWORD=[Net.NetworkCredential]::new('',(ConvertTo-SecureString (Get-Content -LiteralPath $pw))).Password
    if (!(Test-Path -LiteralPath $env:WZ_ANDROID_KEYSTORE)) {
        & "$env:JAVA_HOME\bin\keytool.exe" -genkeypair -keystore $env:WZ_ANDROID_KEYSTORE -storetype PKCS12 -storepass:env WZ_ANDROID_PASSWORD -alias wzclash -keyalg RSA -keysize 3072 -validity 10000 -dname 'CN=WZ Clash Android, O=WZ Clash'
        if($LASTEXITCODE){throw 'Android signing key generation failed'}
    }
    python "$PSScriptRoot\build.py"
    if($LASTEXITCODE){throw 'Android build failed'}
} finally {Remove-Item Env:WZ_ANDROID_PASSWORD -ErrorAction SilentlyContinue}
