import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,sign} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {gunzipSync} from 'node:zlib';
import asar from '@electron/asar';
import seal from '../../scripts/seal-release.cjs';
import {verifyRelease} from '../../electron/lib/integrity.mjs';
const root=path.resolve(import.meta.dirname,'../..'),work=path.join(root,'.cross-tmp');
const app=path.join(work,'asar-src'),assets=JSON.parse(await fs.readFile(path.join(root,'ports/artifacts.json')));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const pkg=JSON.parse(await fs.readFile(path.join(root,'package.json')));
const version=pkg.version;
const ci=process.argv.includes('--test-identity')&&process.env.GITHUB_ACTIONS==='true';
const copy=async(from,to)=>fs.cp(from,to,{recursive:true,filter:file=>!/\.(map|ps1)$|[\\/]smoke\.mjs$/.test(file)});
if(app!==path.resolve(root,'.cross-tmp/asar-src'))throw Error('unexpected staging path');
await fs.rm(app,{recursive:true,force:true});
for(const name of ['dist','electron','assets/wz-clash-signing.cer','assets/icon.png','package.json','LICENSE','THIRD_PARTY_NOTICES.md'])
  await copy(path.join(root,name),path.join(app,name));
const certificate=path.join(app,'assets/wz-clash-signing.cer');
const temporaryKey=path.join(work,'test-key.pem');
if(ci)execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',temporaryKey,'-outform','DER','-out',certificate,'-subj','/CN=WZ CI disposable identity','-days','1'],{stdio:'ignore'});
const cert=await fs.readFile(certificate);
const lock=JSON.parse(await fs.readFile(path.join(root,'package-lock.json')));
for(const [folder,meta] of Object.entries(lock.packages)){
  if(!folder||meta.dev||!folder.startsWith('node_modules/')||folder.includes('..'))continue;
  if(['node_modules/react','node_modules/react-dom','node_modules/lucide-react','node_modules/scheduler'].includes(folder))continue;
  await copy(path.join(root,folder),path.join(app,folder));
}
const archive=path.join(work,'app.asar');
await asar.createPackage(app,archive);
await fs.writeFile(path.join(work,'header.sha256'),hash(asar.getRawHeader(archive).headerString));
for(const os of ['darwin','linux'])for(const arch of ['x64','arm64']){
  if(ci&&(os!==process.platform||arch!==process.arch))continue;
  const dir=path.join(work,os+'-'+arch),core=path.join(dir,'core');
  await fs.mkdir(core,{recursive:true});
  await copy(archive,path.join(dir,'app.asar'));
  const gz='mihomo-'+os+'-'+(arch==='arm64'?'arm64':'amd64-compatible')+'-'+pkg.wzCore.version+'.gz';
  const compressed=await fs.readFile(path.join(work,gz));
  if(hash(compressed)!==assets[gz][1])throw Error('invalid core: '+gz);
  const binary=gunzipSync(compressed);
  await fs.writeFile(path.join(core,'mihomo'),binary);
  const manifest=JSON.parse(await fs.readFile(path.join(root,ci?'resources/geodata.json':'resources/manifest.json')));
  manifest.sources=manifest.sources.filter(x=>x.file!=='mihomo.exe'&&/\.(dat|mmdb)$/.test(x.file));
  for(const entry of manifest.sources){
    const data=await fs.readFile(path.join(root,'resources',entry.file));
    if(hash(data)!==entry.sha256)throw Error('geodata digest mismatch');
    await fs.writeFile(path.join(core,entry.file),data);
  }
  manifest.sources.push({file:'mihomo',version:pkg.wzCore.version,url:assets[gz][0],archiveSha256:assets[gz][1],sha256:hash(binary)});
  await fs.writeFile(path.join(core,'manifest.json'),JSON.stringify(manifest,null,2));
  const entries={'app.asar':hash(await fs.readFile(archive))};
  for(const file of await fs.readdir(core))entries['core/'+file]=hash(await fs.readFile(path.join(core,file)));
  if(ci){
    const body=Buffer.from(JSON.stringify({version,files:entries}));
    await fs.writeFile(path.join(dir,'release-manifest.json'),body);
    await fs.writeFile(path.join(dir,'release-manifest.json.sig'),sign('sha256',body,await fs.readFile(temporaryKey)));
    await fs.unlink(temporaryKey);
  }else await seal.signManifest(path.join(dir,'release-manifest.json'),version,entries);
  console.log(os,arch,await verifyRelease(dir,cert,version,os),'files verified');
}
