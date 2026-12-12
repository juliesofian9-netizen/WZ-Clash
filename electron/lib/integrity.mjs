import {createHash,verify,X509Certificate} from 'node:crypto';
import {createRequire} from 'node:module';
import path from 'node:path';
// Electron's fs treats app.asar as a directory. Read the exact archive bytes here.
const fs=createRequire(import.meta.url)(process.versions.electron?'original-fs':'node:fs');
const required=['WZ Clash.exe','resources/app.asar','resources/core/mihomo.exe',
  'resources/app.asar.unpacked/electron/platform.ps1','resources/app.asar.unpacked/electron/sysproxy.ps1',
  ...['wz-clash-service','wz-clash-service-install','wz-clash-service-uninstall','wz-service-client'].map(n=>'resources/core/service/'+n+'.exe')];

export function verifyManifest(content,signature,certificate,version,platform='win32'){
  const cert=new X509Certificate(certificate);
  if(!verify('sha256',content,cert.publicKey,signature))throw Error('发行清单签名无效');
  const {files,version:recorded}=JSON.parse(content);
  const expected=platform==='win32'?required:['app.asar','core/mihomo','core/geoip.dat','core/geosite.dat','core/Country.mmdb','core/ASN.mmdb'];
  if(recorded!==version||expected.some(f=>!Object.hasOwn(files,f)))throw Error('发行清单版本不符或缺少组件');
  for(const [name,digest] of Object.entries(files)){
    if(!/^[a-zA-Z0-9_./ -]+$/.test(name)||name.split('/').some(part=>!part||part==='..'||part==='.')||!/^[0-9a-f]{64}$/.test(digest))
      throw Error('发行清单字段异常');
  }
  return files;
}

let verified;
export async function verifyRelease(directory,certificate,version,platform='win32'){
  const base=path.resolve(directory),file=path.join(base,platform==='win32'?'resources':'','release-manifest.json');
  const files=verifyManifest(await fs.promises.readFile(file),await fs.promises.readFile(file+'.sig'),certificate,version,platform);
  for(const [name,expected] of Object.entries(files)){
    const target=path.join(base,name);
    const info=await fs.promises.lstat(target);
    if(!info.isFile()||info.isSymbolicLink())throw Error('组件类型异常 '+name);
    const digest=createHash('sha256');
    for await(const block of fs.createReadStream(target))digest.update(block);
    if(digest.digest('hex')!==expected)throw Error('组件校验失败 '+name);
  }
  verified={base,files};
  return Object.keys(files).length;
}

// Check loose code again immediately before execution, even after a long session.
export function checkExternal(file){
  if(!verified)return;
  const rel=path.relative(verified.base,file).replaceAll('\\','/');
  const expected=verified.files[rel];
  if(!expected||createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==expected)throw Error('外部组件已更改，请使用原安装包修复。');
}
