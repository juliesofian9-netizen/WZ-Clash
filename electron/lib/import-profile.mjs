import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import YAML from 'yaml';
import {Runtime} from './runtime.mjs';
import {atomicWrite} from './storage.mjs';
import {parseConfig,LIMIT} from './config.mjs';

const scheme=/^(ss|ssr|vmess|vless|trojan|hysteria2|hy2|hysteria|tuic|socks5?|https?|anytls|wireguard|ssh):\/\//i;
export function unwrapNodeList(raw){
  let text=String(raw??'').replace(/^\uFEFF/,'').trim();
  if(Buffer.byteLength(text)>LIMIT)throw new Error('订阅内容超过 12 MB');
  if(!text||/^\s*</.test(text))throw new Error('订阅返回空内容或网页');
  if(!text.split(/\r?\n/).some(line=>scheme.test(line.trim()))&&/^[A-Za-z0-9+/_=\s-]+$/.test(text)){
    const decoded=Buffer.from(text.replace(/\s/g,''),'base64url').toString('utf8').trim();
    if(decoded.split(/\r?\n/).some(line=>scheme.test(line.trim())))text=decoded;
  }
  const lines=text.split(/\r?\n/).map(line=>line.trim()).filter(line=>line&&!line.startsWith('#'));
  return lines.length&&lines.every(line=>scheme.test(line))?lines.join('\n'):null;
}
function assetFor(kind,bytes,format='yaml'){
  const hash=createHash('sha256').update(kind).update(bytes).digest('hex');
  return {path:`./providers/local-${hash}.${format==='mrs'?'mrs':format==='text'?'txt':'yaml'}`,data:bytes.toString('base64'),kind,format};
}
export async function normalizeIncoming(raw,{existingAssets=[]}={}){
  const list=unwrapNodeList(raw);
  if(list){
    const asset=assetFor('proxy',Buffer.from(list));
    const config={'proxy-providers':{'WZ 导入节点':{type:'file',path:asset.path,'health-check':{enable:false}}},'proxy-groups':[{name:'WZ 节点选择',type:'select',use:['WZ 导入节点']}],rules:['MATCH,WZ 节点选择']};
    return {raw:YAML.stringify(config),sourceText:String(raw),format:'uri',localAssets:[asset],linkCount:list.split('\n').length};
  }
  const config=parseConfig(raw),assets=[];
  for(const kind of ['proxy','rule'])for(const provider of Object.values(config[`${kind}-providers`]??{})){
    if(provider.type!=='file')continue;
    const original=provider.path,existing=existingAssets.find(a=>a.originalPath===original||a.path===original);
    if(!existing)throw new Error('此订阅引用了外部本地文件，请使用包含节点或在线提供者的订阅链接');
    assets.push(existing);provider.path=existing.path;
  }
  return {raw:assets.length?YAML.stringify(config):String(raw),sourceText:String(raw),format:'yaml',localAssets:assets};
}
export async function writeProfileAssets(dir,assets,{signal,created}={}){
  for(const asset of assets??[]){
    signal?.throwIfAborted();
    if(!/^\.\/providers\/local-[a-f0-9]{64}\.(yaml|txt|mrs)$/.test(asset.path))throw new Error('配置附件路径无效');
    const dest=path.resolve(dir,asset.path);if(!dest.startsWith(path.resolve(dir)+path.sep))throw new Error('附件路径超出应用目录');
    const bytes=Buffer.from(asset.data,'base64');if(bytes.length>32*1024*1024)throw new Error('配置附件超过大小限制');
    let existed=false;
    if(created){
      const expected=path.basename(dest).slice('local-'.length).split('.')[0];
      const kinds=asset.kind?[asset.kind]:['proxy','rule'];
      if(!kinds.some(kind=>['proxy','rule'].includes(kind)&&createHash('sha256').update(kind).update(bytes).digest('hex')===expected))throw new Error('备份附件与内容摘要不匹配');
      const current=await fs.readFile(dest).catch(error=>{if(error.code!=='ENOENT')throw error;});
      if(current?.equals(bytes))continue;
      existed=Boolean(current);
    }
    await atomicWrite(dest,bytes,{signal});
    if(created&&!existed)created.push(dest);
  }
}
export async function inspectNativeNodeList(profile,{root,resources,signal}){
  if(profile.format!=='uri')return null;
  signal?.throwIfAborted();
  const temporary=path.join(root,'temp',`convert-${randomUUID()}`),logs=[];
  const runtime=new Runtime({root:temporary,resources,adapter:async()=>{throw new Error('格式校验不应修改系统代理');},log:(level,text)=>{if(level==='error')logs.push(text);},changed:()=>{}});
  const cancel=()=>runtime.cancelStarting();
  signal?.addEventListener('abort',cancel,{once:true});
  try{
    await writeProfileAssets(runtime.dir,profile.localAssets);
    signal?.throwIfAborted();
    await runtime.start(profile.raw,{port:17979,mode:'global',tun:false,systemProxy:false},{enabled:false});
    signal?.throwIfAborted();
    const provider=await runtime.api(`/providers/proxies/${encodeURIComponent('WZ 导入节点')}`,'GET',undefined,6000,signal);
    if(!provider.proxies?.length)throw new Error('节点链接未能转换为可用节点，请检查协议和链接格式');
    return {nodes:provider.proxies.length,ignored:Math.max(0,profile.linkCount-provider.proxies.length)};
  }finally{
    signal?.removeEventListener('abort',cancel);
    await runtime.stop();
    if(!path.resolve(temporary).startsWith(path.join(path.resolve(root),'temp')+path.sep))throw new Error('Unexpected validation path');
    await fs.rm(temporary,{recursive:true,force:true});
  }
}
