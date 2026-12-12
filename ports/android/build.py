"""Build the Android package with the SDK, Java 17+, Zig 0.13 and no Gradle plugins."""
from pathlib import Path
import os, subprocess, zipfile, json, gzip, hashlib, shutil, sys

root = Path(__file__).resolve().parents[2]
os.chdir(root)
tmp = root/'.cross-tmp'
(root/'release').mkdir(exist_ok=True)
out = tmp/'android'
src = root/'ports/android'
sdk = Path(os.environ['ANDROID_HOME'])
tools = sdk/'build-tools/35.0.0'
android = sdk/'platforms/android-35/android.jar'
java = Path(os.environ['JAVA_HOME'])/'bin'
zig = os.environ.get('ZIG',str(tmp/'compiler/ziglang/zig.exe'))
os.environ.update(ZIG_GLOBAL_CACHE_DIR=str(tmp/'zig'),ZIG_LOCAL_CACHE_DIR=str(tmp/'ziglocal'))
def run(*args):
    subprocess.run([str(a) for a in args],check=True)
for name in ('res/drawable-nodpi','classes','gen','dex'):
    (out/name).mkdir(parents=True,exist_ok=True)
for pat in ['classes/**/*.class','gen/**/*.java','dex/*.dex']:
    for f in out.glob(pat):f.unlink()
shutil.copyfile(root/'assets/icon.png',out/'res/drawable-nodpi/wz.png')
run(tools/'aapt2.exe','compile','--dir',out/'res','-o',out/'res.zip')
qa=os.environ.get('WZ_EMULATOR_QA')=='1'
run(tools/'aapt2.exe','link',*(['--debug-mode'] if qa else []),'-I',android,'--manifest',src/'AndroidManifest.xml','--java',out/'gen','-o',out/'base.apk',out/'res.zip')
run(java/'javac.exe','-encoding','UTF-8','--release','11','-classpath',android,'-d',out/'classes',*src.glob('*.java'),*out.glob('gen/**/*.java'))
run(java/'java.exe','-cp',tools/'lib/d8.jar','com.android.tools.r8.D8','--lib',android,'--min-api','26','--output',out/'dex',*out.glob('classes/**/*.class'))
run('node','ports/mobile/build.mjs')
with zipfile.ZipFile(out/'base.apk','a',zipfile.ZIP_DEFLATED,compresslevel=4) as apk:
    for f in (root/'ports/mobile/www').glob('*'):apk.write(f,'assets/www/'+f.name)
    for f in (out/'dex').glob('*.dex'):apk.write(f,f.name)
    for f in [root/'LICENSE',root/'THIRD_PARTY_NOTICES.md']:apk.write(f,'assets/'+f.name)
    for f in (root/'resources').iterdir():
        if f.suffix in ['.dat','.mmdb']:apk.write(f,'assets/geo/'+f.name)
    for abi,target,cpu in [('arm64-v8a','aarch64','arm64-v8'),('x86_64','x86_64','amd64')]:
        binary=tmp/f'launcher-{target}'
        if not binary.is_file() or binary.stat().st_mtime<(src/'launch.c').stat().st_mtime:
            run(zig,'cc','-target',target+'-linux-musl','-Os','-s','-static','-fPIE','-Wl,-z,max-page-size=16384','ports/android/launch.c','-o',binary)
        apk.write(binary,f'lib/{abi}/libwzlaunch.so')
        platform='android' if target=='aarch64' else 'linux'
        env=dict(os.environ,GOARCH=('arm64' if target=='aarch64' else 'amd64'),GOOS=platform,CGO_ENABLED='0',GOMAXPROCS='4')
        engine=tmp/('mihomo-android-'+('arm64' if target=='aarch64' else 'amd64'))
        if not engine.is_file() or not qa:
            subprocess.run(['go','build','-mod=readonly','-tags','with_gvisor,cmfa','-trimpath','-ldflags','-s -w -X github.com/metacubex/mihomo/constant.Version=v1.19.33','-o',str(engine),'github.com/metacubex/mihomo'],cwd=root/'ports/mobile/engine',env=env,check=True)
        apk.write(engine,f'lib/{abi}/libmihomo.so')
        normalizer=tmp/f'normalize-{target}'
        subprocess.run(['go','build','-mod=readonly','-trimpath','-ldflags','-s -w','-o',str(normalizer),'./normalize'],cwd=root/'ports/mobile/engine',env=env,check=True)
        apk.write(normalizer,f'lib/{abi}/libnormalize.so')
run(tools/'zipalign.exe','-f','-P','16','4',out/'base.apk',out/'aligned.apk')
package=out/'qa.apk' if qa else root/'release/WZ-Clash-2.4.0-Android.apk'
sign=[java/'java.exe','-jar',tools/'lib/apksigner.jar']
run(*sign,'sign','--ks',os.environ['WZ_ANDROID_KEYSTORE'],'--ks-pass','env:WZ_ANDROID_PASSWORD','--ks-key-alias','wzclash','--v4-signing-enabled','false','--out',package,out/'aligned.apk')
run(*sign,'verify','--verbose','--print-certs',package)
run(tools/'aapt2.exe','dump','badging',package) if '--details' in sys.argv else None
print(package,hashlib.sha256(package.read_bytes()).hexdigest())
