import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {atomicWrite} from './storage.mjs';
const assets={'geoip.dat':'geoip.dat','geosite.dat':'geosite.dat','Country.mmdb':'country.mmdb','ASN.mmdb':'GeoLite2-ASN.mmdb'};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
export async function readGeodata(root){
  const record=await fs.readFile(path.join(root,'geodata','active.json'),'utf8').then(JSON.parse,e=>{if(e.code==='ENOENT')return null;throw e;});
  if(record&&!/^[a-f0-9-]{36}$/i.test(record.id))throw new Error('地理数据库记录无效');
  return record;
}
export async function syncGeodata(root,destination){
  const record=await readGeodata(root);if(!record)return;
  const marker=path.join(destination,'.wz-geodata-version');
  if(await fs.readFile(marker,'utf8').catch(()=>'')===record.id)return;
  const prepared=[];
  for(const name of Object.keys(assets)){
    const bytes=await fs.readFile(path.join(root,'geodata',record.id,name));
    if(digest(bytes)!==record.hashes[name])throw new Error('地理数据库摘要不匹配，请重新更新');
    prepared.push([name,bytes]);
  }
  for(const [name,bytes]of prepared)await atomicWrite(path.join(destination,name),bytes);
  await atomicWrite(marker,record.id);
}
export class GeodataManager {
  constructor(service){this.service=service;}
  async info(){return await readGeodata(this.service.root)??{bundled:true};}
  async prune(){
    const root=path.join(this.service.root,'geodata');
    const rootInfo=await fs.lstat(root).catch(error=>{if(error.code!=='ENOENT')throw error;});
    const removed={files:0,bytes:0};
    if(!rootInfo?.isDirectory()||rootInfo.isSymbolicLink())return removed;
    const active=await readGeodata(this.service.root).catch(()=>null);
    if(!active)return removed;
    for(const item of await fs.readdir(root,{withFileTypes:true})){
      if(!item.isDirectory()||item.isSymbolicLink()||item.name===active.id||item.name===this.stagingId||!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(item.name))continue;
      const folder=path.join(root,item.name),files=await fs.readdir(folder,{withFileTypes:true});
      if(files.some(file=>!file.isFile()||!Object.hasOwn(assets,file.name)))continue;
      for(const file of files){
        const target=path.join(folder,file.name),stat=await fs.lstat(target);
        if(!stat.isFile()||stat.isSymbolicLink())continue;
        await fs.unlink(target);removed.files++;removed.bytes+=stat.size;
      }
      await fs.rmdir(folder);
    }
    return removed;
  }
  async update(signal){
    const service=this.service;
    if(service.runtime.status.phase!=='stopped')throw new Error('请先断开 WZ 连接再更新地理数据库');
    await service.stopPreview?.();
    const meta=JSON.parse((await service.download('https://api.github.com/repos/MetaCubeX/meta-rules-dat/releases/tags/latest',{signal,headers:{'User-Agent':'WZ-Clash'}})).text);
    const id=randomUUID(),folder=path.join(service.root,'geodata',id),hashes={};let committed=false;
    this.stagingId=id;
    try{
      for(const [name,remoteName]of Object.entries(assets)){
        const asset=meta.assets?.find(a=>a.name===remoteName);
        if(!/^sha256:[a-f0-9]{64}$/i.test(asset?.digest??'')||!asset.browser_download_url?.startsWith('https://github.com/MetaCubeX/meta-rules-dat/releases/download/'))throw new Error('官方数据库缺少可验证的来源或摘要，原数据库已保留');
        const bytes=(await service.download(asset.browser_download_url,{signal,binary:true,maxBytes:160*1024*1024,timeout:120000})).data;
        if(!bytes.length||digest(bytes)!==asset.digest.slice(7).toLowerCase())throw new Error('地理数据库 SHA-256 校验失败，原数据库已保留');
        hashes[name]=digest(bytes);await atomicWrite(path.join(folder,name),bytes);
      }
      const record={id,updatedAt:Date.now(),release:meta.published_at,hashes};
      await atomicWrite(path.join(service.root,'geodata','active.json'),JSON.stringify(record),{signal});committed=true;
      await this.prune().catch(error=>service.log('warn','旧地理数据库待清理：'+error.message));
      service.log('info','四份地理数据库已通过官方摘要校验，将在下次连接时使用');return record;
    }finally{this.stagingId=null;if(!committed)await fs.rm(folder,{recursive:true,force:true});}
  }
}
