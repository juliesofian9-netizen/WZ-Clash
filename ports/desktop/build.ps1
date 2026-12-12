param([switch]$NoDownload)
$ErrorActionPreference='Stop'
Set-Location -LiteralPath (Resolve-Path "$PSScriptRoot\..\..")
$work=Join-Path (Get-Location).Path '.cross-tmp'
$null=New-Item -ItemType Directory -Path $work -Force
$files=Get-Content -Raw -Encoding utf8 "$PSScriptRoot\..\artifacts.json" | ConvertFrom-Json -AsHashtable
$files['rc.tgz']=@('https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign%2F0.29.0/apple-codesign-0.29.0-x86_64-unknown-linux-musl.tar.gz','dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002')
foreach($name in $files.Keys) {
    if($name -match 'android'){continue}
    $file=Join-Path $work $name
    if(!(Test-Path -LiteralPath $file) -and !$NoDownload){
        Invoke-WebRequest -Uri $files[$name][0] -OutFile $file -TimeoutSec 1800
    }
    if((Get-FileHash -LiteralPath $file).Hash -ne $files[$name][1]){throw "SHA-256 mismatch for $name"}
}
$null=New-Item -ItemType Directory -Path release -Force
python -c "from PIL import Image;Image.open('assets/icon.png').save('.cross-tmp/wz.icns')"
if($LASTEXITCODE){throw 'Failed to export the Mac icon'}
npm run build
if($LASTEXITCODE){throw 'Failed to build the renderer'}
node ports/desktop/prepare.mjs
if($LASTEXITCODE){throw 'Failed to seal the core manifest'}
wsl.exe -d Ubuntu -- python3 ports/desktop/package.py darwin-arm64 darwin-x64 linux-x64 linux-arm64
if($LASTEXITCODE){throw 'Desktop packaging failed'}
foreach ($arch in 'x64','arm64') {
    wsl.exe -d Ubuntu -- python3 ports/desktop/deb.py $arch
    if($LASTEXITCODE){throw "Debian packaging failed for $arch"}
}
