import fs from 'node:fs/promises';
import path from 'node:path';
import {coreFile} from './unix.mjs';
import {createHash} from 'node:crypto';
import {unzipSync} from 'fflate';
import {atomicWrite} from './storage.mjs';
const repository='https://api.github.com/repos/MetaCubeX/mihomo';
export class CoreManager{
  constructor(service){this.service=service;this.root=path.join(service.root,'cores');}
  async list(){
    const bundled=JSON.parse(await fs.readFile(path.join(this.service.resources,'manifest.json'),'utf8'));
    const source=bundled.sources.find(p=>p.file===coreFile);
    const installed=[];
    for(const file of await fs.readdir(this.root).catch(()=>[])){
      if(!/^v[\w.-]+\.json$/.test(file))continue;
      try{const item=JSON.parse(await fs.readFile(path.join(this.root,file),'utf8'));if(/^v[\w.-]+$/.test(item.id))installed.push(item);}catch{}
    }
    return [{id:'bundled',version:source.version,sha256:source.sha256,bundled:true,verifiedLocally:true},...installed].map(p=>({...p,active:p.id===(this.service.vault.data.activeCoreId??'bundled')}));
  }
  async resolve(id){
    if(!id||id==='bundled'||process.platform!=='win32')return path.join(this.service.resources,coreFile);
    if(!/^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(id))throw new Error('内核版本标识无效');
    const metadata=JSON.parse(await fs.readFile(path.join(this.root,`${id}.json`),'utf8'));
    const file=path.join(this.root,`${id}.exe`),hash=createHash('sha256').update(await fs.readFile(file)).digest('hex');
    if(hash!==metadata.sha256)throw new Error('内核文件摘要不匹配，请重新下载或使用内置版本');return file;
  }
  async releases(){
    const response=await this.service.download(`${repository}/releases?per_page=20`,{headers:{'User-Agent':'WZ-Clash','Accept':'application/vnd.github+json'}});
    const releases=JSON.parse(response.text);if(!Array.isArray(releases))throw new Error('内核发布列表无效');
    return releases.filter(r=>/^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(r.tag_name)&&!r.prerelease).map(r=>({id:r.tag_name,name:r.name,publishedAt:r.published_at}));
  }
  async download(id){
    if(!/^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(id))throw new Error('请选择正式发布的内核版本');
    const metadata=JSON.parse((await this.service.download(`${repository}/releases/tags/${encodeURIComponent(id)}`,{headers:{'User-Agent':'WZ-Clash'}})).text);
    const asset=metadata.assets?.find(p=>p.name===`mihomo-windows-amd64-compatible-${id}.zip`);
    if(!asset?.digest?.match(/^sha256:[a-f0-9]{64}$/))throw new Error('该发布未提供可信 SHA-256，未下载或切换');
    if(!asset.browser_download_url?.startsWith(`https://github.com/MetaCubeX/mihomo/releases/download/${id}/`))throw new Error('内核下载来源无效');
    const bytes=(await this.service.download(asset.browser_download_url,{binary:true,maxBytes:100*1024*1024,timeout:120000})).data;
    if(`sha256:${createHash('sha256').update(bytes).digest('hex')}`!==asset.digest)throw new Error('内核压缩包摘要不匹配');
    const files=unzipSync(bytes,{filter:file=>/^[^/\\]+\.exe$/.test(file.name)&&file.originalSize<160*1024*1024});
    const names=Object.keys(files).filter(name=>/^mihomo.*\.exe$/.test(name));if(names.length!==1)throw new Error('发布包没有唯一的 Mihomo 可执行文件');
    const executable=files[names[0]];if(executable[0]!==77||executable[1]!==90)throw new Error('下载内容不是 Windows 内核程序');
    const record={id,version:id,sha256:createHash('sha256').update(executable).digest('hex'),archiveSha256:asset.digest.slice(7),installedAt:Date.now(),verifiedLocally:false};
    await atomicWrite(path.join(this.root,`${id}.exe`),executable);await atomicWrite(path.join(this.root,`${id}.json`),JSON.stringify(record));
    return record;
  }
  async use(id){
    const service=this.service,next=await this.resolve(id),old=service.runtime.core,oldId=service.vault.data.activeCoreId??'bundled',running=service.runtime.status.phase==='running';
    const raw=service.effectiveRaw??service.active()?.raw,settings=service.vault.data.settings,chain=service.vault.data.chain,selections=service.vault.data.selections;
    service.runtime.core=next;
    try{if(raw)await service.runtime.validate(raw,settings,chain);}finally{service.runtime.core=old;}
    if(running)await service.runtime.stop();service.runtime.core=next;
    try{
      if(raw)await service.runtime.validate(raw,settings,chain);
      if(running){await service.runtime.start(raw,settings,chain,selections);await service.runtime.checkConnectivity();}
      service.vault.data.previousCoreId=oldId;service.vault.data.activeCoreId=id;await service.vault.save({markBackup:true});service.emit('change');
    }catch(e){service.runtime.core=old;service.vault.data.activeCoreId=oldId;if(running&&raw){await service.runtime.stop();await service.runtime.start(raw,settings,chain,selections);}throw e;}
  }
  async remove(id){
    if(id==='bundled'||id===(this.service.vault.data.activeCoreId??'bundled')||id===this.service.vault.data.previousCoreId)throw new Error('内置、当前或上一可用内核会保留用于恢复');
    if(!/^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(id))throw new Error('版本标识无效');
    await fs.rm(path.join(this.root,`${id}.exe`),{force:true});await fs.rm(path.join(this.root,`${id}.json`),{force:true});
  }
}
