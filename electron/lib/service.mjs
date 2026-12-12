import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {isDeepStrictEqual} from 'node:util';
import { Vault, defaults, atomicWrite, cleanManaged, cacheUsage, redact } from './storage.mjs';
import { Runtime } from './runtime.mjs';
import { parseConfig, summarize, subscriptionInfo, subscriptionURL,providerAssets,defaultProxyGroup } from './config.mjs';
import { downloadText,downloadBytes,cancelled } from './net.mjs';
import YAML from 'yaml';
import { systemProxy,recoverProxyLeases } from './sysproxy.mjs';
import {effectiveConfig} from './enhancements.mjs';
import {normalizeIncoming,writeProfileAssets,inspectNativeNodeList,unwrapNodeList} from './import-profile.mjs';
import {AdvancedController,UNKNOWN} from './advanced.mjs';
import {connectionSettings,updatedSettings,runtimeSettings} from './settings.mjs';
import {LogStore} from './log-store.mjs';
import {Statistics} from './statistics.mjs';
import {CoreManager} from './core-manager.mjs';
import {NativeServiceClient} from './service-client.mjs';
import {ConnectionLifecycle} from './lifecycle.mjs';
import {GeodataManager} from './geodata.mjs';
import {checkedFallback,defaultPolicy,defaultSelector,fallbackCatalog,fallbackName} from './fallback-routes.mjs';
import {autoFront,priorityFront,providerFront,profilePrefix,chosenProfiles,checkedResolver} from './route-options.mjs';
import {LandingSources,sourceSummary} from './landing-sources.mjs';
import {exitCatalog} from './subscription-exits.mjs';
import {NodeChecks} from './node-checks.mjs';
import {ProxyProductManager,productActions} from './proxy-product-manager.mjs';
import {productAlias} from './proxy-products.mjs';

const cancellableCommands = new Set([
  'connect', 'connectionMode', 'checkConnectivity', 'prepareNodes', 'importURL', 'refresh', 'refreshAll', 'downloadCore',
  'updateGeodata', 'testLanding', 'checkAppUpdate', 'webdavList', 'webdavBackup', 'webdavRestore', 'loadFallbackCatalog',
  'refreshProxyProduct','replaceProxyProduct','testProxyProduct','callProxyApi','saveExitSource','refreshExitSource'
]);
const immediateCommands = new Set([
  'cancelOperation', 'cancelTests', 'rules', 'providers', 'coreList', 'geodataInfo',
  'appUpdateInfo', 'backups', 'profileDetails', 'configuration', 'previewEnhancements',
  'serviceInfo','cancelNodeChecks'
]);

export class WZService extends EventEmitter {
  constructor({root,resources,codec,adapter,recovery,connectionHealth,version='1.0.0'}) {
    super(); this.root=root;this.resources=resources;this.version=version;
    this.vault=new Vault(root,codec);this.logs=[];this.serial=Promise.resolve();this.proxyAdapter=adapter??systemProxy;this.downloads=new Set();this.delayControllers=new Set();
    this.operations = new AbortController();
    this.disconnectGeneration=0;
    this.delayRequests = 0;
    this.nativeService=adapter||process.platform!=='win32'?null:new NativeServiceClient(root,resources);
    this.runtime=new Runtime({root,resources,adapter:this.proxyAdapter,nativeService:this.nativeService,recovery,log:(level,text)=>this.log(level,text),changed:()=>{this.statistics?.observe(this.runtime.status,this.accountingProfile??this.active());this.emit('change');},prepareAssets:(raw,options)=>this.ensureProviderAssets(raw,options),onFault:context=>this.lifecycle.fault(context),bindManaged:true});
    this.advanced=new AdvancedController(this);
    this.logStore=new LogStore(root,codec);
    this.cores=new CoreManager(this);
    this.lifecycle=new ConnectionLifecycle(this,{monitor:!adapter,...connectionHealth});this.geodata=new GeodataManager(this);
    this.proxyProducts=new ProxyProductManager(this);
    this.landingSources=new LandingSources(this);
    this.nodeChecks=new NodeChecks(this);
  }
  log(level,text) {
    const entry={id:randomUUID(),time:Date.now(),level,text:redact(text).slice(0,3000)};
    this.logs.push(entry);if(this.logs.length>400)this.logs.splice(0,this.logs.length-400);
    this.logStore?.add(entry);
    this.emit('log',entry);this.emit('change');
  }
  async init() {
    this.logs=await this.logStore.read();
    const recovered=await recoverProxyLeases(this.root,this.proxyAdapter);
    await fs.rm(this.runtime.runtimeFile,{force:true});
    await this.vault.open();
    try{this.runtime.core=await this.cores.resolve(this.vault.data.activeCoreId);}catch(e){this.vault.data.activeCoreId='bundled';this.log('warn','已回到内置内核：'+e.message);}
    this.statistics=new Statistics(this.vault.data.stats);
    try{this.effectiveRaw=await effectiveConfig(this.vault.data);}catch(e){this.configurationError=redact(e.message);this.log('error',this.configurationError);}
    if(recovered)this.log('warn','检测到上次异常退出，已恢复原系统代理设置');
    if(this.vault.data.settings.autoClean)await this.clean();
    this.scheduler=setInterval(()=>void this.enqueue(async signal=>{
      await this.updateDue(signal);
      if (!signal.aborted) await this.proxyProducts.refreshDue(signal);
      if (!signal.aborted) await this.landingSources.refreshDue(signal);
      if (!signal.aborted) await this.autoBackupDue(signal);
    }, 'maintenance').catch(e=>this.log('warn',e.message)),60000);
    this.cleanTimer=setInterval(()=>void this.enqueue(()=>this.vault.data.settings.autoClean?this.clean():null).catch(()=>{}),6*3600000);
    this.statisticsTimer=setInterval(()=>void this.enqueue(()=>this.persistStatistics()).catch(()=>{}),60000);
    this.log('info','WZ Clash 已就绪，导入订阅后即可连接');
  }
  enqueue(fn, action) {
    if (action === 'maintenance') {
      if (this.maintenance) return this.maintenance.pending;
      const controller = new AbortController();
      const signal = AbortSignal.any([this.operations.signal, controller.signal]);
      const pending = this.enqueue(async () => {
        if (!signal.aborted && !this.closing) await fn(signal);
      }).finally(() => { this.maintenance = null; });
      this.maintenance = {controller, pending};
      return pending;
    }
    if (action === 'connect') this.maintenance?.controller.abort(cancelled());
    if (action === 'disconnect' || action === 'quit') this.interruptConnection();
    const signal = this.operations.signal;
    const result=this.serial.then(() => {
      if (cancellableCommands.has(action)) signal.throwIfAborted();
      return fn(signal);
    });
    this.serial=result.catch(()=>{});
    return result;
  }
  async dispatch(action, payload={}, task=signal=>this.command(action,payload,signal)) {
    if (immediateCommands.has(action)) return this.command(action,payload);
    if (action === 'testNode') {
      if (this.delayRequests >= 4) throw new Error('已有四个延迟测试正在进行');
      this.delayRequests++;
      try { return await this.command(action,payload); }
      finally { this.delayRequests--; }
    }
    return this.enqueue(task,action);
  }
  // Only send the fields rendered by the three pages. Connection histories, scripts,
  // authentication fields and diagnostics never belong in periodic UI messages.
  workspaceState(){
    const data=this.vault.data;
    const {theme,fontSize,mode,port,tun}=data.settings;
    const {enabled,upstream,upstreamProvider,hops,strategy}=data.chain;
    const {phase,startedAt,activeExitId,activeFront,systemProxy,proxyWarning,restorePending,
      network,networkCheckedAt,networkDelay,upSpeed,downSpeed}=this.runtime.status;
    const profiles=data.profiles.map(({id,name,source,url,nodes,usage,updatedAt,error})=>{
      let urlHost;
      if(url)try{urlHost=new URL(url).hostname;}catch{}
      return {id,name,source,urlHost,nodes,usage,updatedAt,error:!!error};
    });
    const profile=this.active(),raw=this.effectiveRaw??profile?.raw;
    const cached=this.workspaceCatalog;
    if(!cached||cached.id!==profile?.id||cached.raw!==raw||cached.providers!==this.routeProviders){
      this.workspaceCatalog={id:profile?.id,raw,providers:this.routeProviders,
        groups:this.upstreams().filter(item=>item.group),catalog:this.routeCatalog()};
    }
    return {
      version:this.version,...(process.platform==='win32'?{}:{host:process.platform}),profiles,activeId:data.activeId,selectedProfileIds:chosenProfiles(data),nodeChecks:this.nodeChecks.last,
      selections:data.selections,frontChoice:data.frontChoice??null,resolverChoice:data.resolverChoice??null,
      settings:{theme,fontSize,mode,port,tun},dnsOverride:{enabled:!!data.dnsOverride?.enabled},
      chain:{enabled,upstream,upstreamProvider,strategy,hops:hops?.map(({id})=>({id}))},
      runtime:{phase,startedAt,port:this.runtime.status.port,activeExitId,activeFront,systemProxy,proxyWarning,
        restorePending,network,networkCheckedAt,networkDelay,upSpeed,downSpeed},
      upstreams:this.workspaceCatalog.groups,fallbackCatalog:this.workspaceCatalog.catalog,
      reconnect:this.lifecycle.state,landings:data.landings.map(sourceSummary),activeLandingId:data.activeLandingId
    };
  }
  state() {
    const data=this.vault.data;
    return {
      version:this.version,platform:process.platform,profiles:data.profiles.map(({raw,url,sourceText,localAssets,fallbackRoutes,proxyProduct,...p})=>({...p,urlHost:url?new URL(url).hostname:undefined})),
      activeId:data.activeId,selections:data.selections,selectedProfileIds:chosenProfiles(data),frontChoice:data.frontChoice??null,resolverChoice:data.resolverChoice??null,settings:data.settings,chain:{...data.chain,landing:{...sourceSummary(data.chain.landing),username:'',password:''},hops:data.chain.hops?.map(sourceSummary)},runtime:{...this.runtime.status},logs:this.logs,
      upstreams:this.upstreams(),storage:this.storage??{bytes:0,files:0},lastCleanup:this.lastCleanup,
      fallbackRoutes:this.active()?.fallbackRoutes??[],fallbackCatalog:this.routeCatalog(),reconnect:this.lifecycle.state,proxyProducts:this.proxyProducts.summaries(),primaryPolicy:this.primaryPolicy(),
      landings:data.landings.map(sourceSummary),activeLandingId:data.activeLandingId,favorites:data.favorites.filter(key=>key.startsWith(`${data.activeId}::`)).map(key=>key.slice(`${data.activeId}::`.length)),customRules:data.customRules,enhancements:data.enhancements,dnsOverride:data.dnsOverride,stats:this.statistics?.snapshot()??data.stats,configurationError:this.configurationError??'',
      webdav:{...data.webdav,password:'',backupPassword:'',hasPassword:!!data.webdav.password,hasBackupPassword:!!data.webdav.backupPassword},applicationUpdate:data.applicationUpdate
    };
  }
  active() {return this.vault.data.profiles.find(p=>p.id===this.vault.data.activeId);}
  async selectSources(ids,signal){
    const data=this.vault.data;
    if(!Array.isArray(ids)||new Set(ids).size!==ids.length||ids.some(id=>!data.profiles.some(p=>p.id===id)))throw new Error('选中的订阅已变化，请重新选择');
    if(!ids.length&&this.runtime.status.phase!=='stopped')throw new Error('请先断开连接，再取消全部订阅');
    const selected=chosenProfiles(data);
    if(ids.length===selected.length&&ids.every(id=>selected.includes(id)))return;
    return this.transaction(d=>this.applySourceSelection(d,ids),{signal});
  }
  async applySourceSelection(d,ids){
    const previous=d.activeId,id=ids.includes(previous)?previous:ids[0]??null;
    const previousOwner=d.profiles.find(p=>p.id!==previous&&[d.chain.upstream,d.chain.upstreamProvider].some(v=>v?.startsWith(profilePrefix(p))))?.id??previous;
    d.activeId=id;d.enhancements.mergedProfileIds=ids.filter(x=>x!==id);
    if(id!==previous)d.selections={};
    let name=d.chain.upstream,provider=d.chain.upstreamProvider;
    if(previousOwner===id&&previousOwner!==previous&&id){
      const prefix=profilePrefix(d.profiles.find(p=>p.id===id));
      if(name?.startsWith(prefix))name=name.slice(prefix.length);if(provider?.startsWith(prefix))provider=provider.slice(prefix.length);
    }
    const raw=await effectiveConfig({...d,frontChoice:null});
    const cfg=raw?parseConfig(raw):{},names=new Set([...(cfg.proxies??[]),...(cfg['proxy-groups']??[])].map(p=>p.name));
    if(d.frontChoice?.mode==='priority'){
      const before=d.frontChoice.members;
      const retained=before.flatMap(item=>{
        const owner=d.profiles.find(p=>p.id!==previous&&[item.name,item.provider].some(v=>v?.startsWith(profilePrefix(p))))?.id??previous;
        if(!ids.includes(owner))return [];
        const from=owner===id&&owner!==previous?profilePrefix(d.profiles.find(p=>p.id===owner)):'';
        const unprefix=v=>from&&v?.startsWith(from)?v.slice(from.length):v;
        const member={name:unprefix(item.name),...(item.provider?{provider:unprefix(item.provider)}:{})};
        return (member.provider?Object.hasOwn(cfg['proxy-providers']??{},member.provider):names.has(member.name))?[member]:[];
      });
      if(retained.length){d.frontChoice={mode:'priority',members:retained};d.chain.upstream=priorityFront;delete d.chain.upstreamProvider;return;}
    }
    if(d.frontChoice?.mode==='auto'||!ids.includes(previousOwner)||(!provider&&!names.has(name))||(provider&&!Object.hasOwn(cfg['proxy-providers']??{},provider))){
      d.frontChoice={mode:'auto'};d.chain.upstream=autoFront;delete d.chain.upstreamProvider;
    }else{
      d.chain.upstream=name;d.chain.upstreamProvider=provider;
      if(d.frontChoice)d.frontChoice={mode:'node',name,...(provider?{provider}:{})};
    }
  }
  async selectFront(payload,signal){
    const data=this.vault.data;
    if(!this.active())throw new Error('请先选择订阅');
    let choice;
    if(payload.mode==='auto')choice={mode:'auto'};
    else if(payload.mode==='priority'){
      if(!Array.isArray(payload.members)||!payload.members.length)throw new Error('请至少选择一个前置节点');
      const catalog=this.routeCatalog(),key=n=>JSON.stringify([n.provider??'',n.name]),known=new Set(catalog.nodes.map(key)),seen=new Set();
      const members=payload.members.map(n=>{
        if(!n||!known.has(key(n))||seen.has(key(n)))throw new Error('候选节点已变化或重复');
        seen.add(key(n));return {name:n.name,...(n.provider?{provider:n.provider}:{})};
      });
      choice={mode:'priority',members};
    }else{
      const {name,provider}=payload,catalog=this.routeCatalog();
      if(payload.mode!=='node'||typeof name!=='string'||[autoFront,priorityFront,providerFront,'GLOBAL'].includes(name)||!catalog.nodes.some(n=>n.name===name&&n.provider===provider)&&!(provider===undefined&&this.upstreams().some(n=>n.group&&n.name===name)))throw new Error('请选择当前订阅中的节点');
      choice={mode:'node',name,...(provider?{provider}:{})};
    }
    return this.transaction(d=>{
      d.frontChoice=choice;d.chain.upstream=choice.mode==='auto'?autoFront:choice.mode==='priority'?priorityFront:choice.name;d.chain.upstreamProvider=choice.provider;
      delete d.selections.GLOBAL;delete d.selections[autoFront];delete d.selections[priorityFront];delete d.selections[providerFront];
    },{signal});
  }
  activeConfig() {
    const active=this.active();
    if(!active)return null;
    const raw=this.effectiveRaw??active.raw;
    if(this.parsedConfig?.raw!==raw)this.parsedConfig={raw,config:parseConfig(raw)};
    return this.parsedConfig.config;
  }
  upstreams() {
    try{const c=this.activeConfig();if(!c)return [];return [...(c['proxy-groups']??[]).filter(p=>!p.hidden&&p.name!=='GLOBAL').map(p=>({name:p.name,type:p.type,group:true})),...(c.proxies??[]).filter(p=>!/^WZ-ISP-[a-f0-9]{12}$/.test(p.name)).map(p=>({name:p.name,type:p.type,group:false}))];}catch{return [];}
  }
  routeCatalog(providers) {
    const profile=this.active();
    if(!profile||profile.proxyProduct)return {targets:[],nodes:[],providerCount:0};
    try {
      const cache=this.routeProviders;
      const config=this.activeConfig();
      const current=cache?.id===profile.id&&(cache.raw===(this.effectiveRaw??profile.raw)||
        isDeepStrictEqual(cache.definitions,config['proxy-providers']??{}));
      return fallbackCatalog(config,providers??(current?cache.providers:undefined));
    }
    catch{return {targets:[],nodes:[],providerCount:0};}
  }
  async refreshRouteProviders(runtime,signal){
    const profile=this.active(),raw=this.effectiveRaw??profile?.raw;
    if(!profile)return this.routeCatalog();
    const result=await runtime.api('/providers/proxies','GET',undefined,6000,signal);
    const providers=Object.fromEntries(Object.entries(result.providers??{}).map(([name,p])=>[
      name,{proxies:(p.proxies??[]).map(({name,type})=>({name,type}))}
    ]));
    if(this.active()?.id!==profile.id||(this.effectiveRaw??this.active().raw)!==raw)return this.routeCatalog();
    const signature=JSON.stringify(providers),previous=this.routeProviders;
    const definitions=structuredClone(this.activeConfig()['proxy-providers']??{});
    this.routeProviders={id:profile.id,raw,definitions,providers,signature,time:Date.now()};
    if(previous?.raw!==raw||previous?.signature!==signature)this.emit('change');
    return this.routeCatalog(providers);
  }
  primaryPolicy() {
    try {
      const config=this.activeConfig();
      if(!config)return '';
      if(this.vault.data.settings.mode==='direct')return 'DIRECT';
      if(this.vault.data.chain.enabled&&this.vault.data.chain.routeAll!==false)return 'WZ 落地出口';
      const match=config.rules?.find(rule=>/^MATCH\s*,/i.test(rule.trim()));
      return match?.split(',')[1]?.trim()??config['proxy-groups']?.[0]?.name??defaultSelector;
    } catch {return '';}
  }
  async transaction(change,{apply=true,restart=false,signal}={}) {
    signal?.throwIfAborted();
    if(apply)await this.stopPreview();
    if(this.statistics)this.vault.data.stats=this.statistics.persisted();
    const before=structuredClone(this.vault.data),beforeRaw=this.effectiveRaw;
    const wasRunning=this.runtime.status.phase==='running';
    const disconnectGeneration=this.disconnectGeneration;
    this.accountingProfile=this.active();
    let runtimeTouched=false, pendingBackup;
    try {
      signal?.throwIfAborted();
      await change(this.vault.data);
      const profile=this.active();
      const raw=await effectiveConfig(this.vault.data);const changed=raw!==beforeRaw;
      if(changed&&!apply)await this.stopPreview();
      signal?.throwIfAborted();
      if((apply||changed) && profile) {
        if(wasRunning && before.activeId!==profile.id)await this.runtime.poll();
        if(wasRunning && restart) {
          await this.runtime.validate(raw,this.vault.data.settings,this.vault.data.chain,{signal});
          await this.ensureProviderAssets(raw,{signal});
          runtimeTouched=true;await this.runtime.stop();
          signal?.throwIfAborted();
          if(disconnectGeneration!==this.disconnectGeneration)throw cancelled();
          await this.runtime.start(raw,this.vault.data.settings,this.vault.data.chain,this.vault.data.selections);
        }
        else if(wasRunning){runtimeTouched=true;await this.runtime.reload(raw,this.vault.data.settings,this.vault.data.chain,this.vault.data.selections,signal);}
        else await this.runtime.validate(raw,this.vault.data.settings,this.vault.data.chain,{signal});
      }
      signal?.throwIfAborted();
      pendingBackup=await this.vault.backup(before,{prune:false,signal});
      await this.vault.save({signal,markBackup:true});
      this.effectiveRaw=raw;
      this.configurationError='';
      if(before.activeId!==this.vault.data.activeId||before.profiles.length!==this.vault.data.profiles.length||
        before.profiles.some((p,i)=>p.raw!==this.vault.data.profiles[i]?.raw)||
        !isDeepStrictEqual(chosenProfiles(before),chosenProfiles(this.vault.data)))this.nodeChecks.reset();
    } catch(e) {
      if(pendingBackup)await fs.rm(pendingBackup,{force:true}).catch(()=>{});
      this.vault.data=before;
      this.effectiveRaw=beforeRaw;
      const old=this.active();
      if(wasRunning&&runtimeTouched&&disconnectGeneration!==this.disconnectGeneration){
        await this.runtime.stop();
      }else if(wasRunning && runtimeTouched && old) {
        try {
          if(this.runtime.status.phase==='running'&&!restart)await this.runtime.reload(beforeRaw??old.raw,before.settings,before.chain,before.selections);
          else {await this.runtime.stop();await this.runtime.start(beforeRaw??old.raw,before.settings,before.chain,before.selections);}
          this.log('warn','新配置未能应用，已恢复上一个可用配置');
        }catch{await this.runtime.stop();this.log('error','恢复旧配置失败，已断开连接并恢复系统代理');}
      }
      throw e;
    } finally {
      this.accountingProfile=undefined;
    }
    // Only update connection intent after a successful commit, never during rollback.
    if(!this.active()&&(this.lifecycle.requested||this.lifecycle.resumeRequested))this.lifecycle.cancel();
    else if(wasRunning&&runtimeTouched&&(restart||this.runtime.status.network==='unknown')&&this.runtime.status.phase==='running'&&
            this.lifecycle.requested&&!this.lifecycle.suspendedNow&&disconnectGeneration===this.disconnectGeneration){
      this.lifecycle.connected();
    }
    this.statistics?.observe(this.runtime.status,this.active());
    await this.vault.pruneBackups().catch(error=>this.log('warn','旧快照清理失败：'+error.message));
    this.emit('change');
  }
  async download(url,{signal,...options}={}) {
    if(this.closing)throw Object.assign(new Error('操作已取消'),{code:'WZ_CANCELLED'});
    const controller=new AbortController();this.downloads.add(controller);
    const requestSignal=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
    try{return await this.downloadUsing(url,requestSignal,options);}finally{this.downloads.delete(controller);}
  }
  cancelPendingDownloads() {
    this.nodeChecks.cancel();
    this.operations.abort(cancelled());
    this.operations = new AbortController();
    this.previewAbort?.abort();this.previewRuntime?.cancelStarting();
    this.advanced?.probeRuntime?.cancelConnectivity();this.advanced?.probeRuntime?.cancelStarting();
    for(const controller of this.downloads)controller.abort();
  }
  interruptConnection() {
    this.disconnectGeneration++;
    this.lifecycle.cancel();
    this.cancelPendingDownloads();
    this.runtime.cancelConnectivity();
    this.runtime.cancelStarting();
  }
  stopPreview(){
    this.previewGeneration=(this.previewGeneration??0)+1;
    clearTimeout(this.previewIdleTimer);
    this.previewAbort?.abort();
    const preview=this.previewRuntime;this.previewRuntime=null;
    preview?.cancelStarting();preview?.cancelConnectivity();
    if(this.previewStopPromise)return this.previewStopPromise;
    const pending=this.previewPromise;
    const stopping=(async()=>{if(pending)await pending.catch(()=>{});if(preview){await preview.stop();await this.removePreviewFiles(preview.root);}})();
    this.previewStopPromise=stopping;
    void stopping.finally(()=>{if(this.previewStopPromise===stopping)this.previewStopPromise=null;}).catch(()=>{});
    return stopping;
  }
  async removePreviewFiles(root){
    const base=path.resolve(this.root,'temp');
    if(path.resolve(root).startsWith(base+path.sep))await fs.rm(root,{recursive:true,force:true}).catch(()=>{});
  }
  async preview(){
    if(this.closing)throw cancelled();
    if(this.previewStopPromise)await this.previewStopPromise;
    if(this.closing)throw cancelled();
    if(this.runtime.status.phase==='running')return this.runtime;
    if(this.runtime.status.phase!=='stopped')throw new Error('连接正在处理中，请稍候再检测节点');
    clearTimeout(this.previewIdleTimer);this.previewIdleTimer=setTimeout(()=>void this.stopPreview().catch(()=>{}),120000);this.previewIdleTimer.unref?.();
    if(this.previewRuntime?.status.phase==='running')return this.previewRuntime;
    if(this.previewPromise)return this.previewPromise;
    const generation=this.previewGeneration??0,controller=new AbortController();this.previewAbort=controller;
    const data=structuredClone(this.vault.data);
    const root=path.join(this.root,'temp','node-preview-'+randomUUID());
    const assertCurrent=()=>{if(this.closing||controller.signal.aborted||generation!==(this.previewGeneration??0))throw cancelled();};
    let preview;
    const pending=(async()=>{
      try{
        const raw=await effectiveConfig(data);assertCurrent();if(!raw)throw new Error('请先添加订阅');
        preview=new Runtime({root,resources:this.resources,warmupOnStart:false,adapter:async()=>{throw new Error('节点检测不允许修改系统代理');},log:(level,text)=>{if(level==='error')this.log('warn',text);},changed:()=>{},prepareAssets:(text,options={})=>{
          assertCurrent();
          const signal=options.signal?AbortSignal.any([controller.signal,options.signal]):controller.signal;
          return this.ensureProviderAssets(text,{...options,signal,destination:preview.dir,profiles:data.profiles});
        }});
    preview.core=this.runtime.core;this.previewRuntime=preview;
        await preview.start(raw,{...data.settings,port:18039,mode:'global',systemProxy:false,tun:false,allowLan:false,serviceMode:'direct'},{enabled:false},data.selections);
        assertCurrent();if(this.previewRuntime!==preview)throw cancelled();
        return preview;
      }catch(error){await preview?.stop();await this.removePreviewFiles(root);if(this.previewRuntime===preview)this.previewRuntime=null;throw error;}
    })();
    this.previewPromise=pending;
    void pending.finally(()=>{if(this.previewPromise===pending)this.previewPromise=null;}).catch(()=>{});
    return pending;
  }
  async downloadUsing(url,signal,{proxy:preferredProxy,binary=false,maxBytes,headers,timeout,via='auto'}={}) {
    const loader=binary?downloadBytes:downloadText, options={signal,maxBytes,headers,timeout};
    if(via==='direct'||['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname))return loader(url,options);
    const proxy=preferredProxy??(this.runtime.status.phase==='running'?'http://127.0.0.1:'+this.runtime.status.port:undefined);
    if(via==='proxy'&&!proxy)throw new Error('请先连接 WZ Clash，或选择自动、直连下载');
    if(!proxy)return loader(url,options);
    try{return await loader(url,{...options,proxy});}
    catch(e){
      if(signal.aborted||via==='proxy')throw e;
      this.log('warn','WZ 代理下载失败，正在尝试直连');return loader(url,options);
    }
  }
  validateAsset(asset,data){
    if(!data.length||/^\s*</.test(data.subarray(0,100).toString('utf8')))throw new Error('订阅提供者返回空内容或网页，原配置已保留');
    if(asset.kind==='proxy'&&data.length<=12*1024*1024){const nodes=unwrapNodeList(data.toString('utf8'));if(nodes)return Buffer.from(nodes);}
    if(asset.format==='yaml'){
      const doc=YAML.parseDocument(data.toString('utf8'),{maxAliasCount:50});
      if(doc.errors.length)throw new Error('订阅提供者 YAML 格式无效');
      const value=doc.toJS({maxAliasCount:50});
      if(!Array.isArray(value?.[asset.kind==='rule'?'payload':'proxies']))throw new Error('订阅提供者缺少 payload 或 proxies 列表');
    }
  }
  async ensureProviderAssets(raw,{only,proxy,signal,destination=this.runtime.dir,profiles=this.vault.data.profiles,fresh=false}={}){
    signal?.throwIfAborted();
    await writeProfileAssets(destination,profiles.flatMap(p=>p.localAssets??[]),{signal});
    const assets=providerAssets(raw).filter(p=>!only||p.kind===only);let index=0;const failures=[];
    await Promise.all(Array.from({length:Math.min(3,assets.length)},async()=>{
      while(index<assets.length){
        if(signal?.aborted){failures.push(cancelled());break;}
        const asset=assets[index++],dest=path.resolve(destination,asset.relativePath);
        if(!dest.startsWith(path.resolve(destination)+path.sep))throw new Error('提供者缓存路径超出应用目录');
        try{
          const stat=await fs.lstat(dest).catch(()=>null);
          if(stat?.isFile()&&!stat.isSymbolicLink()&&stat.size>0)continue;
          let bytes;
          if(!fresh&&destination!==this.runtime.dir)bytes=await fs.readFile(path.join(this.runtime.dir,asset.relativePath)).catch(()=>null);
          if(!bytes)bytes=(await this.download(asset.url,{proxy,signal,binary:true,maxBytes:32*1024*1024,headers:asset.headers})).data;
          await atomicWrite(dest,this.validateAsset(asset,bytes)??bytes,{signal});
        }catch(e){failures.push(e);break;}
      }
    }));
    if(failures.length)throw failures[0];
  }
  async addRaw(raw,{name,url,website,autoUpdate=true,intervalHours=24,usage,source='local',enhancements,proxyProduct,signal}={}) {
    signal?.throwIfAborted();
    const incoming=await normalizeIncoming(raw);raw=incoming.raw;
    signal?.throwIfAborted();
    await writeProfileAssets(this.runtime.dir,incoming.localAssets);
    const native=await inspectNativeNodeList(incoming,{root:this.root,resources:this.resources,signal});
    const config=parseConfig(raw);
    await this.runtime.validate(raw,this.vault.data.settings,{enabled:false},{signal});
    const profile={id:randomUUID(),name:(name??'本地配置').trim().slice(0,80)||'未命名订阅',url,raw,intervalHours,usage:usage??{},source,createdAt:Date.now(),updatedAt:Date.now(),lastAttempt:Date.now(),error:'',...summarize(config),format:incoming.format,sourceText:incoming.sourceText,localAssets:incoming.localAssets,...(native?{nodes:native.nodes,ignoredLinks:native.ignored}:{})};
    await this.transaction(data=>{
      if(url && data.profiles.some(p=>p.url===url))throw new Error('该订阅已经存在，请使用更新按钮');
      profile.autoUpdate=!!url&&autoUpdate!==false;if(website)profile.website=website;if(enhancements)profile.enhancements=enhancements;if(proxyProduct)profile.proxyProduct=proxyProduct;
      data.profiles.push(profile);
      if(!data.activeId)data.activeId=profile.id;
    },{apply:false,signal});
    this.log('info',`已导入 ${profile.nodes} 个节点、${profile.groups} 个策略组`);
    return profile.id;
  }
  async refresh(id,manual=true,signal=this.operations.signal) {
    const p=this.vault.data.profiles.find(p=>p.id===id);if(!p?.url)throw new Error('本地配置无需在线更新，请重新导入文件');
    try {
      const result=await this.download(p.url,{signal,headers:p.request?.userAgent?{'User-Agent':p.request.userAgent}:undefined,via:p.request?.via,timeout:p.request?.timeout?+p.request.timeout*1000:undefined});const incoming=await normalizeIncoming(result.text),config=parseConfig(incoming.raw);const info=subscriptionInfo(result.headers);
      signal.throwIfAborted();
      await writeProfileAssets(this.runtime.dir,incoming.localAssets);const native=await inspectNativeNodeList(incoming,{root:this.root,resources:this.resources,signal});
      await this.runtime.validate(incoming.raw,this.vault.data.settings,{enabled:false},{signal});
      await this.transaction(data=>{const target=data.profiles.find(x=>x.id===id);Object.assign(target,{...incoming,usage:info.usage,updatedAt:Date.now(),lastAttempt:Date.now(),error:'',...summarize(config),...(native?{nodes:native.nodes,ignoredLinks:native.ignored}:{})});},{apply:this.vault.data.activeId===id,signal});
      this.log('info','订阅更新完成，配置校验通过');
    }catch(e){
      if(signal.aborted||e.code==='WZ_CANCELLED'){this.log('info','订阅更新已取消');if(manual)throw cancelled();return;}
      const current=this.vault.data.profiles.find(x=>x.id===id);
      current.lastAttempt=Date.now();current.error=redact(e.message);await this.vault.save();this.emit('change');
      this.log('warn',`订阅更新失败，保留上次可用配置：${redact(e.message)}`);if(manual)throw e;
    }
  }
  async updateDue(signal=this.operations.signal) {
    if(!this.vault.data.settings.autoUpdate)return;
    for(const p of this.vault.data.profiles){if(signal.aborted)break;if(p.url&&p.autoUpdate!==false&&Date.now()-(p.lastAttempt??p.updatedAt)>Math.max(1,p.intervalHours)*3600000)await this.refresh(p.id,false,signal);}
  }
  async autoBackupDue(signal=this.operations.signal){
    const options=this.vault.data.webdav;if(!options.autoBackup||!options.url||!options.backupPassword||!this.vault.data.backupPending||Date.now()-(options.lastAttempt??0)<3600000)return;
    const previousAttempt=options.lastAttempt;
    options.lastAttempt=Date.now();await this.vault.save();
    try{await this.advanced.command('webdavBackup',{},signal);options.lastBackup=Date.now();this.vault.data.backupPending=false;await this.vault.save();this.log('info','自动加密备份已上传到 WebDAV');}catch(e){
      this.vault.data.backupPending=true;
      if(signal.aborted){options.lastAttempt=previousAttempt;await this.vault.save();return;}
      this.log('warn','自动备份失败，将于一小时后重试：'+e.message);
    }
  }
  async clean() {
    await this.stopPreview();
    const protectedFiles=new Set();
    for(const profile of this.vault.data.profiles){try{for(const asset of providerAssets(profile.raw))protectedFiles.add(path.resolve(this.runtime.dir,asset.relativePath));}catch{}}
    if(this.effectiveRaw){try{for(const asset of providerAssets(this.effectiveRaw))protectedFiles.add(path.resolve(this.runtime.dir,asset.relativePath));}catch{}}
    for(const profile of this.vault.data.profiles)for(const asset of profile.localAssets??[])protectedFiles.add(path.resolve(this.runtime.dir,asset.path));
    const running=this.runtime.status.phase!=='stopped';
    const result=await cleanManaged(this.root,{running,protectedFiles});
    if(!running){const removed=await this.geodata.prune();result.files+=removed.files;result.bytes+=removed.bytes;}
    await this.vault.pruneBackups();this.storage=await cacheUsage(this.root);this.lastCleanup={...result,time:Date.now()};this.emit('change');return result;
  }
  async groups() {
    if(this.runtime.status.phase!=='running'&&this.previewRuntime?.status.phase!=='running') {
      const p=this.active();if(!p)return [];
      const c=parseConfig(this.effectiveRaw??p.raw);const names=new Map((c.proxies??[]).map(p=>[p.name,p.type]));
      const groups=c['proxy-groups']?.length?c['proxy-groups']:[defaultProxyGroup(c)];
      const catalog=fallbackCatalog(c);
      return groups.filter(g=>!g.hidden).map(g=>{
        const members=[...(g.proxies??[])];
        const uses=g.use??[];
        const aggregate=g['include-all']||g['include-all-providers']||g['include-all-proxies'];
        const filtered=g.filter||g['exclude-filter']||g['exclude-type'];
        let needsProviders=Boolean(aggregate||filtered);
        for(const provider of uses){
          const spec=c['proxy-providers']?.[provider];
          if(!spec||spec.type!=='inline'||spec.filter||spec['exclude-filter']||spec['exclude-type']||filtered){needsProviders=true;continue;}
          for(const node of catalog.nodes.filter(node=>node.provider===provider)){
            if(!members.includes(node.name))members.push(node.name);
            names.set(node.name,node.type);
          }
        }
        const preferred=[this.vault.data.selections[g.name],g['default-selected']].find(name=>members.includes(name));
        const now=preferred??(needsProviders&&this.vault.data.selections[g.name]?'':members[0])??'';
        return {name:g.name,type:g.type,now,needsProviders,nodes:members.map(name=>({name,type:names.get(name)??'策略组',delay:null,alive:true})),offline:true};
      });
    }
    const running=this.runtime.status.phase==='running',runtime=running?this.runtime:this.previewRuntime;
    const {proxies}=await runtime.api('/proxies');
    const profile=this.active(),cached=this.routeProviders;
    if(profile?.fallbackRoutes?.some(route=>route.nodes.some(node=>node.provider)) &&
       (cached?.raw!==this.effectiveRaw||Date.now()-(cached?.time??0)>10000)){
      await this.refreshRouteProviders(runtime).catch(()=>{});
    }
    return Object.values(proxies).filter(p=>!p.hidden&&Array.isArray(p.all)&&(p.name!=='GLOBAL'||this.vault.data.settings.mode==='global')).map(p=>({name:p.name,type:p.type,now:!running&&p.all.includes(this.vault.data.selections[p.name])?this.vault.data.selections[p.name]:p.now,fixed:p.fixed,nodes:p.all.map(name=>({name,type:proxies[name]?.type??'未知',alive:proxies[name]?.alive!==false,delay:proxies[name]?.history?.at(-1)?.delay??null})),offline:!running}));
  }
  async checkSelectionBeforeApply(name){
    if(!this.runtime.verifyBeforeTakeover||!(this.runtime.status.systemProxy||this.runtime.status.phase==='running'&&this.runtime.lastSettings?.tun))return;
    const settings=this.vault.data.settings,timeout=Math.min(settings.testTimeout??5000,5000),controller=new AbortController();
    this.delayControllers.add(controller);
    try{
      const result=await this.runtime.api('/proxies/'+encodeURIComponent(name)+'/delay?url='+encodeURIComponent(settings.testUrl??'https://cp.cloudflare.com/generate_204')+'&timeout='+timeout,'GET',undefined,timeout+1500,controller.signal);
      if(!Number.isFinite(result?.delay)||result.delay<=0)throw new Error('不可用');
    }catch(error){if(controller.signal.aborted)throw cancelled();throw new Error('新节点未通过连接检测，已保留当前节点。可先断开后测速，或选择其他节点。');}
    finally{this.delayControllers.delete(controller);}
  }
  async command(action,payload={},queuedSignal,startOptions) {
    if(typeof action!=='string' || !payload || typeof payload!=='object' || Array.isArray(payload))throw new Error('请求格式错误');
    const signal=queuedSignal??this.operations.signal;
    if(productActions.has(action))return this.proxyProducts.command(action,payload,signal);
    switch(action) {
      case 'selectSources':return this.selectSources(payload.ids,signal);
      case 'selectFront':return this.selectFront(payload,signal);
      case 'selectExitPool':return this.landingSources.select(payload,signal);
      case 'exitCatalog':return exitCatalog(this,payload.profileId);
      case 'measureNodes':case 'updateNodes':return this.nodeChecks.run({profileId:payload.profileId,only:payload.only,refresh:action==='updateNodes'},signal);
      case 'cancelNodeChecks':this.nodeChecks.cancel();return;
      case 'exitDetails':return this.landingSources.details(payload.id);
      case 'saveExitSource':return this.landingSources.save(payload,signal);
      case 'refreshExitSource':return this.landingSources.refresh(payload.id,signal);
      case 'removeExitSource':return this.landingSources.remove(payload.id,signal);
      case 'setResolver':{
        const resolver=checkedResolver(payload.mode,payload.servers);
        return this.transaction(d=>{d.resolverChoice=resolver;d.dnsOverride={...d.dnsOverride,enabled:false};},{signal});
      }
      case 'connect': {
        await this.stopPreview();
        if(!this.active())throw new Error('请先导入订阅或本地配置');
        if(this.runtime.status.phase!=='stopped')throw new Error('连接正在运行或处理中');
        if(payload.connectionMode!==undefined)await this.command('connectionMode',{mode:payload.connectionMode},signal);
        const raw=await effectiveConfig(this.vault.data);
        signal.throwIfAborted();
        try {
          await this.runtime.start(raw,this.vault.data.settings,this.vault.data.chain,this.vault.data.selections,startOptions);
        } catch(error) {
          if(startOptions||signal.aborted||error.code!=='WZ_UPLINK_UNAVAILABLE'||this.vault.data.settings.autoRecover===false)throw error;
          this.log('warn','出口暂时不可用，已安排自动接续');
          this.lifecycle.waitForUplink(this.runtime.status.port||undefined);
          return;
        }
        this.effectiveRaw=raw;
        this.lifecycle.connected();
        return;
      }
      case 'disconnect':if(!queuedSignal)this.interruptConnection();await this.stopPreview();await this.runtime.stop();return;
      case 'cancelOperation':this.cancelPendingDownloads();return;
      case 'prepareNodes':await this.preview();return this.groups();
      case 'checkConnectivity':return this.runtime.checkConnectivity({signal});
      case 'loadFallbackCatalog': {
        const id=this.active()?.id;
        if(!id||id!==payload.profileId||this.active().proxyProduct)throw new Error('请先切换到要管理的订阅');
        const previewAlreadyInUse=!!(this.previewRuntime||this.previewPromise);
        const runtime=await this.preview();
        try{return await this.refreshRouteProviders(runtime,signal);}
        finally{if(payload.keepPreview===false&&!previewAlreadyInUse&&this.previewRuntime===runtime)await this.stopPreview();}
      }
      case 'saveFallbackRoute':
      case 'deleteFallbackRoute': {
        const profile=this.active();
        if(!profile||profile.id!==payload.profileId||profile.proxyProduct)throw new Error('请先切换到要管理的订阅');
        const routes=profile.fallbackRoutes??[],previous=routes.find(route=>route.id===payload.id);
        if(payload.id&&!previous)throw new Error('备用路由已不存在');
        const route=action==='saveFallbackRoute'?checkedFallback(payload,this.routeCatalog(),previous):null;
        if(route&&routes.some(other=>other.id!==route.id&&(other.name===route.name||other.target===route.target)))throw new Error('名称或策略组已有备用路由，请编辑现有路由');
        return this.transaction(data=>{
          profile.fallbackRoutes=route?[...routes.filter(item=>item.id!==route.id),route]:routes.filter(item=>item!==previous);
          if(route?.enabled) {
            delete data.selections[route.target===defaultPolicy?'GLOBAL':route.target];
            delete data.selections[fallbackName(route)];
          }
          if(previous) {
            const oldName=fallbackName(previous),newName=route&&fallbackName(route);
            for(const [group,name] of Object.entries(data.selections))if(group===oldName||name===oldName)delete data.selections[group];
            for(const rule of data.customRules.filter(item=>item.target===oldName)) {
              if(route?.enabled)rule.target=newName;
              else rule.enabled=false;
            }
            if(data.chain.enabled&&data.chain.upstream===oldName) {
              if(route?.enabled)data.chain.upstream=newName;
              else data.chain.upstream=previous.target===defaultPolicy?this.routeCatalog().targets.find(target=>target!==defaultPolicy)??previous.nodes.find(node=>!node.provider)?.name??'':previous.target;
              if(!data.chain.upstream)data.chain.enabled=false;
            }
          }
        },{signal});
      }
      case 'importURL': {
        if(typeof payload.url!=='string'||payload.url.length>8192)throw new Error('订阅链接无效');
        const url=subscriptionURL(payload.url);const result=await this.download(url,{signal});const info=subscriptionInfo(result.headers);
        return this.addRaw(result.text,{url,name:payload.name||info.name||new URL(url).hostname,website:info.website,usage:info.usage,intervalHours:info.intervalHours,source:'remote',signal});
      }
      case 'refresh':return this.refresh(payload.id,true,signal);
      case 'refreshAll':
        for(const p of this.vault.data.profiles.filter(x=>x.url)){
          signal.throwIfAborted();
          await this.refresh(p.id,false,signal);
        }
        signal.throwIfAborted();
        return;
      case 'activate': {
        if(!this.vault.data.profiles.some(p=>p.id===payload.id))throw new Error('订阅不存在');
        if(this.vault.data.activeId===payload.id)return;
        return this.transaction(data=>{data.activeId=payload.id;data.frontChoice=null;data.enhancements.mergedProfileIds=[];data.chain={...data.chain,enabled:false,upstream:'',upstreamProvider:undefined};data.selections={};});
      }
      case 'editProfile':return this.transaction(data=>{
        const p=data.profiles.find(x=>x.id===payload.id);if(!p)throw new Error('订阅不存在');
        if(typeof payload.name!=='string'||!payload.name.trim())throw new Error('名称不能为空');
        const interval=Number(payload.intervalHours);if(!Number.isFinite(interval)||interval<1||interval>168)throw new Error('更新间隔须为 1–168 小时');
        p.name=payload.name.trim().slice(0,80);p.intervalHours=interval;
      },{apply:false});
      case 'deleteProfile': {
        if(this.vault.data.landings.some(l=>l.subscription?.profileId===payload.id))throw new Error('有落地代理仍引用这份订阅，请先在落地列表中更换或移除。');
        const index=this.vault.data.profiles.findIndex(p=>p.id===payload.id);if(index<0)throw new Error('订阅不存在');
        if(payload.id===this.vault.data.activeId&&this.runtime.status.phase!=='stopped')throw new Error('请先断开连接再删除当前订阅');
        const selected=chosenProfiles(this.vault.data),affected=selected.includes(payload.id);
        return this.transaction(async data=>{
          if(affected){
            const remaining=selected.filter(id=>id!==payload.id);
            // Keep the offline default, but never let a retry switch to an unchecked supplier.
            if(!remaining.length&&data.activeId===payload.id&&!this.lifecycle.requested&&!this.lifecycle.resumeRequested){
              const next=data.profiles.find(p=>p.id!==payload.id);
              if(next)remaining.push(next.id);
            }
            await this.applySourceSelection(data,remaining);
          }
          const [removed]=data.profiles.splice(index,1);
          if(removed.migrationKey)data.migrations=data.migrations.filter(key=>key!==removed.migrationKey);
          if(removed.proxyProduct)for(const rule of data.customRules)if(rule.target===productAlias(removed.id))rule.enabled=false;
        },{apply:affected,signal});
      }
      case 'connectionMode':return this.command('settings',connectionSettings(payload.mode),signal);
      case 'settings': {
        const validated=updatedSettings(this.vault.data.settings,payload);
        const changedKeys=Object.keys(payload).filter(k=>validated[k]!==this.vault.data.settings[k]);if(!changedKeys.length)return;
        const affectsRuntime=changedKeys.some(k=>runtimeSettings.has(k));
        const needsRestart=changedKeys.some(k=>runtimeSettings.has(k)&&!['mode','ipv6','sniffer','tcpConcurrent','unifiedDelay','logLevel'].includes(k));
        await this.transaction(data=>{data.settings=validated;},{apply:affectsRuntime,restart:needsRestart,signal});
        this.lifecycle.settingsChanged();
        return;
      }
      case 'chain': {
        const c=payload;
        if(typeof c.enabled!=='boolean'||typeof c.upstream!=='string'||typeof c.routeAll!=='boolean'||!c.landing||typeof c.landing!=='object')throw new Error('链路配置格式错误');
        const l=c.landing;
        if(!['http','socks5'].includes(l.type)||typeof l.server!=='string'||l.server.length>255||!/^[\w.:[\]-]*$/.test(l.server)||!Number.isInteger(Number(l.port))||+l.port<1||+l.port>65535||typeof l.username!=='string'||typeof l.password!=='string'||l.username.length>256||l.password.length>1024)throw new Error('请填写有效的落地代理地址和端口');
        return this.transaction(data=>{data.chain={enabled:c.enabled,upstream:c.upstream,routeAll:c.routeAll,landing:{type:l.type,server:l.server.trim(),port:+l.port,username:l.username,password:l.password,tls:!!l.tls}};});
      }
      case 'selectNode': {
        if(!['stopped','running'].includes(this.runtime.status.phase))throw new Error('连接正在处理中，请稍候再选择节点');
        const groups=await this.groups();const group=groups.find(x=>x.name===payload.group);
        if(!group||!group.nodes.some(n=>n.name===payload.name))throw new Error('节点不存在');
        if(!['selector','select'].includes(group.type.toLowerCase()))throw new Error('此策略组自动选择节点');
        await this.checkSelectionBeforeApply(payload.name);
        const target=this.runtime.status.phase==='running'?this.runtime:this.previewRuntime;
        if(target?.status.phase==='running')await target.api(`/proxies/${encodeURIComponent(payload.group)}`,'PUT',{name:payload.name});
        Object.assign(this.runtime.status,{network:'unknown',networkCheckedAt:0});
        this.vault.data.selections[payload.group]=payload.name;await this.vault.save({markBackup:true});this.emit('change');return;
      }
      case 'testNode': {
        const generation=this.delayGeneration??0;
        const runtime=await this.preview();
        if(generation!==(this.delayGeneration??0)||this.closing)throw cancelled();
        const groups=await this.groups();if(!groups.some(g=>g.nodes.some(n=>n.name===payload.name)))throw new Error('节点不存在');
        if(generation!==(this.delayGeneration??0)||this.closing)throw cancelled();
        const controller=new AbortController();this.delayControllers.add(controller);const timeout=this.vault.data.settings.testTimeout??5000;
        try{return await runtime.api(`/proxies/${encodeURIComponent(payload.name)}/delay?url=${encodeURIComponent(this.vault.data.settings.testUrl??'https://www.gstatic.com/generate_204')}&timeout=${timeout}`,'GET',undefined,timeout+1500,controller.signal);}
        catch(e){if(controller.signal.aborted)throw cancelled();throw e;}finally{this.delayControllers.delete(controller);}
      }
      case 'cancelTests':this.delayGeneration=(this.delayGeneration??0)+1;for(const controller of this.delayControllers)controller.abort();if(this.previewPromise||this.previewRuntime?.status.phase==='starting')await this.stopPreview();return;
      case 'closeConnections':{
        if(this.runtime.status.phase!=='running')throw new Error('核心未连接');
        if(!Array.isArray(payload.ids)||payload.ids.length>500||payload.ids.some(id=>typeof id!=='string'))throw new Error('连接列表无效');
        const live=new Set(this.runtime.status.connections.map(c=>c.id)),ids=[...new Set(payload.ids)].filter(id=>live.has(id));
        for(const id of ids)await this.runtime.api('/connections/'+encodeURIComponent(id),'DELETE').catch(e=>{if(!/404/.test(e.message))throw e;});
        return {closed:ids.length};
      }
      case 'closeConnection': {
        if(this.runtime.status.phase!=='running')throw new Error('核心未连接');
        if(payload.id&&!this.runtime.status.connections.some(c=>c.id===payload.id))throw new Error('连接已结束');
        return this.runtime.api(payload.id?`/connections/${encodeURIComponent(payload.id)}`:'/connections','DELETE');
      }
      case 'clean':return this.clean();
      case 'restore': {
        if(this.runtime.status.phase!=='stopped')throw new Error('请先断开连接再恢复备份');
        const backups=await this.advanced.command('backups',{});
        if(!backups.length)throw new Error('还没有可恢复的备份');
        return this.advanced.command('restoreBackup',{name:backups[0].name});
      }
      default:{const result=await this.advanced.command(action,payload,signal);if(result===UNKNOWN)throw new Error('未知操作');this.emit('change');return result;}
    }
  }
  async diagnostics() {
    const manifest=JSON.parse(await fs.readFile(path.join(this.resources,'manifest.json'),'utf8').catch(()=>'{}'));
    return {version:this.version,platform:process.platform,arch:process.arch,time:new Date().toISOString(),coreVersion:this.runtime.status.version,coreManifest:manifest,runtime:{phase:this.runtime.status.phase,port:this.runtime.status.port,systemProxy:this.runtime.status.systemProxy},settings:Object.fromEntries(Object.entries(this.vault.data.settings).filter(([key])=>!/password|username|token|secret/i.test(key))),profileCount:this.vault.data.profiles.length,profiles:this.vault.data.profiles.map(({source,nodes,groups,rules,updatedAt,error})=>({source,nodes,groups,rules,updatedAt,error})),chain:{enabled:this.vault.data.chain.enabled,type:this.vault.data.chain.landing.type},storage:await cacheUsage(this.root),logs:this.logs};
  }
  async persistStatistics(){if(this.statistics){this.vault.data.stats=this.statistics.persisted();await this.vault.save();}}
  async close() {this.closing=true;clearInterval(this.scheduler);clearInterval(this.cleanTimer);clearInterval(this.statisticsTimer);this.interruptConnection();await this.serial;await this.stopPreview();await this.runtime.stop();if(this.vault.data.settings.autoClean)await this.clean();await this.persistStatistics();await this.vault.save();await this.logStore.flush();}
}
