"""Preserve Mac framework symlinks and ELF modes using a POSIX staging directory."""
import gzip, hashlib, json, os, plistlib, shutil, stat, subprocess, sys, tarfile, tempfile, zipfile
from pathlib import Path
root=Path(__file__).resolve().parents[2]
work=root/'.cross-tmp'
pkg=json.loads((root/'package.json').read_text())
artifacts=json.loads((root/'ports/artifacts.json').read_text())
version=pkg['version']
def digest(file):return hashlib.sha256(file.read_bytes()).hexdigest()
def unpack(z,d):
    with zipfile.ZipFile(z) as f:
        for e in f.infolist():
            p=d/e.filename
            if d not in p.resolve().parents:raise ValueError(p)
            mode=e.external_attr>>16
            if e.is_dir():p.mkdir(exist_ok=True,parents=True);continue
            p.parent.mkdir(exist_ok=True,parents=True)
            if stat.S_ISLNK(mode):p.symlink_to(f.read(e).decode());continue
            with f.open(e) as source,p.open('wb') as target:shutil.copyfileobj(source,target)
            p.chmod(0o755 if mode&0o111 else 0o644)
def fuses(binary,mac):
    prefix=b'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX'
    data=bytearray(binary.read_bytes())
    pos=data.index(prefix)+len(prefix)
    assert data[pos]==1 and data[pos+1]>=6
    data[pos+2:pos+8]=b'010011' if mac else b'010001'
    binary.write_bytes(data)
def zip_mac(app,dest):
    with zipfile.ZipFile(dest,'w',zipfile.ZIP_DEFLATED,compresslevel=5) as z:
        for p in sorted(app.rglob('*')):
            name=str(p.relative_to(app.parent))
            if p.is_symlink():
                e=zipfile.ZipInfo(name);e.external_attr=(stat.S_IFLNK|0o777)<<16;z.writestr(e,os.readlink(p))
            else:
                # A Windows-mounted staging volume can report 0777 for all
                # resource files. Preserve helpers and framework symlinks.
                mode = p.stat().st_mode
                if mode & 0o022:
                    p.chmod(0o755 if p.is_dir() or p.name=="mihomo" or "MacOS" in p.parts else 0o644)
                z.write(p,name)
def package(target):
    osname,arch=target.split('-')
    mac=osname=='darwin'
    name='electron-v'+pkg['devDependencies']['electron']+'-'+target+'.zip'
    if digest(work/name)!=artifacts[name][1]:raise ValueError(name)
    with tempfile.TemporaryDirectory(prefix='wz-port-240-') as tmp:
        d=Path(tmp);base=d/'WZ-Clash'
        unpack(work/name,base)
        dest=root/'release'/('WZ-Clash-'+version+'-'+('macOS' if mac else 'Linux')+'-'+arch+('.zip' if mac else '.tar.gz'))
        if mac:
            app=d/'WZ Clash.app'
            (base/'Electron.app').rename(app)
            contents=app/'Contents';res=contents/'Resources'
            plist=contents/'Info.plist'
            info=plistlib.loads(plist.read_bytes())
            (contents/'MacOS/Electron').rename(contents/'MacOS/WZ Clash')
            for helper in list((contents/'Frameworks').glob('Electron Helper*.app')):
                old=helper.stem
                title=old.replace('Electron','WZ Clash',1)
                helper_plist=helper/'Contents/Info.plist'
                helper_info=plistlib.loads(helper_plist.read_bytes())
                helper_info.update(CFBundleExecutable=title,CFBundleName=title,
                    CFBundleDisplayName=title,CFBundleIdentifier='app.wz.clash.helper'+old[len('Electron Helper'):].strip().replace('(','.').replace(')','').lower(),
                    CFBundleVersion=version,CFBundleShortVersionString=version)
                helper_plist.write_bytes(plistlib.dumps(helper_info))
                (helper/'Contents/MacOS'/old).rename(helper/'Contents/MacOS'/title)
                helper.rename(helper.with_name(title+'.app'))
            info.update(CFBundleName='WZ Clash',CFBundleDisplayName='WZ Clash',CFBundleExecutable='WZ Clash',CFBundleIdentifier='app.wz.clash',
                CFBundleVersion=version,CFBundleShortVersionString=version,CFBundleIconFile='wz.icns',
                CFBundleURLTypes=[dict(CFBundleURLName='WZ Clash',CFBundleURLSchemes=['wzclash'])],
                ElectronAsarIntegrity={'Resources/app.asar':dict(algorithm='SHA256',hash=(work/'header.sha256').read_text().strip())})
            plist.write_bytes(plistlib.dumps(info))
            shutil.copy2(work/'wz.icns',res/'wz.icns')
            fuses(contents/'Frameworks/Electron Framework.framework/Versions/A/Electron Framework',True)
        else:
            res=base/'resources'
            (base/'electron').rename(base/'wz-clash')
            fuses(base/'wz-clash',False)
            (base/'wz-clash').chmod(0o755)
            shutil.copyfile(root/'assets/icon.png',base/'wz-clash.png')
            (base/'WZ Clash.desktop').write_text('[Desktop Entry]\nName=WZ Clash\nType=Application\nExec=wz-clash %u\nIcon=wz-clash\nCategories=Network;\nMimeType=x-scheme-handler/wzclash;\n')
        (res/'default_app.asar').unlink(missing_ok=True)
        shutil.copytree(work/target,res,dirs_exist_ok=True)
        (res/'core/mihomo').chmod(0o755)
        if mac:
            signer=os.environ.get('RCODESIGN')
            if not signer:
                archive=work/'rc.tgz'
                if digest(archive)!='dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002':raise ValueError('rcodesign')
                with tarfile.open(archive) as f:
                    signer=d/'rcodesign'
                    signer.write_bytes(f.extractfile(next(p for p in f.getnames() if p.endswith('/rcodesign'))).read())
                    signer.chmod(0o755)
            subprocess.run([signer,'sign','--timestamp-url','none','--exclude','Contents/Resources/core/mihomo',str(app)],check=True)
        for path,h in json.loads((res/'release-manifest.json').read_text())['files'].items():
            if digest(res/path)!=h:raise ValueError('Post-pack modification: '+path)
        if mac:zip_mac(app,dest)
        else:
            if arch=='x64':
                subprocess.run([res/'core/mihomo','-v'],check=True)
                test_config=d/'check.json'
                test_config.write_text(json.dumps({'mixed-port':0,'allow-lan':False,'rules':['MATCH,REJECT']}))
                subprocess.run([res/'core/mihomo','-t','-d',res/'core','-f',test_config],check=True)
            with tarfile.open(dest,'w:gz',compresslevel=5) as f:f.add(base,'WZ-Clash')
        print(dest.name,digest(dest),flush=True)
for target in sys.argv[1:]:package(target)
