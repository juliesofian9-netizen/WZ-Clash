import YAML from 'yaml';
import manifest from '../../package.json' with {type:'json'};
const {version}=manifest;
import {parseConfig,compileConfig,subscriptionURL,subscriptionInfo,summarize,LIMIT} from '../../electron/lib/config.mjs';
import {mergeSubscriptions} from '../../electron/lib/merge-subscriptions.mjs';
import {applyFrontChoice,applyResolver,checkedResolver,chosenProfiles,profilePrefix,autoFront,priorityFront,exitGroup,poolMember} from '../../electron/lib/route-options.mjs';
import {fallbackCatalog,providerNodeGroup} from '../../electron/lib/fallback-routes.mjs';
import {bindSubscriptionExits,exitCatalog} from '../../electron/lib/subscription-exits.mjs';
import {LandingSources,sourceSummary} from '../../electron/lib/landing-sources.mjs';
import {connectionSettings,updatedSettings} from '../../electron/lib/settings.mjs';
import {randomBytes,randomUUID,cancelled} from './compat.mjs';

const now=()=>Date.now(),pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const key=n=>JSON.stringify([n.provider??'',n.name]);
const testUrl='https://www.gstatic.com/generate_204';
const blank=()=>({phase:'stopped',startedAt:0,systemProxy:false,port:0,network:'unknown',downSpeed:0,upSpeed:0});
const idle=()=>({phase:'idle',attempt:0,retryAt:0});
const fresh=()=>({profiles:[],activeId:null,landings:[],enhancements:{mergedProfileIds:[]},selections:{},
  settings:{...connectionSettings('rule'),theme:'system',port:0,fontSize:16,testUrl},
  chain:{enabled:false,hops:[],strategy:'priority',upstream:autoFront},frontChoice:{mode:'auto'}});
function merged(d){
  const profiles=chosenProfiles(d).map(id=>d.profiles.find(p=>p.id===id));
  if(!profiles.length)return null;
  return mergeSubscriptions(parseConfig(profiles[0].raw),profiles.slice(1).map(profile=>({profile,config:parseConfig(profile.raw)})));
}
export function mobileConfig(d,session,preview){
  const config=preview??merged(d);
  if(!config)throw Error('请先选择订阅');
  const settings={...d.settings,tun:false,mode:preview?'rule':d.settings.mode};
  const chain=preview?{enabled:false}:d.chain;
  if(!preview){
    applyFrontChoice(config,d.frontChoice,settings);
    bindSubscriptionExits(config,d);
  }
  applyResolver(config,d.resolverChoice);
  const output=YAML.parse(compileConfig(config,settings,chain,session),{maxAliasCount:50});
  for(const k of ['interface-name','routing-mark','url-rewrite'])delete output[k];
  output['find-process-mode']='off';
  output['log-level']='silent';
  output.tun={enable:false,stack:'gvisor','auto-route':false,'auto-detect-interface':false,
    'dns-hijack':['any:53'],'inet4-address':['172.19.0.1/30'],mtu:1400};
  // Pin the global policy before the first packet. Explicitly avoid inheriting
  // the subscription's previously selected direct route.
  const target=settings.mode==='direct'?'DIRECT':chain.enabled?exitGroup:config['wz-global-route'];
  if(settings.mode==='global'&&target){
    output['proxy-groups']=output['proxy-groups'].filter(g=>g.name!=='GLOBAL');
    output['proxy-groups'].push({name:'GLOBAL',type:'select',proxies:[target]});
  }
  return {config:JSON.stringify(output),target,front:config['wz-global-route']};
}
function select(d,ids){
  if(!Array.isArray(ids)||new Set(ids).size!==ids.length||ids.some(id=>!d.profiles.find(p=>p.id===id)))throw Error('请选择有效的订阅');
  const old=d.activeId;
  d.activeId=ids.includes(old)?old:ids[0]??null;
  d.enhancements.mergedProfileIds=ids.filter(id=>id!==d.activeId);
  const c=merged(d)??{};
  const keep=item=>{
    const owner=d.profiles.find(p=>p.id!==old&&(item.provider??item.name)?.startsWith(profilePrefix(p)));
    if(!ids.includes(owner?.id??old))return [];
    const trim=v=>v&&owner?.id===d.activeId&&v.startsWith(profilePrefix(owner))?v.slice(profilePrefix(owner).length):v;
    const ref={name:trim(item.name),provider:trim(item.provider)};
    return (ref.provider?Object.hasOwn(c['proxy-providers']??{},ref.provider):[...(c.proxies??[]),...(c['proxy-groups']??[])].some(n=>n.name===ref.name))?[ref]:[];
  };
  const choice=d.frontChoice;
  const members=(choice.members??(choice.mode==='node'?[choice]:[])).flatMap(keep);
  setFront(d,!members.length?{mode:'auto'}:choice.mode==='priority'?{mode:'priority',members}:{mode:'node',...members[0]});
}
function setFront(d,choice){
  d.frontChoice=choice;
  d.chain.upstream=choice.mode==='auto'?autoFront:choice.mode==='priority'?priorityFront:choice.name;
  d.chain.upstreamProvider=choice.provider;
}
export class MobileService{
  constructor(call,host){
    this.call=call;this.host=host;this.listeners=new Set();this.nodeChecks={remote:new Map()};
    this.localOnly=host==='ios-lite'||host==='harmony-lite';
    this.runtime={status:blank()};this.vault={data:fresh(),save:()=>this.persist(this.vault.data)};
    this.landing=new LandingSources(this);this.queue=Promise.resolve();
    this.retry=idle();
  }
  async init(){
    const raw=await this.call('load');
    if(raw)this.vault.data=JSON.parse(raw);
    this.cache();
    const s=this.vault.data.session;
    if(s&&await this.call('status')){
      this.runtime.status={...blank(),phase:'running',startedAt:s.startedAt,port:s.port,network:'checking'};
      await this.check().catch(()=>{});
    }
  }
  cache(){
    this.config=merged(this.vault.data);
    this.providers={};this.nodeChecks.remote.clear();this.report=null;
    this.catalog=fallbackCatalog(this.config??{});
  }
  routeCatalog(){return this.catalog}
  persist(data){return this.call('save',{text:JSON.stringify(data)})}
  emit(){for(const fn of this.listeners)fn(this.state())}
  state(){
    const d=this.vault.data,{enabled,hops,upstream,upstreamProvider,strategy}=d.chain;
    return {version,host:this.host,activeId:d.activeId,selectedProfileIds:chosenProfiles(d),reconnect:this.retry,
      profiles:d.profiles.map(({id,name,source,url,nodes,usage,updatedAt,error})=>({id,name,source,urlHost:new URL(url).hostname,nodes,usage,updatedAt,error:!!error})),
      settings:d.settings,frontChoice:d.frontChoice,resolverChoice:d.resolverChoice,dnsOverride:{enabled:false},
      chain:{enabled,upstream,upstreamProvider,strategy,hops:hops.map(({id})=>({id}))},
      landings:d.landings.map(sourceSummary),activeLandingId:d.activeLandingId,upstreams:(this.config?.['proxy-groups']??[]).filter(g=>!g.hidden).map(({name,type})=>({name,type,group:true})),
      fallbackCatalog:this.catalog,runtime:{...this.runtime.status},nodeChecks:this.report?{...this.report,rows:{...this.report.rows}}:null};
  }
  dispatch(action,p={}){
    if(action==='exitCatalog')return Promise.resolve(exitCatalog(this,p.profileId));
    if(['disconnect','cancelNodeChecks','cancelOperation'].includes(action)){
      this.controller?.abort(cancelled());
      if(action==='disconnect'){
        this.retry=idle();
        if(this.controller)void this.call('cancel').catch(()=>{});
      }
      else return Promise.resolve();
    }
    const run=async()=>{
      const ctrl=this.controller=new AbortController();
      try{return await this.execute(action,p,ctrl.signal)}
      catch(e){if(ctrl.signal.aborted)throw cancelled();throw e}
      finally{this.controller=null;this.emit()}
    };
    const result=this.queue.then(run);this.queue=result.catch(()=>{});return result;
  }
  async execute(action,p,signal){
    const d=this.vault.data;
    switch(action){
      case 'importURL':return this.download(p.url,null,signal);
      case 'refresh':return this.refresh(p.id,signal);
      case 'deleteProfile':
        if(d.landings.some(l=>l.subscription?.profileId===p.id))throw Error('请先移除引用此订阅的落地');
        return this.transaction(next=>{select(next,chosenProfiles(next).filter(id=>id!==p.id));next.profiles=next.profiles.filter(x=>x.id!==p.id)},{signal});
      case 'selectSources':return this.transaction(next=>select(next,p.ids),{signal});
      case 'settings':
        if(Object.keys(p).some(k=>!['port','theme'].includes(k)))throw Error('设置无效');
        return this.transaction(next=>{next.settings=updatedSettings(next.settings,p)},{signal,apply:'port' in p});
      case 'setResolver':return this.transaction(next=>{next.resolverChoice=checkedResolver(p.mode,p.servers)},{signal});
      case 'connectionMode':
        if(this.localOnly&&p.mode==='tun')throw Error('本机代理版不支持系统 VPN');
        return this.transaction(next=>Object.assign(next.settings,connectionSettings(p.mode)),{signal});
      case 'copyPort':
        if(!this.localOnly||this.runtime.status.phase!=='running')throw Error('请先连接本机代理');
        return this.call('copyPort',{port:this.runtime.status.port});
      case 'selectFront':{
        const known=new Set(this.catalog.nodes.map(key));
        if(p.mode==='priority'){
          if(!p.members?.length||p.members.some(n=>!known.has(key(n)))||new Set(p.members.map(key)).size!==p.members.length)throw Error('请选择不同的可用节点');
        }else if(p.mode!=='auto'&&(p.mode!=='node'||!known.has(key(p))&&!this.config?.['proxy-groups']?.some(g=>g.name===p.name&&g.name!=='GLOBAL')))throw Error('节点不可用，请重新选择');
        return this.transaction(next=>setFront(next,p),{signal});
      }
      case 'saveExitSource':return this.landing.save(p,signal);
      case 'selectExitPool':return this.landing.select(p,signal);
      case 'exitDetails':return this.landing.details(p.id);
      case 'refreshExitSource':return this.landing.refresh(p.id,signal);
      case 'removeExitSource':return this.landing.remove(p.id,signal);
      case 'loadFallbackCatalog':
      case 'measureNodes':
      case 'updateNodes':return this.measure(p,action,signal);
      case 'connect':{
        if(this.runtime.status.phase!=='stopped')return;
        try{await this.start(d,signal);this.retry=idle()}
        catch(e){
          if(e.code!=='UPLINK'||signal.aborted){this.retry=idle();throw e}
          const attempt=this.retry.attempt+1;
          this.retry={phase:'waiting',attempt,retryAt:now()+Math.min(60000,3500*2**Math.min(attempt-1,5))};
        }
        return;
      }
      case 'disconnect':this.retry=idle();return this.stop();
      case 'checkConnectivity':return this.check();
      case 'due':
        for(const profile of [...d.profiles])if(now()-profile.updatedAt>=profile.intervalHours*3600000)await this.refresh(profile.id,signal).catch(()=>{});
        return this.landing.refreshDue(signal);
      default:throw Error('不支持该操作');
    }
  }
  async transaction(change,{apply=true,signal}={}){
    const d=this.vault.data,next=structuredClone(d);
    await change(next);signal?.throwIfAborted();
    const running=this.runtime.status.phase==='running'&&apply;
    if((running||this.retry.phase!=='idle')&&!next.activeId)throw Error('请先断开连接或取消接续，再取消全部订阅');
    if(next.activeId&&apply){
      const {config}=mobileConfig(next,this.session(next));
      await this.call('validate',{config});signal?.throwIfAborted();
    }
    if(running){
      await this.stop();
      try{await this.start(next,signal)}
      catch(e){
        if(!signal?.aborted)await this.start(d,signal).catch(()=>{});
        throw e;
      }
    }else await this.persist(next);
    this.vault.data=next;
    if(d.activeId!==next.activeId||d.profiles.length!==next.profiles.length||JSON.stringify(chosenProfiles(d))!==JSON.stringify(chosenProfiles(next))||next.profiles.some(p=>!d.profiles.find(q=>q.id===p.id&&q.raw===p.raw)))this.cache();
    this.emit();
  }
  async refresh(id,signal){
    const p=this.vault.data.profiles.find(x=>x.id===id);
    if(!p)throw Error('此订阅已移除');
    try{await this.download(p.url,p,signal)}
    catch(e){if(!signal.aborted){p.error=true;await this.vault.save()}throw e}
  }
  async download(input,old,signal){
    let url;try{url=subscriptionURL(input)}catch{throw Error('请输入有效的 Clash 或 Mihomo 订阅链接')}
    const d=this.vault.data;
    if(!old&&d.profiles.some(p=>p.url===url))throw Error('该订阅已添加，可直接更新');
    const r=await this.call('http',{url,headers:{'User-Agent':'clash.meta/1.19.33 WZ-Clash/'+version},limit:LIMIT,redirect:true});
    signal.throwIfAborted();
    if(r.status<200||r.status>=300)throw Error('订阅下载失败，HTTP '+r.status);
    const config=parseConfig(r.text),info=subscriptionInfo(new Headers(r.headers??{}));
    for(const group of ['proxy-providers','rule-providers']){
      if(Object.values(config[group]??{}).some(p=>p.type==='file'))throw Error('请使用包含节点或在线提供者的订阅链接');
    }
    const profile={...info,...summarize(config),source:'url',id:old?.id??randomUUID(),name:old?.name||info.name||new URL(url).hostname,
      url,raw:r.text,updatedAt:now(),createdAt:old?.createdAt??now()};
    const single=fresh();single.activeId=profile.id;single.profiles=[profile];
    await this.call('validate',{config:mobileConfig(single,this.session(single)).config});
    await this.transaction(next=>{
      if(old)next.profiles[next.profiles.findIndex(p=>p.id===old.id)]=profile;
      else {next.profiles.push(profile);if(!next.activeId)select(next,[profile.id])}
    },{signal,apply:!d.activeId||!!old&&(chosenProfiles(d).includes(old.id)||d.landings.some(l=>l.subscription?.profileId===old.id))});
  }
  session(d){
    const random=()=>20000+crypto.getRandomValues(new Uint16Array(1))[0]%38000;
    const port=d.settings.port||random();let controllerPort=random();while(port===controllerPort)controllerPort=random();
    return {port,controllerPort,secret:randomBytes(32).toString('hex'),startedAt:now()};
  }
  async api(s,path,method='GET',body){
    const r=await this.call('http',{url:'http://127.0.0.1:'+s.controllerPort+path,method,body:body?JSON.stringify(body):undefined,
      headers:{Authorization:'Bearer '+s.secret,'Content-Type':'application/json'},limit:8*1024*1024,local:true});
    if(r.status<200||r.status>=300)throw Error('内核请求失败');
    return r.text?JSON.parse(r.text):{};
  }
  async ready(s,signal){
    const deadline=now()+14000;
    while(now()<deadline){
      signal.throwIfAborted();
      let cfg;try{cfg=await this.api(s,'/configs')}catch{await pause(160);continue}
      if(cfg['mixed-port']!==s.port||s.vpn&&cfg.tun?.enable!==true)throw Error('内核未能接入所选端口或 VPN');
      return;
    }
    throw Error('内核启动超时，请检查端口和订阅');
  }
  async delay(s,name){
    for(const url of [testUrl,'https://cp.cloudflare.com/generate_204']){
      try{
        const r=await this.api(s,'/proxies/'+encodeURIComponent(name)+'/delay?timeout=5000&url='+encodeURIComponent(url));
        if(r.delay>0)return r.delay;
      }catch{}
    }
    throw Object.assign(Error('出口验证失败，请检查节点和 DNS'),{code:'UPLINK'});
  }
  async start(d,signal){
    const s=this.session(d);
    if(this.host==='android'){
      const ports=await this.call('ports',{port:d.settings.port});
      s.port=ports.port;s.controllerPort=ports.controllerPort;
    }
    const {config,target,front}=mobileConfig(d,s);
    Object.assign(s,{target,front,vpn:!this.localOnly});
    this.runtime.status={...blank(),phase:'starting'};this.emit();
    try{
      // Check the selected chain in an isolated process before requesting a system route.
      if(s.vpn)await this.preview(config,s,signal,async()=>{await this.delay(s,target)});
      signal.throwIfAborted();
      await this.call('start',{config,preview:false});
      await this.ready(s,signal);
      const delay=await this.delay(s,target);signal.throwIfAborted();
      d.session=s;
      await this.persist(d);
      this.runtime.status={...blank(),phase:'running',network:'online',port:s.port,startedAt:s.startedAt,networkCheckedAt:now(),networkDelay:delay};
      this.lastTraffic=null;this.emit();
    }catch(e){
      let pending=false;
      await this.call('stop',{preview:false}).catch(()=>{pending=true});
      delete d.session;this.runtime.status={...blank(),restorePending:pending};this.emit();
      if(pending)throw Error('未能确认 VPN 已断开，请重试恢复');
      throw e;
    }
  }
  async preview(config,s,signal,fn){
    try{
      await this.call('start',{config,preview:true});
      await this.ready({...s,vpn:false},signal);
      return await fn();
    }finally{await this.call('stop',{preview:true})}
  }
  async stop(){
    this.runtime.status.phase='stopping';this.emit();
    try{await this.call('stop',{preview:false})}
    catch(e){this.runtime.status.restorePending=true;this.runtime.status.phase='stopped';throw e}
    this.runtime.status=blank();delete this.vault.data.session;await this.vault.save();this.emit();
  }
  async check(){
    const s=this.vault.data.session,r=this.runtime.status;
    if(!s||r.phase!=='running')return;
    try{r.networkDelay=await this.delay(s,s.target);r.network='online'}
    catch(e){r.network='failed';throw e}
    finally{r.networkCheckedAt=now();this.emit()}
  }
  async tick(){
    if(this.ticking||this.controller||document.hidden)return;
    this.ticking=true;
    try{
      const d=this.vault.data,s=d.session,r=this.runtime.status;
      if(this.retry.phase==='waiting'&&now()>=this.retry.retryAt){
        this.retry={...this.retry,phase:'recovering'};
        await this.dispatch('connect');return;
      }
      if(r.phase==='running'&&s){
        if(!await this.call('status')){
          if(!this.controller&&r===this.runtime.status){this.runtime.status=blank();this.emit()}
          return;
        }
        const traffic=await this.api(s,'/connections');
        const t=now();
        if(this.lastTraffic)for(const k of ['up','down'])r[k+'Speed']=Math.max(0,(traffic[k+'loadTotal']-this.lastTraffic[k+'loadTotal'])*1000/Math.max(1,t-this.lastTraffic.at))||0;
        this.lastTraffic={at:t,uploadTotal:traffic.uploadTotal,downloadTotal:traffic.downloadTotal};
        const proxies=(await this.api(s,'/proxies')).proxies;
        let n=s.front;
        for(let i=0;n&&i<12&&proxies[n]?.now;i++)n=proxies[n].now;
        r.activeFront=n;r.activeExitId=d.chain.enabled&&d.settings.mode!=='direct'?d.chain.hops.find((h,i)=>poolMember(h,i)===proxies[exitGroup]?.now)?.id:null;
        if(t-r.networkCheckedAt>(r.network==='failed'?3500:10000))await this.check();
        this.emit();
      }
      if(now()-(this.due??0)>60000&&!this.controller){this.due=now();await this.dispatch('due')}
    }catch{if(this.runtime.status.phase==='running'){this.runtime.status.network='failed';this.emit()}}
    finally{this.ticking=false}
  }
  async measure(p,action,signal){
    const scope=p.profileId??'',ids=scope?[scope]:chosenProfiles(this.vault.data);
    if(!ids.length)throw Error('请先选择订阅');
    const previous=this.report,report={scope,stage:'loading',total:0,completed:0,failures:0,updated:0,rows:{}};
    this.report=report;this.emit();
    try{
      if(action==='updateNodes')for(const id of ids){
        try{await this.refresh(id,signal);report.updated++}catch{signal.throwIfAborted();report.failures++}
        this.report=report;this.emit();
      }
      const d=this.vault.data,profile=d.profiles.find(x=>x.id===scope);
      const cfg=scope?parseConfig(profile.raw):this.config;
      const minimal={proxies:cfg.proxies??[],rules:['MATCH,REJECT'],'proxy-providers':structuredClone(cfg['proxy-providers']??{}),dns:cfg.dns,hosts:cfg.hosts};
      for(const provider of Object.values(minimal['proxy-providers']))provider['health-check']={enable:false};
      const live=this.localOnly&&this.runtime.status.phase==='running';
      if(live)throw Error('请先断开本机代理，再进行独立节点检测。');
      const session=this.session(fresh());
      const run=fn=>this.preview(mobileConfig(d,session,minimal).config,session,signal,fn);
      if(Object.keys(minimal['proxy-providers']).length){
        await run(async()=>{
          const {providers}=await this.api(session,'/providers/proxies');
          if(scope)this.nodeChecks.remote.set(scope,{raw:profile.raw,providers});
          else this.catalog=fallbackCatalog(cfg,providers);
        });
      }
      if(action!=='measureNodes'){report.stage='updated';return}
      const nodes=(scope?exitCatalog(this,scope):this.catalog).nodes.filter(n=>!p.only||key(n)===p.only);
      if(!nodes.length)throw Error('没有可测速节点');
      if(p.only&&previous?.scope===scope)report.rows={...previous.rows};
      const groups=minimal['proxy-groups']=[];
      const jobs=nodes.map((n,i)=>{
        report.rows[key(n)]={state:'queued'};
        const name=n.provider?'WZ 测试 '+i:n.name;
        if(n.provider)groups.push(providerNodeGroup(name,n.name,n.provider));
        return {name,id:key(n)};
      });
      report.stage='testing';report.total=jobs.length;this.emit();
      await run(async()=>{
        let cursor=0;
        const worker=async()=>{
          while(cursor<jobs.length&&!signal.aborted){
            const {id,name}=jobs[cursor++],start=now();
            report.rows[id]={state:'testing'};this.emit();
            try{
              const result=await this.api(session,'/proxies/'+encodeURIComponent(name)+'/delay?timeout=5000&url='+encodeURIComponent(testUrl));
              if(!(result.delay>0))throw Error();
              report.rows[id]={state:'ok',delay:result.delay,at:now()};
            }catch{report.rows[id]={state:now()-start>4800?'timeout':'failed',at:now()}}
            report.completed++;this.emit();
          }
        };
        await Promise.all(Array.from({length:Math.min(jobs.length,6)},worker));
        signal.throwIfAborted();
      });
      report.stage='done';
    }catch(e){
      report.stage=signal.aborted?'cancelled':'error';
      for(const [k,v] of Object.entries(report.rows))if(['queued','testing'].includes(v.state))delete report.rows[k];
      throw e;
    }finally{this.emit()}
  }
}

