import {randomUUID} from 'node:crypto';
import {parseConfig,summarize} from './config.mjs';
import {Runtime,freePort} from './runtime.mjs';
import {redact} from './storage.mjs';
import {productConfig,productRequest,proxyNodes,retainEndpointNames,residentialNode,sendProductRequest,productAlias,productSelector} from './proxy-products.mjs';

export const productActions=new Set(['refreshProxyProduct','rotateProxyProduct','replaceProxyProduct','setProxyProductPort','setProxyProductRouting','activateProxyProduct','saveProxyProductLanding','testProxyProduct','callProxyApi']);

export class ProxyProductManager {
  constructor(service) {
    this.service=service;
    this.configs=new Map();
  }
  nodes(profile) {
    const cached=this.configs.get(profile.id);
    if(cached?.raw===profile.raw)return cached.nodes;
    const nodes=parseConfig(profile.raw).proxies;
    this.configs.set(profile.id,{raw:profile.raw,nodes});
    return nodes;
  }
  summaries() {
    const profiles=this.service.vault.data.profiles.filter(profile=>profile.proxyProduct);
    for(const id of this.configs.keys())if(!profiles.some(profile=>profile.id===id))this.configs.delete(id);
    return profiles.map(profile=>{
      const {kind,feed,localPort,portNode,session,routing}=profile.proxyProduct;
      return {id:profile.id,name:profile.name,kind,localPort,portNode,routeTarget:routing?productAlias(profile.id):undefined,canRotate:!!session,feed:feed?{host:new URL(feed.url).hostname,interval:feed.interval,via:feed.via,scheme:feed.scheme}:undefined,updatedAt:profile.updatedAt,error:profile.error,
        nodes:this.nodes(profile).map(({name,type,tls,username})=>({name,type:tls&&type==='http'?'https':type,authenticated:!!username}))};
    });
  }
  async extract(feed,signal) {
    const response=await sendProductRequest(feed,this.service.runtime,signal,256*1024);
    if(response.status<200||response.status>=300)throw new Error(`提取 API 返回 HTTP ${response.status}`);
    return proxyNodes(response.text,feed.scheme);
  }
  async refresh(profile,signal) {
    const {service}=this,feed=profile.proxyProduct.feed;
    if(!feed)throw new Error('这份出口通过粘贴导入，可在出口库替换端点');
    try {
      const nodes=await this.extract(feed,signal);
      await this.replace(profile,nodes,{signal});
    } catch(error) {
      if(signal.aborted||error.code==='WZ_CANCELLED')throw error;
      const current=service.vault.data.profiles.find(item=>item.id===profile.id);
      Object.assign(current,{lastAttempt:Date.now(),error:redact(error.message)});
      await service.vault.save();
      service.emit('change');
      throw error;
    }
  }
  async refreshDue(signal) {
    if(!this.service.vault.data.settings.autoUpdate)return;
    for(const profile of this.service.vault.data.profiles) {
      if(signal.aborted)return;
      const feed=profile.proxyProduct?.feed;
      if(feed?.interval&&Date.now()-(profile.lastAttempt??profile.updatedAt)>=feed.interval*60000) {
        await this.refresh(profile,signal).catch(error=>{if(!signal.aborted)this.service.log('warn','住宅代理提取失败，继续使用上次清单：'+error.message);});
      }
    }
  }
  async replace(profile,nodes,{signal,session=profile.proxyProduct.session,feed=profile.proxyProduct.feed}={}) {
    nodes=retainEndpointNames(nodes,this.nodes(profile));
    const raw=productConfig(nodes),summary=summarize(parseConfig(raw));
    const service=this.service;
    await service.runtime.validate(raw,service.vault.data.settings,{enabled:false},{signal});
    await service.transaction(()=>{
      const portNode=nodes.some(node=>node.name===profile.proxyProduct.portNode)?profile.proxyProduct.portNode:nodes[0].name;
      Object.assign(profile,{raw,sourceText:raw,...summary,updatedAt:Date.now(),lastAttempt:Date.now(),error:'',proxyProduct:{...profile.proxyProduct,portNode,session,feed}});
    },{apply:service.active()?.id===profile.id,signal});
  }
  async command(action,payload,signal) {
    const {service}=this;
    if(action==='callProxyApi') {
      this.lastResponse=null;
      const response=await sendProductRequest(productRequest(payload),service.runtime,signal,8*1024*1024,{binary:true});
      const contentType=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()??'';
      const isText=!contentType||/^(text\/|application\/(?:json|[^/]+\+json|xml|[^/]+\+xml|javascript|x-ndjson))/.test(contentType);
      const id=randomUUID();
      this.lastResponse={id,data:response.data,contentType};
      return {id,status:response.status,contentType,size:response.data.length,text:isText?response.data.subarray(0,256*1024).toString('utf8'):undefined,truncated:isText&&response.data.length>256*1024};
    }
    const profile=service.vault.data.profiles.find(item=>item.id===payload.id&&item.proxyProduct);
    if(!profile)throw new Error('该代理来源已不存在');
    if(action==='refreshProxyProduct')return this.refresh(profile,signal);
    if(action==='replaceProxyProduct') {
      const feed=payload.entry==='api'?productRequest(payload,{extract:true}):null;
      const nodes=feed?await this.extract(feed,signal):proxyNodes(payload.text,payload.scheme);
      return this.replace(profile,nodes,{signal,session:null,feed});
    }
    if(action==='rotateProxyProduct') {
      if(!profile.proxyProduct.session)throw new Error('该代理来源使用服务商分配的会话');
      const {nodes,session}=residentialNode(profile.proxyProduct.session);
      return this.replace(profile,nodes,{signal,session});
    }
    const node=this.nodes(profile).find(item=>item.name===payload.node);
    if(action==='setProxyProductPort') {
      const port=payload.port;
      if(port!==0&&(!Number.isInteger(port)||port<1024||port>65535||!node))throw new Error('请选择出口节点并填写 1024–65535 的端口');
      const {settings,profiles}=service.vault.data,runtime=service.runtime;
      if(port&&(port===settings.port||port===runtime.status.port&&runtime.status.phase==='running'||port===runtime.status.controllerPort&&runtime.status.phase==='running'||profiles.some(item=>item!==profile&&item.proxyProduct?.localPort===port)))throw new Error('该端口已被 WZ Clash 中的其他入口使用');
      if(port&&port!==profile.proxyProduct.localPort)await freePort(port,1);
      return service.transaction(()=>{Object.assign(profile.proxyProduct,{localPort:port,portNode:node?.name??profile.proxyProduct.portNode});},{apply:false,signal});
    }
    if(action==='setProxyProductRouting') {
      if(typeof payload.enabled!=='boolean'||payload.enabled&&!node)throw new Error('请选择用于分流的出口节点');
      return service.transaction(data=>{
        const product=profile.proxyProduct;
        product.routing=payload.enabled;
        if(payload.enabled)product.portNode=node.name;
        else for(const rule of data.customRules)if(rule.target===productAlias(profile.id))rule.enabled=false;
      },{apply:false,signal});
    }
    if(!node)throw new Error('该代理端点已不存在');
    if(action==='activateProxyProduct') {
      return service.transaction(data=>{
        if(data.activeId!==profile.id){data.activeId=profile.id;data.chain.enabled=false;data.selections={};}
        data.selections[productSelector]=node.name;
        if(data.settings.mode==='global')data.selections.GLOBAL=productSelector;
      },{signal});
    }
    if(action==='saveProxyProductLanding') {
      const {type,server,port,tls,username,password}=node;
      const name=`${profile.name} · ${node.name}`.slice(0,80);
      const existing=service.vault.data.landings.find(item=>item.name===name&&item.server===server&&item.port===port&&item.type===type);
      return service.advanced.command('saveLanding',{id:existing?.id,name,type,server,port,tls,username,password});
    }
    return this.test(node,signal);
  }
  async test(node,signal) {
    const service=this.service,settings=service.vault.data.settings;
    const root=service.root+'/temp/isp-probe-'+randomUUID();
    const runtime=new Runtime({root,resources:service.resources,adapter:async()=>{throw new Error('独立出口检测不会接入系统代理');},log:()=>{},changed:()=>{},warmupOnStart:false});
    runtime.core=service.runtime.core;
    const abort=()=>runtime.cancelStarting();
    signal.addEventListener('abort',abort,{once:true});
    try {
      signal.throwIfAborted();
      await runtime.start(productConfig([node]),{...settings,port:18139,systemProxy:false,tun:false,allowLan:false,mode:'rule',serviceMode:'direct'},{enabled:false});
      const timeout=settings.testTimeout??5000;
      const query=`/delay?url=${encodeURIComponent(settings.testUrl)}&timeout=${timeout}`;
      const result=await runtime.api(`/proxies/${encodeURIComponent(node.name)}${query}`,'GET',undefined,timeout+1500,signal);
      if(!result?.delay)throw new Error('出口未通过检测');
      return result;
    } finally {
      signal.removeEventListener('abort',abort);
      try {await runtime.stop();}
      finally {await service.removePreviewFiles(root);}
    }
  }
}
