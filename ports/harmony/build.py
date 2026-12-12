"""Stage the common resources and compile the ARM64 archive with the OHOS native SDK."""
from pathlib import Path
import os,shutil,subprocess,sys
root=Path(__file__).resolve().parents[2]
here=Path(__file__).resolve().parent
entry=here/'entry/src/main'
raw=entry/'resources/rawfile'
engine=root/'ports/mobile/engine'
icons=here/'AppScope/resources/base/media'
icons.mkdir(parents=True,exist_ok=True)
shutil.copyfile(root/'assets/icon.png',icons/'wz.png')
subprocess.run(['node','ports/mobile/build.mjs'],cwd=root,check=True)
shutil.copytree(root/'ports/mobile/www',raw/'www',dirs_exist_ok=True)
(raw/'geo').mkdir(parents=True,exist_ok=True)
for p in (root/'resources').iterdir():
    if p.suffix in ['.dat','.mmdb']:shutil.copyfile(p,raw/'geo'/p.name)
shutil.copyfile(engine/'WZEngine.h',entry/'cpp/WZEngine.h')
if '--resources' in sys.argv:sys.exit(0)
sdk=Path(os.environ['OHOS_NATIVE_HOME'])
clang=sdk/'llvm/bin'/('clang.exe' if os.name=='nt' else 'clang')
sysroot=sdk/'sysroot'
if not (sysroot/'usr/include/stdlib.h').is_file():raise SystemExit('Missing HarmonyOS NDK headers')
# Go quotes complete arguments in CC. Quotes after --sysroot= were passed
# literally and made clang use the host's glibc headers on Linux.
include=sysroot/'usr/include'
for target,goarch,abi in [('aarch64-linux-ohos','arm64','arm64-v8a'),('x86_64-linux-ohos','amd64','x86_64')]:
    cc=f'"{clang}" --target={target} "--sysroot={sysroot}" -nostdlibinc -isystem "{include/target}" -isystem "{include}"'
    env=dict(os.environ,GOOS='linux',GOARCH=goarch,CGO_ENABLED='1',CC=cc,CGO_CFLAGS='-O2 -fPIC',CGO_LDFLAGS='-fuse-ld=lld -rtlib=compiler-rt --unwindlib=libunwind')
    output=entry/'cpp/archives'/abi/'libwz.a'
    output.parent.mkdir(parents=True,exist_ok=True)
    subprocess.run(['go','build','-mod=mod','-tags','with_gvisor','-trimpath','-buildmode=c-archive','-ldflags','-s -w -X github.com/metacubex/mihomo/constant.Version=v1.19.33','-o',str(output),'./bridge'],cwd=engine,env=env,check=True)

