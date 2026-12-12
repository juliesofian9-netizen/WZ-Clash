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
env=dict(os.environ,GOOS='linux',GOARCH='arm64',CGO_ENABLED='1',CC=f'"{clang}" --target=aarch64-linux-ohos --sysroot="{sysroot}"')
subprocess.run(['go','build','-mod=mod','-tags','with_gvisor','-trimpath','-buildmode=c-archive','-ldflags','-s -w -X github.com/metacubex/mihomo/constant.Version=v1.19.33','-o',str(entry/'cpp/libwz.a'),'./bridge'],cwd=engine,env=env,check=True)

