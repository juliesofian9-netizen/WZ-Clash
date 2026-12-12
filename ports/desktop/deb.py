"""Build a root-owned Debian package from WZ's own validated Linux tree."""
import json, os, shutil, stat, subprocess, sys, tarfile, tempfile
from pathlib import Path
root=Path(__file__).resolve().parents[2]
version=json.loads((root/'package.json').read_text())['version']
def package(arch,source):
    cpu={'arm64':'arm64','x64':'amd64'}[arch]
    dest=root/'release'/f'WZ-Clash-{version}-Linux-{arch}.deb'
    dest.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='wz-package-') as tmp:
        pkg=Path(tmp)/'pkg'
        app=pkg/'opt/wz-clash'
        app.parent.mkdir(parents=True)
        if source.is_file():
            with tarfile.open(source) as tar:
                tar.extractall(app.parent,filter='data')
            (app.parent/'WZ-Clash').rename(app)
        else:
            shutil.copytree(source,app,symlinks=True)
        for executable in ['wz-clash','chrome-sandbox','resources/core/mihomo']:
            file=app/executable
            if not file.is_file() or file.is_symlink(): raise ValueError(executable)
            file.chmod(0o755)
        for item in app.rglob('*'):
            if item.is_symlink():
                if app not in item.resolve().parents:raise ValueError('external symlink')
                continue
            item.chmod(stat.S_IMODE(item.stat().st_mode)&0o755)
        # The sandbox shipped with the hash-verified Electron archive lives in
        # /opt under the package owner's control. Do not grant privileges to WZ.
        (app/'chrome-sandbox').chmod(0o4755)
        for d in ['DEBIAN','usr/bin','usr/share/applications','usr/share/icons/hicolor/256x256/apps']:
            (pkg/d).mkdir(parents=True,exist_ok=True)
        (pkg/'usr/bin/wz-clash').symlink_to('/opt/wz-clash/wz-clash')
        shutil.copyfile(root/'assets/icon.png',pkg/'usr/share/icons/hicolor/256x256/apps/wz-clash.png')
        (pkg/'usr/share/applications/app.wz.clash.desktop').write_text('[Desktop Entry]\nName=WZ Clash\nType=Application\nExec=/usr/bin/wz-clash %u\nIcon=wz-clash\nTerminal=false\nCategories=Network;\nMimeType=x-scheme-handler/wzclash;\n')
        (pkg/'DEBIAN/control').write_text(f"""Package: wz-clash
Version: {version}
Section: net
Priority: optional
Architecture: {cpu}
Maintainer: WZ Clash contributors <noreply@users.noreply.github.com>
Depends: libgtk-3-0 | libgtk-3-0t64, libnss3, libasound2 | libasound2t64, libsecret-1-0, libglib2.0-bin, gsettings-desktop-schemas, libgbm1, libxkbcommon0, libdrm2, libxss1, xdg-utils
Recommends: gnome-keyring, fonts-noto-cjk
Description: WZ Clash desktop client with Mihomo
 Multi-subscription selection, chain routing and network health checks.
""")
        subprocess.run(['dpkg-deb','--root-owner-group','-Zxz','-z2','--build',pkg,dest],check=True)
        listing=subprocess.check_output(['dpkg-deb','--contents',dest],text=True)
        assert any('rwsr-xr-x root/root' in l and l.endswith('/chrome-sandbox') for l in listing.splitlines())
        print(dest)
if __name__=='__main__':
    arch=sys.argv[1]
    package(arch,Path(sys.argv[2]) if len(sys.argv)>2 else root/'release'/f'WZ-Clash-{version}-Linux-{arch}.tar.gz')
