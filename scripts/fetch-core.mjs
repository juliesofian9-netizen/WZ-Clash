// Fetch public releases only. Do not read the user's WZ or other clients' profiles.
import {createHash} from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';
import {unzipSync} from 'fflate';
import {atomicWrite} from '../electron/lib/storage.mjs';

const root=path.resolve(import.meta.dirname,'..');
const out=path.join(root,'resources');
const version=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8')).wzCore.version;
const pins=JSON.parse(await fs.readFile(path.join(root,'scripts','mihomo-lock.json'),'utf8'));
if(version!==pins.version)throw Error('Update the core pin and the audited hashes together.');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const geo={'geoip.dat':'geoip.dat','geosite.dat':'geosite.dat','Country.mmdb':'country.mmdb','ASN.mmdb':'GeoLite2-ASN.mmdb'};

async function get(url,limit=160*1024*1024){
  for(let retry=0;retry<3;retry++){
    try{
      const response=await fetch(url,{headers:{'User-Agent':'WZ-Clash-build','Accept-Encoding':'identity'},signal:AbortSignal.timeout(120000)});
      if(!response.ok||!response.url.startsWith('https://'))throw Error('GitHub download returned '+response.status);
      const chunks=[];let size=0;
      for await(const chunk of response.body){
        size+=chunk.length;if(size>limit)throw Error('Download exceeds limit');
        chunks.push(chunk);
      }
      if(!size)throw Error('Empty release asset');
      return Buffer.concat(chunks);
    }catch(error){
      if(retry===2)throw error;
      await new Promise(resolve=>setTimeout(resolve,1000*(retry+1)));
    }
  }
}
const sources=[],files=new Map();
if(!process.argv.includes('--geo-only')){
const archive=await get(pins.url);
if(sha(archive)!==pins.archiveSha256)throw Error('Mihomo ZIP digest mismatch');
const entries=Object.values(unzipSync(archive,{filter:f=>/^mihomo[^/\\]*\.exe$/i.test(f.name)&&f.originalSize<160*1024*1024}));
if(entries.length!==1||sha(entries[0])!==pins.sha256)throw Error('Mihomo executable digest mismatch');
files.set('mihomo.exe',entries[0]);sources.push(pins);
}
const metadata=process.env.GITHUB_ACTIONS==='true'&&process.argv.includes('--geo-only')
  ? await fs.readFile(path.join(root,'.work/geo-release.json'),'utf8')
  : await get('https://api.github.com/repos/MetaCubeX/meta-rules-dat/releases/tags/latest',6*1024*1024);
const release=JSON.parse(metadata.toString());
for(const [file,name]of Object.entries(geo)){
  const asset=release.assets.find(a=>a.name===name);
  if(!asset?.browser_download_url?.startsWith('https://github.com/MetaCubeX/meta-rules-dat/releases/download/')||!/^sha256:[a-f0-9]{64}$/i.test(asset.digest))throw Error('Missing release digest for '+name);
  const bytes=await get(asset.browser_download_url);
  if('sha256:'+sha(bytes)!==asset.digest.toLowerCase())throw Error('Geodata digest mismatch for '+name);
  files.set(file,bytes);sources.push({file,source:asset.browser_download_url,sha256:sha(bytes)});
}
await fs.mkdir(out,{recursive:true});
for(const [name,bytes]of files)await atomicWrite(path.join(out,name),bytes);
await atomicWrite(path.join(out,process.argv.includes('--geo-only')?'geodata.json':'manifest.json'),JSON.stringify({builtAt:new Date().toISOString(),sources},null,2)+'\n');
console.log('Verified '+files.size+' WZ runtime assets.');
