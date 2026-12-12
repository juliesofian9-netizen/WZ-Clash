import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import YAML from 'yaml';
import {normalizeData,defaults} from './storage.mjs';
import {effectiveConfig,parseMapping,ruleLine,validatePlain} from './enhancements.mjs';
import {compileConfig,parseConfig,summarize,subscriptionURL,managedListeners} from './config.mjs';
import {Runtime} from './runtime.mjs';
import {normalizeIncoming,writeProfileAssets,inspectNativeNodeList} from './import-profile.mjs';
import {encryptBackup,decryptBackup} from './portable-backup.mjs';
import {davRequest,parseDavListing,davEndpoint} from './webdav.mjs';
import {Statistics} from './statistics.mjs';
import {updatedSettings} from './settings.mjs';
import {updateSource,parseAppUpdate} from './app-update.mjs';

export const UNKNOWN=Symbol('unknown advanced command');
export class AdvancedController{
  constructor(service){this.service=service;}
  compiledPreview(raw){
    const {runtime,vault}=this.service,{settings,chain}=vault.data;
    const live=runtime.status.phase==='running';
    const reserved=new Set((parseConfig(raw)[managedListeners]??[]).map(listener=>listener.port));
    const nextPort=start=>{while(reserved.has(start))start++;reserved.add(start);return start;};
    const port=live?runtime.status.port:nextPort(settings.port||7899);
    const controllerPort=live?runtime.status.controllerPort:nextPort(19099);
    return compileConfig(raw,settings,chain,{port,controllerPort,bindManaged:runtime.bindManaged,serviceMode:live&&runtime.serviceActive,secret:'由 WZ 在启动时生成'});
  }
  async command(action,payload,signal){
    const service=this.service,data=service.vault.data;
    switch(action){
      case 'profileDetails':{const p=data.profiles.find(p=>p.id===payload.id);if(!p)throw new Error('订阅不存在');return {...p,raw:p.proxyProduct?p.raw:p.sourceText??p.raw};}
      case 'saveProfile':{
        const p=data.profiles.find(p=>p.id===payload.id);if(!p)throw new Error('订阅不存在');
        if(typeof payload.name!=='string'||!payload.name.trim()||!Number.isFinite(+payload.intervalHours)||+payload.intervalHours<1||+payload.intervalHours>168)throw new Error('请填写名称和 1–168 小时更新间隔');
        const original=p.proxyProduct?p.raw:p.sourceText??p.raw;
        const url=payload.url?subscriptionURL(payload.url):undefined;
        const website=payload.website?subscriptionURL(payload.website):undefined;
        const request={userAgent:String(payload.userAgent??'clash.meta/WZ-Clash').slice(0,200),via:payload.via??'auto',timeout:+payload.timeout||20};
        if(!['auto','direct','proxy'].includes(request.via)||request.timeout<3||request.timeout>120||/[\r\n]/.test(request.userAgent))throw new Error('订阅请求参数无效');
        const update={name:payload.name.trim().slice(0,80),url,website,autoUpdate:!!url&&payload.autoUpdate!==false,
          source:p.proxyProduct?'isp':url?'remote':'local',intervalHours:+payload.intervalHours,request,error:''};
        if(p.proxyProduct)update.sourceText=p.raw;
        if(payload.raw!==undefined && payload.raw!==original){
          const incoming=await normalizeIncoming(payload.raw,{existingAssets:p.localAssets});
          const parsed=parseConfig(incoming.raw);
          if(p.proxyProduct && (!parsed.proxies?.length||parsed.proxies.some(node=>!['http','socks5'].includes(node.type))))throw new Error('住宅代理来源需要 HTTP 或 SOCKS5 端点');
          await writeProfileAssets(service.runtime.dir,incoming.localAssets,{signal});
          const native=await inspectNativeNodeList(incoming,{root:service.root,resources:service.resources,signal});
          if(data.activeId!==p.id)await service.runtime.validate(incoming.raw,data.settings,{enabled:false},{signal});
          Object.assign(update,incoming,summarize(parsed),native?{nodes:native.nodes,ignoredLinks:native.ignored}:{});
        }
        return service.transaction(state=>{Object.assign(state.profiles.find(item=>item.id===p.id),update);},{apply:false,signal});
      }
      case 'configuration':{
        const raw=await effectiveConfig(data);if(!raw)throw new Error('请先添加订阅');
        return {source:raw,compiled:this.compiledPreview(raw)};
      }
      case 'enhancements':{
        const value=payload.value;
        if(!value||typeof value!=='object')throw new Error('增强配置无效');validatePlain(value);
        if(!Array.isArray(value.mergedProfileIds)||value.mergedProfileIds.some(id=>!data.profiles.some(p=>p.id===id)))throw new Error('合并订阅列表无效');
        if(value.merge?.enabled)parseMapping(value.merge.yaml);
        return service.transaction(state=>{
          const target=payload.profileId?state.profiles.find(p=>p.id===payload.profileId):state;
          if(!target)throw new Error('订阅不存在');
          const stages=value.stages??[];
          if(!Array.isArray(stages)||stages.length>20||stages.some(s=>!['merge','script'].includes(s.type)||typeof s.code!=='string'||s.code.length>1024*1024))throw new Error('增强步骤无效');
          target.enhancements={mergedProfileIds:value.mergedProfileIds,merge:{enabled:!!value.merge?.enabled,yaml:String(value.merge?.yaml??'')},script:{enabled:!!value.script?.enabled,code:String(value.script?.code??'')},stages};
        });
      }
      case 'previewEnhancements':{
        const next=structuredClone(data);
        if(payload.profileId){const profile=next.profiles.find(p=>p.id===payload.profileId);if(!profile)throw new Error('订阅不存在');profile.enhancements=payload.value;next.activeId=profile.id;}
        else next.enhancements=payload.value;
        const logs=[];const raw=await effectiveConfig(next,{onLog:message=>logs.push(message)});return {raw,logs};
      }
      case 'dnsOverride':{
        if(payload.enabled)parseMapping(payload.yaml,'DNS 配置');
        return service.transaction(state=>{state.dnsOverride={enabled:!!payload.enabled,yaml:String(payload.yaml??'')};});
      }
      case 'saveRule':{
        const rule={id:payload.id??randomUUID(),enabled:payload.enabled!==false,type:payload.type,value:payload.value??'',target:payload.target,noResolve:!!payload.noResolve};ruleLine(rule);
        return service.transaction(state=>{const index=state.customRules.findIndex(r=>r.id===rule.id);if(index>=0)state.customRules[index]=rule;else state.customRules.push(rule);});
      }
      case 'deleteRule':return service.transaction(state=>{state.customRules=state.customRules.filter(r=>r.id!==payload.id);});
      case 'reorderRules':{
        if(!Array.isArray(payload.ids)||payload.ids.length!==data.customRules.length||new Set(payload.ids).size!==payload.ids.length||payload.ids.some(id=>!data.customRules.some(r=>r.id===id)))throw new Error('规则顺序无效');
        return service.transaction(state=>{state.customRules=payload.ids.map(id=>state.customRules.find(r=>r.id===id));});
      }
      case 'rules':{
        let rules;
        if(service.runtime.status.phase==='running')rules=(await service.runtime.api('/rules')).rules??[];
        else{
          const raw=await effectiveConfig(data);
          const compiled=raw?YAML.parse(this.compiledPreview(raw)).rules:[];
          rules=compiled.map((line,index)=>{
            const parts=line.split(',').map(part=>part.trim());
            while(parts.length>3&&['no-resolve','src'].includes(parts.at(-1)))parts.pop();
            const type=parts.shift(),proxy=parts.pop();
            return {index,type,payload:parts.join(','),proxy};
          });
        }
        const search=String(payload.search??'').toLowerCase();const filtered=rules.filter(r=>JSON.stringify(r).toLowerCase().includes(search));
        const offset=Math.max(0,+payload.offset||0),limit=Math.min(500,Math.max(20,+payload.limit||100));return {total:filtered.length,rules:filtered.slice(offset,offset+limit)};
      }
      case 'providers':{
        if(service.runtime.status.phase!=='running')return {proxies:[],rules:[]};
        const [proxies,rules]=await Promise.all([service.runtime.api('/providers/proxies'),service.runtime.api('/providers/rules')]);
        return {proxies:Object.entries(proxies.providers??{}).map(([name,p])=>({name,type:p.vehicleType,nodes:p.proxies?.length??0,updatedAt:p.updatedAt,subscriptionInfo:p.subscriptionInfo})),rules:Object.entries(rules.providers??{}).map(([name,p])=>({name,type:p.vehicleType,behavior:p.behavior,count:p.ruleCount}))};
      }
      case 'refreshProvider':{
        const kind=payload.kind==='rule'?'rules':'proxies';if(service.runtime.status.phase!=='running')throw new Error('请先连接');
        const response=await service.runtime.api(`/providers/${kind}`);if(!(payload.name in (response.providers??{})))throw new Error('提供者不存在');
        return service.runtime.api(`/providers/${kind}/${encodeURIComponent(payload.name)}`,'PUT',undefined,20000);
      }
      case 'testProvider':{
        if(service.runtime.status.phase!=='running')throw new Error('请先连接');
        const response=await service.runtime.api('/providers/proxies');if(!(payload.name in (response.providers??{})))throw new Error('提供者不存在');
        return service.runtime.api(`/providers/proxies/${encodeURIComponent(payload.name)}/healthcheck`,'GET',undefined,20000);
      }
      case 'favorite':return service.transaction(state=>{const name=String(payload.name??'');if(!name||name.length>512||!state.activeId)throw new Error('节点名称无效');const key=`${state.activeId}::${name}`;state.favorites=state.favorites.includes(key)?state.favorites.filter(n=>n!==key):[...state.favorites,key];},{apply:false});
      case 'saveLanding':{
        const landing={id:payload.id??randomUUID(),name:String(payload.name??'').trim().slice(0,80),type:payload.type,server:String(payload.server??'').trim(),port:+payload.port,username:String(payload.username??''),password:String(payload.password??''),tls:!!payload.tls};
        if(!landing.name||!['http','socks5'].includes(landing.type)||!landing.server||/[\s/\\]/.test(landing.server)||!Number.isInteger(landing.port)||landing.port<1||landing.port>65535)throw new Error('落地名称、协议、地址或端口无效');
        const inChain=data.activeLandingId===landing.id||(data.chain.hops??[]).some(p=>p.id===landing.id);
        return service.transaction(state=>{const index=state.landings.findIndex(p=>p.id===landing.id);if(index>=0)state.landings[index]=landing;else state.landings.push(landing);if(state.activeLandingId===landing.id)state.chain.landing={...landing};state.chain.hops=(state.chain.hops??[]).map(p=>p.id===landing.id?{...landing}:p);},{apply:inChain&&data.chain.enabled});
      }
      case 'useLanding':{
        const landing=data.landings.find(l=>l.id===payload.id);if(!landing)throw new Error('落地不存在');
        return service.transaction(state=>{state.activeLandingId=landing.id;state.chain.landing={...landing};state.chain.hops=[];if(payload.upstream)state.chain.upstream=payload.upstream;if(payload.enable!==undefined)state.chain.enabled=!!payload.enable;});
      }
      case 'configureChain':{
        if(!Array.isArray(payload.landingIds)||payload.landingIds.length>8||new Set(payload.landingIds).size!==payload.landingIds.length)throw new Error('链路落地列表无效');
        const hops=payload.landingIds.map(id=>data.landings.find(l=>l.id===id));if(hops.some(p=>!p))throw new Error('所选落地已不存在');
        const upstream=String(payload.upstream??''),upstreamProvider=payload.upstreamProvider;
        if(payload.enabled&&(!upstream||!hops.length))throw new Error('请先选择订阅前置节点和落地');
        if(payload.enabled&&upstreamProvider!==undefined){
          const catalog=service.routeCatalog();
          if(typeof upstreamProvider!=='string'||!catalog.nodes.some(node=>node.name===upstream&&node.provider===upstreamProvider))throw new Error('请从当前订阅的列表选择前置节点');
        }
        return service.transaction(state=>{state.chain={...state.chain,strategy:undefined,enabled:!!payload.enabled,upstream,upstreamProvider,routeAll:payload.routeMode!=='group',routeGroup:payload.routeGroup??'',hops:hops.map(p=>({...p})),landing:hops.at(-1)??state.chain.landing};state.activeLandingId=hops.at(-1)?.id??null;},{signal});
      }
      case 'deleteLanding':return service.transaction(state=>{
        if(state.activeLandingId===payload.id||state.chain.landing?.id===payload.id||(state.chain.hops??[]).some(p=>p.id===payload.id)){
          state.chain.enabled=false;
          state.chain.hops=(state.chain.hops??[]).filter(p=>p.id!==payload.id);
          state.chain.landing=state.chain.hops.at(-1)??defaults().chain.landing;
          state.activeLandingId=state.chain.landing.id??null;
        }
        state.landings=state.landings.filter(p=>p.id!==payload.id);
      });
      case 'testLanding':return this.testLanding(payload,signal);
      case 'pinGroup':{
        if(service.runtime.status.phase!=='running')throw new Error('请先连接');const {proxies}=await service.runtime.api('/proxies'),group=proxies[payload.group];
        if(!group?.all?.includes(payload.name))throw new Error('组内节点不存在');await service.checkSelectionBeforeApply(payload.name);await service.runtime.api(`/proxies/${encodeURIComponent(payload.group)}`,'PUT',{name:payload.name});
        data.selections[payload.group]=payload.name;await service.vault.save({markBackup:true});return;
      }
      case 'unpinGroup':{if(service.runtime.status.phase!=='running')throw new Error('请先连接');await service.runtime.api(`/proxies/${encodeURIComponent(payload.group)}`,'DELETE');delete data.selections[payload.group];await service.vault.save({markBackup:true});return;}
      case 'backups':{
        const folder=path.join(service.root,'backups');return (await fs.readdir(folder).catch(()=>[])).filter(n=>/^\d+-[a-f\d-]+\.vault$/.test(n)).sort().reverse().map(name=>({name,createdAt:Number(name.split('-')[0])}));
      }
      case 'backupNow':await service.vault.backup();return;
      case 'restoreBackup':return this.restore(await service.vault.readBackup(payload.name),signal);
      case 'serviceInfo':return {available:!!service.nativeService&&await service.nativeService.available(),mode:service.runtime.status.serviceMode??'direct',...(service.nativeService?await service.nativeService.info():{}),status:service.nativeService&&await service.nativeService.available()?await service.nativeService.status().catch(()=>null):null};
      case 'installService':{if(service.runtime.status.phase!=='stopped')throw new Error('请先断开连接再安装或修复服务');if(!service.nativeService)throw new Error('隔离测试环境不执行系统安装');const result=await service.nativeService.install(service.runtime.core);if(result.cancelled)return{canceled:true};if(!result.ok)throw new Error('系统服务安装失败，请检查管理员授权后重试');return result;}
      case 'uninstallService':{if(service.runtime.status.phase!=='stopped')throw new Error('请先断开连接');if(!service.nativeService)throw new Error('隔离环境不执行系统安装');const result=await service.nativeService.uninstall();if(result.cancelled)return{canceled:true};if(!result.ok)throw new Error('卸载系统服务失败');return result;}
      case 'coreList':return service.cores.list();
      case 'appUpdateInfo':return data.applicationUpdate;
      case 'saveUpdateSource':return service.transaction(state=>{state.applicationUpdate={url:updateSource(payload.url)};},{apply:false});
      case 'checkAppUpdate':{
        const url=updateSource(data.applicationUpdate.url);if(!url)throw new Error('此构建未配置应用更新源，可在下方填写发布方提供的地址');
        const response=await service.download(url,{maxBytes:1024*1024,headers:{Accept:'application/json'}});
        const latest=parseAppUpdate(response.text,service.version);data.applicationUpdate.latest=latest;await service.vault.save();return latest;
      }
      case 'geodataInfo':return service.geodata.info();
      case 'updateGeodata':return service.geodata.update(signal);
      case 'flushDns':{
        if(service.runtime.status.phase!=='running')throw new Error('请先连接');
        await service.runtime.api('/cache/dns/flush','POST');return;
      }
      case 'coreReleases':return service.cores.releases();
      case 'downloadCore':return service.cores.download(payload.id);
      case 'useCore':return service.cores.use(payload.id);
      case 'rollbackCore':if(!data.previousCoreId)throw new Error('没有上一可用内核');return service.cores.use(data.previousCoreId);
      case 'removeCore':return service.cores.remove(payload.id);
      case 'saveWebdav':{
        if(payload.url)davEndpoint(payload.url);
        if(payload.backupPassword&&(typeof payload.backupPassword!=='string'||payload.backupPassword.length<8||payload.backupPassword.length>256))throw new Error('备份密码须为 8–256 位');
        return service.transaction(state=>{state.webdav={...state.webdav,url:String(payload.url??''),username:String(payload.username??''),...(payload.password?{password:String(payload.password)}:{}),...(payload.backupPassword?{backupPassword:String(payload.backupPassword)}:{}),autoBackup:!!payload.autoBackup};if(state.webdav.autoBackup&&!state.webdav.backupPassword)throw new Error('自动备份需要设置至少 8 位备份密码');},{apply:false});
      }
      case 'webdavList':{
        const result=await this.remote('PROPFIND','',Buffer.from('<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/><d:getcontentlength/></d:prop></d:propfind>'),signal);
        if(result.status!==207&&result.status!==200)throw new Error(`WebDAV 列表返回 HTTP ${result.status}`);return parseDavListing(result.data.toString('utf8'));
      }
      case 'webdavBackup':{
        const password=payload.password||data.webdav.backupPassword,bytes=await this.exportPortable(password),name=`WZ-Clash-${new Date().toISOString().replace(/[:]/g,'-')}.wzbackup`;
        const result=await this.remote('PUT',name,bytes,signal);if(![200,201,204].includes(result.status))throw new Error(`WebDAV 上传返回 HTTP ${result.status}`);return {name,bytes:bytes.length};
      }
      case 'webdavRestore':{
        if(service.runtime.status.phase!=='stopped')throw new Error('恢复前请断开连接');
        const result=await this.remote('GET',payload.name,undefined,signal);if(result.status!==200)throw new Error(`WebDAV 下载返回 HTTP ${result.status}`);signal?.throwIfAborted();return this.importPortable(result.data,payload.password||data.webdav.backupPassword,signal);
      }
      default:return UNKNOWN;
    }
  }
  async remote(method,name,body,signal){
    signal?.throwIfAborted();
    const service=this.service,options=service.vault.data.webdav;if(!options.url)throw new Error('请先设置 WebDAV 地址');
    const controller=new AbortController();service.downloads.add(controller);
    const requestSignal=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
    try{return await davRequest(options.url,method,name,{...options,body,signal:requestSignal,proxy:service.runtime.status.phase==='running'?`http://127.0.0.1:${service.runtime.status.port}`:undefined});}
    finally{service.downloads.delete(controller);}
  }
  async testLanding({id,upstream:selectedUpstream,upstreamProvider:selectedProvider},signal){
    signal?.throwIfAborted();
    const service=this.service,data=service.vault.data,landing=data.landings.find(p=>p.id===id),raw=await effectiveConfig(data);
    if(!landing||!raw)throw new Error('请先选择订阅并保存落地');
    const upstream=selectedUpstream??(data.chain.upstream||service.upstreams()[0]?.name);
    const upstreamProvider=selectedUpstream===undefined?data.chain.upstreamProvider:selectedProvider;
    if(!upstream)throw new Error('订阅没有可用前置节点');
    const base=path.join(service.root,'temp');await fs.mkdir(base,{recursive:true});
    const folder=await fs.mkdtemp(path.join(base,'landing-probe-'));
    const runtime=new Runtime({root:folder,resources:service.resources,adapter:async()=>{throw new Error('落地检测禁止修改系统代理');},log:(level,text)=>{if(level==='error')service.log('warn',text);},changed:()=>{},prepareAssets:(text,options={})=>service.ensureProviderAssets(text,{
      ...options,destination:runtime.dir,signal:signal&&options.signal?AbortSignal.any([signal,options.signal]):signal??options.signal
    })});
    runtime.core=service.runtime.core;this.probeRuntime=runtime;
    try{
      signal?.throwIfAborted();
      await runtime.start(raw,{...data.settings,port:18089,mode:'global',tun:false,systemProxy:false,allowLan:false,serviceMode:'direct'},{enabled:true,routeAll:true,upstream,upstreamProvider,landing,hops:[landing]},data.selections);
      signal?.throwIfAborted();
      return await runtime.checkConnectivity({urls:[data.settings.testUrl??'https://www.gstatic.com/generate_204']});
    }finally{
      await runtime.stop();this.probeRuntime=null;
      if(!path.resolve(folder).startsWith(path.resolve(base)+path.sep))throw new Error('落地测试目录边界无效');
      await fs.rm(folder,{recursive:true,force:true});
    }
  }
  async exportPortable(password){await this.service.persistStatistics();return encryptBackup(this.service.vault.data,password);}
  async importPortable(bytes,password,signal){
    signal?.throwIfAborted();
    const value=await decryptBackup(bytes,password);
    return this.restore(value,signal);
  }
  async restore(input,signal){
    const service=this.service,runtime=service.runtime;
    signal?.throwIfAborted();
    if(runtime.status.phase!=='stopped')throw new Error('请先断开连接再导入完整备份');
    const value=normalizeData(input);validatePlain(value);
    value.settings=updatedSettings(service.vault.data.settings,value.settings);
    for(const profile of value.profiles)parseConfig(profile.raw);
    const requested=value.activeCoreId??'bundled', previousCore=runtime.core, created=[];
    let core;
    try{core=await service.cores.resolve(requested);}
    catch(error){
      if(requested==='bundled')throw error;
      value.activeCoreId='bundled';value.previousCoreId=null;
      core=await service.cores.resolve('bundled');
    }
    try{
      for(const p of value.profiles)await writeProfileAssets(runtime.dir,p.localAssets,{signal,created});
      signal?.throwIfAborted();
      await service.stopPreview();
      runtime.core=core;
      await service.transaction(()=>{service.vault.data=value;},{signal});
    }catch(error){
      runtime.core=previousCore;
      for(const file of created)await fs.rm(file,{force:true}).catch(()=>{});
      throw error;
    }
    service.statistics=new Statistics(value.stats);
    if(requested!==value.activeCoreId)service.log('warn','备份所选核心在本机不可用，已恢复为内置核心');
    service.emit('change');
  }
}
