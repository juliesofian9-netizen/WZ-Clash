import fs from 'node:fs/promises';
import {createWriteStream,createReadStream} from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import {pipeline} from 'node:stream/promises';
import {createHash} from 'node:crypto';
import {HttpsProxyAgent} from 'https-proxy-agent';
import {systemProxy} from '../electron/lib/sysproxy.mjs';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const root=path.resolve(import.meta.dirname,'..'),dir=path.join(root,'node_modules','electron');
const {version}=JSON.parse(await fs.readFile(path.join(dir,'package.json'),'utf8'));
const filename=`electron-v${version}-win32-x64.zip`;
const checksums=JSON.parse(await fs.readFile(path.join(dir,'checksums.json'),'utf8'));
const work=path.join(root,'.work','electron-download');await fs.mkdir(work,{recursive:true});
const archive=path.join(work,filename);
const snapshot=await systemProxy('read');const address=snapshot.ProxyServer?.value;
const proxy=snapshot.ProxyEnable?.value===1&&/^127\.0\.0\.1:\d+$/.test(address)?`http://${address}`:undefined;
async function get(url,redirects=0){
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{req.destroy();reject(new Error('total download timeout'));},600000);
    const req=https.get(url,{agent:proxy?new HttpsProxyAgent(proxy):undefined,headers:{'User-Agent':'WZ-Clash-build'}},async res=>{
      if([301,302,303,307,308].includes(res.statusCode)) {clearTimeout(timer);res.resume();return redirects<5?resolve(get(new URL(res.headers.location,url).href,redirects+1)):reject(new Error('redirect limit'));}
      if(res.statusCode!==200){clearTimeout(timer);res.resume();return reject(new Error(`HTTP ${res.statusCode}`));}
      let size=0;let last=0;res.on('data',d=>{size+=d.length;if(size-last>50*1024*1024){last=size;console.log(`Electron: ${Math.round(size/1048576)} MB downloaded`);}});
      try{await pipeline(res,createWriteStream(archive));clearTimeout(timer);resolve();}catch(e){clearTimeout(timer);reject(e);}
    });req.setTimeout(30000,()=>req.destroy(new Error('download idle timeout')));req.on('error',e=>{clearTimeout(timer);reject(e);});
  });
}
try{
  let downloaded=false;
  const urls=[`https://github.com/electron/electron/releases/download/v${version}/${filename}`,`https://npmmirror.com/mirrors/electron/${version}/${filename}`];
  if(process.argv.includes('--prefer-mirror'))urls.reverse();
  for(const url of urls){
    try{await get(url);downloaded=true;break;}catch(e){console.log(`Electron transport failed: ${e.message}; trying next source`);}
  }
  if(!downloaded)throw new Error('Electron download failed');
  const hash=createHash('sha256');for await(const chunk of createReadStream(archive))hash.update(chunk);
  if(hash.digest('hex')!==checksums[filename])throw new Error('Electron official SHA-256 mismatch');
  await require('@electron-internal/extract-zip').extract(archive,{dir:path.join(dir,'dist')});await fs.writeFile(path.join(dir,'path.txt'),'electron.exe');
  console.log(`Electron ${version} installed; official SHA-256 verified.`);
}finally{if(!path.resolve(work).startsWith(path.join(root,'.work')+path.sep))throw new Error('unsafe path');await fs.rm(work,{recursive:true,force:true});}
