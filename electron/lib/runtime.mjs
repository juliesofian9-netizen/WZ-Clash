import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {checkExternal} from './integrity.mjs';
import {coreFile} from './unix.mjs';
import YAML from 'yaml';
import { spawn, fork } from 'node:child_process';
import { randomBytes,randomUUID } from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import { fileURLToPath } from 'node:url';
import { compileConfig, parseConfig,providerAssets,managedListeners,landingDialer } from './config.mjs';
import { atomicWrite, redact } from './storage.mjs';
import { ProxyLease, systemProxy } from './sysproxy.mjs';
import {probeProxy,cancelled} from './net.mjs';
import {PacServer} from './pac.mjs';
import {platform,identity} from './platform.mjs';
import {syncGeodata} from './geodata.mjs';
import {exitGroup,poolMember,poolMode} from './route-options.mjs';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const uplinkUnavailable=message=>Object.assign(new Error(message),{code:'WZ_UPLINK_UNAVAILABLE'});
const localPolicies=new Set(['DIRECT','REJECT','REJECT-DROP','PASS','COMPATIBLE','GLOBAL']);
function bindLoopback(port) {
  return new Promise(resolve=>{
    const server=net.createServer();
    server.once('error',()=>resolve(0));
    server.listen({host:'127.0.0.1',port,exclusive:true},()=>{
      const bound=server.address().port;
      server.close(()=>resolve(bound));
    });
  });
}
export async function freePort(preferred, attempts = 30, reserved = new Set()) {
  for(let port=preferred;port<=Math.min(65535,preferred+attempts-1);port++){
    if(!reserved.has(port)&&await bindLoopback(port))return port;
  }
  if(attempts===1)throw new Error(`端口 ${preferred} 已被占用`);
  for(let i=0;i<8;i++){
    const port=await bindLoopback(0);
    if(port&&!reserved.has(port))return port;
  }
  throw new Error('暂时找不到可用的本机端口');
}

export class Runtime {
  constructor({ root, resources, log, changed, adapter = systemProxy,prepareAssets,nativeService,recovery,verifyBeforeTakeover=adapter===systemProxy,connectionProbe=probeProxy,warmupOnStart=true,onFault,bindManaged=false }) {
    this.root=root; this.resources=resources; this.log=log; this.changed=changed;
    this.dir=path.join(root,'cache','core'); this.runtimeFile=path.join(this.dir,'runtime.yaml');
    this.core=path.join(resources,coreFile); this.lease=new ProxyLease(path.join(root,'proxy-lease.json'),adapter);
    this.status={ phase:'stopped', port:0, controllerPort:0, version:'', startedAt:0, systemProxy:false, proxyWarning:'', restorePending:false, network:'unknown', networkCheckedAt:0, networkDelay:0, upload:0, download:0, upSpeed:0, downSpeed:0, memory:0, connections:[] };
    this.generation=0; this.stopping=false; this.pollFailures=0;
    this.prepareAssets=prepareAssets;
    this.nativeService=nativeService;this.recovery=recovery;
    this.verifyBeforeTakeover=verifyBeforeTakeover;this.connectionProbe=connectionProbe;
    this.warmupOnStart=warmupOnStart;
    this.onFault=onFault;
    this.bindManaged=bindManaged;
  }
  async prepare() {
    await fs.mkdir(this.dir,{recursive:true});
    for (const name of ['geoip.dat','geosite.dat','Country.mmdb','ASN.mmdb','wintun.dll']) {
      const dest=path.join(this.dir,name);
      try { await fs.access(dest); } catch { await fs.copyFile(path.join(this.resources,name),dest).catch(e => { if(name !== 'wintun.dll' && e.code !== 'ENOENT') throw e; }); }
    }
    await syncGeodata(this.root,this.dir);
    if(this.core===path.join(this.resources,coreFile))checkExternal(this.core);
    await fs.access(this.core).catch(() => { throw new Error('未找到 Mihomo 核心，请重新安装 WZ Clash 或运行 npm run core:fetch'); });
  }
  async validate(raw, settings, chain, {signal}={}) {
    if(signal?.aborted)throw cancelled();
    await this.prepare();
    if(signal?.aborted)throw cancelled();
    const file=path.join(this.root,'temp',`check-${randomBytes(6).toString('hex')}.yaml`);
    const text=compileConfig(raw,settings,chain,{port:0,controllerPort:0,secret:'validation-only',bindManaged:this.bindManaged});
    await atomicWrite(file,text);
    try {
      await new Promise((resolve,reject) => {
        const child=spawn(this.core,['-t','-d',this.dir,'-f',file],{windowsHide:true,stdio:['ignore','pipe','pipe']});
        const abort=()=>child.kill();
        signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
        let output='';
        const timer=setTimeout(() => { child.kill(); reject(new Error('核心校验超时，原配置已保留')); },25000);
        const collect=d => { output=(output+d.toString()).slice(-6000); };
        child.stdout.on('data',collect); child.stderr.on('data',collect);
        child.on('error',e=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);reject(signal?.aborted?cancelled():e);});
        child.on('close',code=>{
          clearTimeout(timer);
          signal?.removeEventListener('abort',abort);
          if(signal?.aborted)reject(cancelled());
          else if(code===0) resolve();
          else {
            this.log('error',redact(output).replaceAll(file,'[校验配置]').replaceAll(this.dir,'[核心缓存]').slice(-2500));
            reject(new Error('Mihomo 配置校验失败，请查看日志中的错误；原配置已保留'));
          }
        });
      });
    } finally { await fs.rm(file,{force:true}); }
  }
  async api(route, method='GET', body, timeout=6000,signal) {
    if(this.serviceActive)return this.nativeService.api(route,method,body,this.secret,timeout,signal);
    const response=await fetch(`http://127.0.0.1:${this.status.controllerPort}${route}`,{ method, headers:{Authorization:`Bearer ${this.secret}`,'Content-Type':'application/json'}, body:body===undefined?undefined:JSON.stringify(body), signal:signal?AbortSignal.any([signal,AbortSignal.timeout(timeout)]):AbortSignal.timeout(timeout) });
    if(!response.ok) {
      const problem=await response.json().catch(()=>({}));
      throw new Error(`核心接口返回 ${response.status}${problem.message?`：${redact(problem.message).slice(0,250)}`:''}`);
    }
    return response.status===204 ? null : response.json();
  }
  async start(raw,settings,chain,selections={}, {port,expectedProxy}={}) {
    if(this.status.phase!=='stopped') throw new Error('核心正在运行或处理中');
    if(this.status.restorePending)await this.stop();
    this.lease=new ProxyLease(path.join(this.root,'recovery',`${randomUUID()}.json`),this.lease.adapter);
    this.rulePolicy=null;
    Object.assign(this.status,{phase:'starting',activeExitId:null,activeFront:null,proxyWarning:'',network:'unknown',networkCheckedAt:0,networkDelay:0,upload:0,download:0,upSpeed:0,downSpeed:0,memory:0,connections:[]}); this.changed(); this.stopping=false;
    this.startAbort=new AbortController();
    const generation=++this.generation;
    const verifyTakeover=this.verifyBeforeTakeover&&(settings.systemProxy||settings.tun);
    const startupSettings=verifyTakeover&&settings.tun?{...settings,tun:false}:settings;
    try {
      if(verifyTakeover&&!expectedProxy)expectedProxy=await this.lease.adapter('read');
      this.serviceActive=false;
      if(settings.serviceMode!=='direct'&&this.nativeService){this.serviceActive=await this.nativeService.available();if(settings.serviceMode==='service'&&!this.serviceActive)throw new Error('未能连接 WZ 系统服务。请在 Windows 的“服务”中检查已安装的 WZ 服务是否正在运行。');}
      if(this.serviceActive)await this.nativeService.verifyCore(this.core);
      if(settings.tun && !this.serviceActive && !(await this.lease.adapter('admin')).admin) throw new Error(process.platform==='darwin'?'此 macOS 构建尚未提供 TUN，请选择规则或全局。':'使用 TUN 需要正在运行的 WZ 系统服务，或退出后以管理员身份启动 WZ Clash。也可选择规则或全局模式。');
      await this.validate(raw,settings,chain,{signal:this.startAbort.signal});
      if(this.generation!==generation)throw cancelled();
      if(this.prepareAssets)await this.prepareAssets(raw,{only:'proxy',signal:this.startAbort.signal});
      const ruleAssets=providerAssets(raw).filter(p=>p.kind==='rule');
      const missingRules=this.prepareAssets&&(await Promise.all(ruleAssets.map(p=>fs.access(path.resolve(this.dir,p.relativePath)).then(()=>false,()=>true)))).some(Boolean);
      const reserved=new Set(this.bindManaged?(parseConfig(raw)[managedListeners]??[]).map(item=>item.port):[]);
      for(const assigned of reserved)await freePort(assigned,1);
      let reused;
      if(port && port!==settings.port)reused=await freePort(port,1,reserved).catch(()=>undefined);
      this.status.port=reused??await freePort(settings.port||7899,30,reserved);
      if(port && this.status.port!==port)this.log('warn',`原端口 ${port} 已被占用，接续端口为 ${this.status.port}`);
      reserved.add(this.status.port);
      this.status.controllerPort=await freePort(19099,30,reserved);
      this.secret=randomBytes(32).toString('hex');
      await atomicWrite(this.runtimeFile,compileConfig(raw,startupSettings,chain,{...this.status,secret:this.secret,bootstrap:!!missingRules,bindManaged:this.bindManaged}));
      this.tunActive=!!startupSettings.tun;
      let child;
      if(this.serviceActive){await this.nativeService.start(await this.serviceBundle(raw,startupSettings,chain,!!missingRules));this.status.serviceMode='service';}
      else{if(this.core===path.join(this.resources,coreFile))checkExternal(this.core);
      child=spawn(this.core,['-d',this.dir,'-f',this.runtimeFile],{windowsHide:true,cwd:this.dir,stdio:['ignore','pipe','pipe']});this.status.serviceMode='direct';
      this.child=child;
      child.on('error',e=>this.log('error',`核心启动失败：${redact(e.message)}`));
      const collect=stream=>{
        let pending='';
        stream.on('data',data=>{ pending+=data.toString('utf8'); const lines=pending.split(/\r?\n/); pending=lines.pop().slice(-5000); for(const line of lines) if(line.trim()) this.log(/level=(error|fatal)/i.test(line)?'error':/level=warn/i.test(line)?'warn':'info',redact(line)); });
      };
      collect(child.stdout); collect(child.stderr);
      child.on('exit',()=>{
        if(this.generation===generation && this.status.phase==='running')void this.fault('Mihomo 意外退出');
      });
      if(!child.pid)throw new Error('核心进程未能启动');
      }
      await this.armGuardian(child?.pid,settings.tun);
      let version;
      const deadline=Date.now()+12000;
      while(Date.now()<deadline) {
        if(this.generation!==generation)throw cancelled();
        if(child&&child.exitCode!==null) throw new Error('核心在启动时退出，请查看日志');
        try { version=await this.api('/version','GET',undefined,700); break; } catch { await pause(150); }
      }
      if(!version) throw new Error('核心就绪超时，请检查日志和端口占用');
      const bound=(await this.api('/configs'))?.['mixed-port'];
      if(Number.isInteger(bound)&&bound!==this.status.port)throw new Error('内核未能监听本机代理端口，请重试连接');
      const proxies=(await this.api('/proxies')).proxies;
      for(const [group,name] of Object.entries(selections)) {
        if(proxies[group]?.all?.includes(name)) await this.api(`/proxies/${encodeURIComponent(group)}`,'PUT',{name}).catch(()=>{});
      }
      await this.selectGlobal(raw,settings,chain,proxies,selections);
      await this.warmup(raw,settings,chain,generation);
      await this.warmExitPool(chain,settings,this.startAbort?.signal);
      if(missingRules){
        this.log('info','正在通过临时路由准备订阅规则资源，完成后恢复订阅原有 DNS 与规则。');
        await this.prepareAssets(raw,{only:'rule',proxy:`http://127.0.0.1:${this.status.port}`,signal:this.startAbort.signal});
        if(this.generation!==generation)throw cancelled();
        await this.applyCompiled(raw,startupSettings,chain);
        await this.restoreSelections(raw,settings,chain,selections);
        await this.warmup(raw,settings,chain,generation);
        await this.warmExitPool(chain,settings,this.startAbort?.signal);
      }
      if(this.generation!==generation)throw cancelled();
      if(verifyTakeover){
        this.log('info','正在验证当前节点与 DNS 可用性，通过后才接管系统网络');
        try{
          this.rulePolicy=await this.ruleTarget(settings,chain,this.startAbort.signal);
          await this.probeConnectivity({urls:this.connectivityURLs(settings),signal:this.startAbort.signal,generation,policy:this.rulePolicy,policyTimeout:settings.testTimeout});
        }
        catch(error){
          if(error.code==='WZ_CANCELLED')throw error;
          throw uplinkUnavailable('连接验证失败，未接管系统网络。请换一个节点，或检查订阅和 DNS；原有代理保持不变。');
        }
      }
      if(this.generation!==generation)throw cancelled();
      if(expectedProxy&&settings.tun&&!isDeepStrictEqual(expectedProxy,await this.lease.adapter('read')))throw new Error('系统代理在连接期间已变化');
      if(startupSettings!==settings){this.tunActive=true;await this.applyCompiled(raw,settings,chain);await this.restoreSelections(raw,settings,chain,selections);}
      if(this.generation!==generation)throw cancelled();
      if(settings.systemProxy) {
        if(this.recovery)await this.recovery.register();
        let pacURL;if(settings.proxyMode==='pac'){this.pac=new PacServer();pacURL=await this.pac.start(this.status.port,settings.bypass);}
        const who=await identity();if(this.generation!==generation)throw cancelled();
        this.acquiringLease=this.lease.acquire(this.status.port,{ownsEndpoint:true,pacURL,bypass:settings.bypass,ownerStartedAt:who.startedAt,expectedProxy});
        try{await this.acquiringLease;}finally{this.acquiringLease=null;}
        this.status.systemProxy=true;this.status.pacURL=pacURL;
      }
      if(this.generation!==generation)throw cancelled();
      this.commitRoutes(raw,settings,chain,proxies);
      this.status.phase='running'; this.status.version=version.version; this.status.startedAt=Date.now();
      this.pollFailures=0; this.lastTraffic=null;this.nextLeaseCheck=0;
      this.timer=setInterval(()=>void this.poll(),1200);
      this.log('info',`Mihomo ${version.version} 已连接，本机端口 ${this.status.port}`);
      await fs.rm(this.runtimeFile,{force:true});
      this.changed();
    } catch(e) {
      await this.stop();
      throw e;
    }
  }
  async armGuardian(corePid,tun) {
    const coreIdentity=corePid?await platform('identity',{pid:corePid}).then(info=>({pid:corePid,startedAt:info.startedAt})).catch(()=>null):null;
    const opts={windowsHide:true,detached:true,stdio:['ignore','ignore','ignore','ipc']};
    const child=process.versions.electron
      ?spawn(process.execPath,[...(process.defaultApp?[fileURLToPath(new URL('../entry.mjs',import.meta.url))]:[]),'--wz-guardian','--disable-background-networking'],opts)
      :fork(fileURLToPath(new URL('../guardian.mjs',import.meta.url)),[],opts);
    this.guardian=child;
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('代理恢复守护进程启动超时')),12000);
      const failed=()=>{clearTimeout(timer);reject(new Error('恢复守护进程在初始化时退出'));};
      child.once('exit',failed);
      child.once('error',e=>{clearTimeout(timer);reject(e);});
      child.once('message',message=>{child.off('exit',failed);clearTimeout(timer);message.type==='ready'?resolve():reject(new Error('守护进程初始化失败'));});
      child.send({type:'arm',corePid,coreIdentity,service:this.serviceActive?{root:this.root,resources:this.resources,session:this.nativeService.session}:null,tun:tun?{port:this.status.controllerPort,secret:this.secret}:null,journal:this.lease.journal,runtimeFile:this.runtimeFile,sessionId:this.lease.sessionId,ownerPid:process.pid,manageProxy:this.lease.adapter===systemProxy});
    });
    child.on('exit',()=>{if(this.guardian===child&&!this.stopping)void this.fault('代理恢复守护进程退出');});
    child.unref();
  }
  async reload(raw,settings,chain,selections={},signal) {
    if(this.prepareAssets)await this.prepareAssets(raw,{signal});
    this.reloading=true;
    this.cancelConnectivity();
    try{
    await this.validate(raw,settings,chain,{signal});
    if(this.status.phase!=='running') return;
    try {
      await this.applyCompiled(raw,settings,chain);
      const {proxies}=await this.api('/proxies');
      for(const [group,name] of Object.entries(selections)) if(proxies[group]?.all?.includes(name)) await this.api(`/proxies/${encodeURIComponent(group)}`,'PUT',{name}).catch(()=>{});
      await this.selectGlobal(raw,settings,chain,proxies,selections);
      await this.warmExitPool(chain,settings,signal);
      this.rulePolicy=null;
      if(this.verifyBeforeTakeover&&(this.status.systemProxy||this.lastSettings?.tun)){
        this.rulePolicy=await this.ruleTarget(settings,chain,signal);
        await this.probeConnectivity({urls:this.connectivityURLs(settings),generation:this.generation,signal,policy:this.rulePolicy,policyTimeout:settings.testTimeout});
      }
      this.log('info','已应用通过校验的配置');
      this.commitRoutes(raw,settings,chain,proxies);
      if(!(this.verifyBeforeTakeover&&(this.status.systemProxy||settings.tun)))Object.assign(this.status,{network:'unknown',networkCheckedAt:0});this.changed();
    } finally { await fs.rm(this.runtimeFile,{force:true}); }
    }finally{this.reloading=false;}
  }
  async restoreSelections(raw,settings,chain,selections){
    const {proxies}=await this.api('/proxies');
    for(const [group,name]of Object.entries(selections))if(proxies[group]?.all?.includes(name))await this.api(`/proxies/${encodeURIComponent(group)}`,'PUT',{name}).catch(()=>{});
    await this.selectGlobal(raw,settings,chain,proxies,selections);
  }
  async warmup(raw,settings,chain,generation){
    if(!this.warmupOnStart||settings.mode==='direct')return;
    const source=parseConfig(raw),automatic=['fallback','url-test','urltest'];
    if(!(source['proxy-groups']??[]).some(g=>automatic.includes(String(g.type).toLowerCase())))return;
    const {proxies}=await this.api('/proxies');
    const preferred=source['proxy-groups']?.find(g=>g.type==='select')??source['proxy-groups']?.[0];
    let current=proxies[chain?.enabled?landingDialer(chain):settings.mode==='global'?proxies.GLOBAL?.now:source['wz-global-route']??preferred?.name];
    const visited=new Set();
    while(current?.type==='Selector'&&!visited.has(current.name)){visited.add(current.name);current=proxies[current.now];}
    if(!current||!['Fallback','URLTest'].includes(current.type)||!current.all?.length||current.fixed)return;
    const spec=source['proxy-groups'].find(g=>g.name===current.name),timeout=Math.min(settings.testTimeout??5000,5000);
    const query='/delay?url='+encodeURIComponent(spec?.url??settings.testUrl??'https://www.gstatic.com/generate_204')+'&timeout='+timeout;
    this.log('info','正在检查当前自动策略组，完成后再应用连接');
    try{
      // Large groups usually already have a working selection. Probe just that route first.
      if (current.all.length > 50 && current.all.includes(current.now)) {
        const selected = await this.api('/proxies/'+encodeURIComponent(current.now)+query,'GET',undefined,timeout+1500,this.startAbort?.signal).catch(()=>null);
        if (this.startAbort?.signal.aborted || this.generation!==generation) throw cancelled();
        if (selected?.delay > 0) return;
      }
      const result=await this.api('/group/'+encodeURIComponent(current.name)+query,'GET',undefined,timeout+1500,this.startAbort?.signal);
      if(this.generation!==generation)throw cancelled();
      if(!Object.values(result??{}).some(delay=>typeof delay==='number'&&delay>0)) {
        if(!this.verifyBeforeTakeover||!settings.systemProxy&&!settings.tun) {
          this.log('warn','自动策略暂时无可用节点，内核会继续检测');
          return;
        }
        throw uplinkUnavailable('当前自动策略组没有通过健康检查的节点，原系统代理已保留');
      }
      this.log('info','当前自动策略组健康检查完成');
    }catch(error){
      if(this.startAbort?.signal.aborted||this.generation!==generation)throw cancelled();
      if(error.code==='WZ_UPLINK_UNAVAILABLE')throw error;
      this.log('warn','自动策略预检查暂未完成，可在代理页重新检测线路：'+error.message);
    }
  }
  async warmExitPool(chain,settings,signal){
    if(!poolMode(chain)||!chain.enabled||settings.mode==='direct')return;
    const timeout=Math.min(settings.testTimeout??5000,5000),query=new URLSearchParams({url:settings.testUrl||'https://www.gstatic.com/generate_204',timeout:String(timeout)});
    const hops=chain.hops??[],groups=hops.flatMap((hop,i)=>hop.endpoints?.length>1?[poolMember(hop,i)]:[]);
    if(hops.length>1)groups.push(exitGroup);
    for(const group of groups){
      signal?.throwIfAborted();
      await this.api('/group/'+encodeURIComponent(group)+'/delay?'+query,'GET',undefined,timeout+2000,signal).catch(()=>{});
    }
    signal?.throwIfAborted();
  }
  async serviceBundle(raw,settings,chain,bootstrap=false){
    const parsed=YAML.parse(compileConfig(raw,settings,chain,{...this.status,secret:this.secret,bootstrap,serviceMode:true,bindManaged:this.bindManaged})),names=new Set(['geoip.dat','geosite.dat','Country.mmdb','ASN.mmdb']);
    for(const key of ['proxy-providers','rule-providers'])for(const item of Object.values(parsed[key]??{}))if(item.path)names.add(item.path.replace(/^\.\//,''));
    const assets=[];
    for(const destination of names){const source=path.resolve(this.dir,destination);if(!source.startsWith(this.dir+path.sep))throw new Error('运行资源路径无效');if(await fs.stat(source).then(p=>p.isFile(),()=>false))assets.push({source,destination});}
    return {yaml:YAML.stringify(parsed,{lineWidth:0}),assets,remote_providers:[],core_path:(await this.nativeService.info()).corePath};
  }
  async applyCompiled(raw,settings,chain){
    if(this.serviceActive){const staged=await this.nativeService.stage(await this.serviceBundle(raw,settings,chain));if(staged.outcome!=='staged')throw new Error('系统内核需要重新连接后应用此配置');await this.api('/configs?force=true','PUT',{path:staged.config_path},25000);}
    else{await atomicWrite(this.runtimeFile,compileConfig(raw,settings,chain,{...this.status,secret:this.secret,bindManaged:this.bindManaged}));await this.api('/configs?force=true','PUT',{path:this.runtimeFile},25000);}
  }
  async selectGlobal(raw,settings,chain,proxies,selections={}) {
    if(chain?.enabled&&chain.routeAll===false&&chain.routeGroup&&proxies[chain.routeGroup]?.all?.includes('WZ 落地出口'))await this.api(`/proxies/${encodeURIComponent(chain.routeGroup)}`,'PUT',{name:'WZ 落地出口'});
    if(settings.mode!=='global')return;
    const source=parseConfig(raw);
    const selected=proxies.GLOBAL?.all?.includes(selections.GLOBAL)?selections.GLOBAL:undefined;
    if(!chain?.enabled&&!source['wz-global-route']&&source['proxy-groups']?.some(group=>group.name==='GLOBAL')){
      if(selected&&proxies.GLOBAL.type==='Selector')await this.api('/proxies/GLOBAL','PUT',{name:selected});
      return;
    }
    const preferred=source['proxy-groups']?.find(g=>['select','selector'].includes(String(g.type).toLowerCase()))??source['proxy-groups']?.[0];
    const target=chain?.enabled?'WZ 落地出口':(source['wz-front-selected']?source['wz-global-route']:selected)??source['wz-global-route']??preferred?.name??'WZ 节点选择';
    if(proxies.GLOBAL?.all?.includes(target))await this.api('/proxies/GLOBAL','PUT',{name:target});
    else throw new Error('全局模式找不到可用的策略组');
  }
  commitRoutes(raw,settings,chain,proxies){
    this.lastSettings={...settings};
    this.lastChain=structuredClone(chain);
    this.nextRouteRead=0;
    this.status.activeExitId=null;
    this.status.activeFront=null;
    const groupNames=new Set(Object.entries(proxies).filter(([,p])=>Array.isArray(p.all)).map(([name])=>name));
    const target=chain.enabled?landingDialer(chain):parseConfig(raw)['wz-global-route'];
    this.frontRoute=settings.mode!=='direct'&&groupNames.has(target)?{target,groupNames}:null;
  }
  async currentFront(route){
    if(!route)return null;
    const seen=new Set();
    let name=route.target;
    // Only report concrete selections. A load balancer can use a different node per request.
    while(route.groupNames.has(name)){
      if(seen.has(name)||seen.size>=6)return null;
      seen.add(name);
      const policy=await this.api('/proxies/'+encodeURIComponent(name),'GET',undefined,1200);
      if(!policy?.now||!['Selector','URLTest','Fallback'].includes(policy.type))return null;
      name=policy.now;
    }
    return localPolicies.has(name)?null:name;
  }
  async poll() {
    if(this.polling || this.reloading || this.status.phase!=='running') return;
    this.polling=true;
    const generation=this.generation;
    try {
      const result=await this.api('/connections');
      if(generation!==this.generation||this.status.phase!=='running')return;
      const now=Date.now();
      if(now>=(this.nextRouteRead??0)&&this.lastSettings?.mode!=='direct'&&(this.lastChain?.enabled||this.frontRoute)){
        const chain=this.lastChain;
        const hops=chain?.hops?.length?chain.hops:[chain?.landing];
        const multiple=chain?.enabled&&poolMode(chain)&&hops.length>1;
        this.nextRouteRead=now+(multiple||this.frontRoute?1000:4000);
        const [policy,front]=await Promise.all([
          multiple?this.api('/proxies/'+encodeURIComponent(exitGroup),'GET',undefined,1200).catch(()=>null):null,
          this.currentFront(this.frontRoute).catch(()=>null)
        ]);
        if(generation!==this.generation||this.reloading||this.lastChain!==chain||this.status.phase!=='running')return;
        const actual=multiple?hops.find((l,i)=>poolMember(l,i)===policy?.now):hops.at(-1);
        this.status.activeExitId=chain?.enabled?actual?.id??null:null;
        this.status.activeFront=front;
      }
      const up=result.uploadTotal??0; const down=result.downloadTotal??0;
      if(this.lastTraffic) { const seconds=(now-this.lastTraffic.time)/1000; this.status.upSpeed=Math.max(0,up-this.lastTraffic.up)/seconds; this.status.downSpeed=Math.max(0,down-this.lastTraffic.down)/seconds; }
      this.lastTraffic={up,down,time:now};
      Object.assign(this.status,{upload:up,download:down,memory:result.memory??0,connections:(result.connections??[]).map(c=>({id:c.id,host:c.metadata?.host||c.metadata?.destinationIP||'未知',process:c.metadata?.process||'',processPath:c.metadata?.processPath||'',network:c.metadata?.network||'',type:c.metadata?.type||'',sourceIP:c.metadata?.sourceIP||'',sourcePort:c.metadata?.sourcePort||'',destinationIP:c.metadata?.destinationIP||'',destinationPort:c.metadata?.destinationPort||'',dnsMode:c.metadata?.dnsMode||'',rule:c.rule,rulePayload:c.rulePayload||'',chains:c.chains??[],upload:c.upload,download:c.download,start:c.start}))});
      if(this.lease.lease&&Date.now()>=(this.nextLeaseCheck??0)){
        this.nextLeaseCheck=Date.now()+10000;
        try{
          const snapshot=await this.lease.adapter('read');
          if(generation!==this.generation||this.status.phase!=='running')return;
          const owned=this.lease.lease?.pacURL?snapshot.AutoConfigURL?.value===this.lease.lease.pacURL:snapshot.ProxyEnable?.value===1&&snapshot.ProxyServer?.value===this.lease.lease?.endpoint&&!snapshot.AutoConfigURL?.exists;
          const warning=owned?'':'系统代理已由其他程序更改。系统流量可能未经过 WZ Clash；请关闭其他客户端的系统代理后重新连接。';
          if(warning&&warning!==this.status.proxyWarning)this.log('warn',warning);
          this.status.systemProxy=owned;this.status.proxyWarning=warning;
        }catch{if(generation===this.generation)this.status.proxyWarning='暂时无法核对系统代理状态，请检查系统代理设置。';}
      }
      this.pollFailures=0; this.changed();
      if(this.serviceActive&&now>=(this.nextServiceLog??0)){this.nextServiceLog=now+6000;const lines=await this.nativeService.logs().catch(()=>[]);const tail=lines.slice(-30),last=this.lastServiceLine;let start=last?tail.lastIndexOf(last)+1:Math.max(0,tail.length-5);for(const line of tail.slice(start))this.log(/level=(error|fatal)/i.test(line)?'error':/level=warn/i.test(line)?'warn':'info',redact(line));this.lastServiceLine=tail.at(-1);}
    } catch {
      if(generation===this.generation&&!this.reloading&&++this.pollFailures>=3)await this.fault('核心连续三次无响应');
    } finally { this.polling=false; }
  }
  cancelConnectivity(){this.healthAbort?.abort();}
  cancelStarting(){if(this.status.phase==='starting'){this.generation++;this.startAbort?.abort();}}
  connectivityURLs(settings={}){
    const defaults=['https://www.gstatic.com/generate_204','https://cp.cloudflare.com/generate_204'];
    let custom;try{const value=new URL(settings.testUrl);if(['http:','https:'].includes(value.protocol)&&!value.username&&!value.password)custom=value.href;}catch{}
    return [...new Set(custom?[custom,...defaults]:defaults)];
  }
  async ruleTarget(settings,chain,signal){
    if(settings.mode!=='rule')return null;
    if(chain?.enabled)return exitGroup;
    const rules=(await this.api('/rules','GET',undefined,4000,signal))?.rules??[];
    return rules.findLast(rule=>rule.proxy&&!localPolicies.has(rule.proxy))?.proxy??null;
  }
  async probePolicy(policy,url,signal,timeout){
    const query=new URLSearchParams({url,timeout:String(timeout)});
    const result=await this.api('/proxies/'+encodeURIComponent(policy)+'/delay?'+query,'GET',undefined,timeout+1200,signal);
    if(!Number.isFinite(result?.delay)||result.delay<=0)throw uplinkUnavailable('当前代理出口不可用');
    return result;
  }
  async checkConnectivity({urls,signal,background=false,timeout}={}){
    if(this.status.phase!=='running')throw new Error('请先启动代理核心再进行联网自检');
    return this.probeConnectivity({urls:urls??this.connectivityURLs(this.lastSettings),signal,background,timeout,policy:this.rulePolicy,policyTimeout:this.lastSettings?.testTimeout});
  }
  async probeConnectivity({urls,generation=this.generation,signal,background=false,timeout,policy,policyTimeout}={}){
    if(background&&this.healthAbort)return;
    if(signal?.aborted)throw cancelled();
    this.cancelConnectivity();
    const controller=new AbortController();
    const combined=signal?AbortSignal.any([controller.signal,signal]):controller.signal;
    this.healthAbort=controller;
    const previous=this.status.network;
    if(!background){this.status.network='checking';this.changed();}
    const assertCurrent=()=>{if(combined.aborted||this.generation!==generation)throw cancelled();};
    const tryTargets=async probe=>{
      let lastError;
      for(const url of urls??this.connectivityURLs()){
        assertCurrent();
        try{
          const result=await probe(url);
          assertCurrent();
          return result;
        }catch(error){assertCurrent();lastError=error;}
      }
      throw lastError??new Error('没有可用的检测地址');
    };
    try{
      // A rule may send the test URL DIRECT. Verify the selected proxy policy separately.
      // Periodic probes use only the policy when known, avoiding two metered requests.
      let result;
      if(!background||!policy){
        result=await tryTargets(url=>this.connectionProbe(`http://127.0.0.1:${this.status.port}`,url,{signal:combined,timeout}));
      }
      if(policy){
        const limit=Math.min(timeout??5000,policyTimeout??5000,5000);
        try{
          const through=await tryTargets(url=>this.probePolicy(policy,url,combined,limit));
          result={...result,delay:through.delay};
        }catch{assertCurrent();throw uplinkUnavailable('当前规则的代理出口未通过验证，请更换前置节点或检查落地');}
      }
      assertCurrent();
      Object.assign(this.status,{network:'online',networkCheckedAt:Date.now(),networkDelay:result.delay});
      if(!background||previous==='failed')this.log('info',`代理出口可用，检测耗时 ${result.delay} ms`);
      this.changed();return result;
    }catch(error){
      assertCurrent();
      Object.assign(this.status,{network:'failed',networkDelay:0,networkCheckedAt:Date.now()});this.changed();
      if(!background||previous!=='failed')this.log('warn','当前代理未通过联网检测');
      throw error;
    }finally{if(this.healthAbort===controller)this.healthAbort=null;}
  }
  async fault(reason) {
    if(this.stopping||this.status.phase==='stopped')return;
    const running=this.status.phase==='running',port=this.status.port,lease=this.lease.lease;
    this.log('error',reason);
    try {
      const restored=await this.stop();
      if(running)this.onFault?.({reason,port,allowProxySnapshot:restored?.changed&&!restored.disabledDeadProxy?lease?.before:undefined});
    } catch(error) {
      this.log('error',error.message);
    }
  }
  stop() {
    if(this.stopPromise) return this.stopPromise;
    this.stopPromise=this.finishStop().finally(()=>{this.stopPromise=null;});
    return this.stopPromise;
  }
  async finishStop() {
    this.cancelConnectivity();
    this.startAbort?.abort();
    this.stopping=true; this.generation++; clearInterval(this.timer);
    this.status.phase='stopping'; this.changed();
    await this.acquiringLease?.catch(()=>{});
    let releaseError,restored;
    try { restored=await this.lease.release();if(restored?.disabledDeadProxy)this.log('info','原本机代理已不再运行，已关闭该失效代理，避免退出后断网'); } catch(e) { releaseError=e; this.log('error','系统代理恢复失败，已保留恢复记录'); }
    if(this.tunActive){
      try{await this.api('/configs','PATCH',{tun:{enable:false}},2500);}
      catch{this.log('warn','TUN 未能通过接口关闭，正在停止 WZ 内核并释放网卡');}
      this.tunActive=false;
    }
    const child=this.child; this.child=null;
    let serviceError;
    if(this.serviceActive){try{await this.nativeService.stop();this.serviceActive=false;}catch(e){serviceError=e;this.log('error','系统内核停止失败，请返回代理页点击“恢复网络”重试。');}}
    await this.pac?.close().catch(()=>{});this.pac=null;this.status.pacURL=undefined;
    const childRunning=child?.exitCode===null&&child.signalCode===null;
    if(child && (childRunning||!child.stdout?.destroyed||!child.stderr?.destroyed)) {
      await new Promise(resolve=>{ const timer=setTimeout(resolve,3500); child.once('close',()=>{clearTimeout(timer);resolve();});if(childRunning)child.kill(); });
    }
    const guardian=this.guardian; this.guardian=null;
    if(guardian?.connected) {
      if(releaseError||serviceError) guardian.disconnect();
      else guardian.send({type:'disarm'},()=>{});
    }
    await fs.rm(this.runtimeFile,{force:true}).catch(()=>{});
    const restorePending=!!(releaseError||serviceError);
    const proxyWarning=releaseError?'Windows 代理尚未恢复，请重试恢复。':serviceError?'WZ 系统内核尚未停止，请重试恢复。':'';
    Object.assign(this.status,{phase:'stopped',activeExitId:null,activeFront:null,systemProxy:!!releaseError,proxyWarning,restorePending,network:'unknown',networkDelay:0,networkCheckedAt:0,startedAt:0,upSpeed:0,downSpeed:0,connections:[]});
    this.stopping=false; this.changed();
    if(!releaseError&&this.recovery)await this.recovery.unregister().catch(()=>{});
    if(serviceError)throw serviceError;
    if(releaseError) throw releaseError;
    return restored;
  }
}
