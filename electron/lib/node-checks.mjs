import path from 'node:path';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {Runtime} from './runtime.mjs';
import {parseConfig} from './config.mjs';
import {cancelled} from './net.mjs';
import {chosenProfiles} from './route-options.mjs';
import {providerNodeGroup} from './fallback-routes.mjs';
import {exitCatalog} from './subscription-exits.mjs';

const key=node=>JSON.stringify([node.provider??'',node.name]);
export class NodeChecks {
  constructor(service){this.service=service;this.last=null;this.remote=new Map();}
  cancel(){
    this.controller?.abort(cancelled());
    this.runtime?.cancelStarting();
  }
  changed(){this.service.emit('change');}
  reset(){
    this.last=null;
    for(const [id,cache] of this.remote){
      if(!this.service.vault.data.profiles.some(p=>p.id===id&&p.raw===cache.raw))this.remote.delete(id);
    }
  }
  async run(payload,external){
    if(this.controller)throw Error('已有节点检测正在运行。');
    const s=this.service,d=s.vault.data,scope=payload.profileId||'';
    const selected=chosenProfiles(d);
    const profiles=scope?[d.profiles.find(p=>p.id===scope&&!p.proxyProduct)]:selected.map(id=>d.profiles.find(p=>p.id===id));
    if(!profiles.length||profiles.some(p=>!p))throw Error('请先选择一个订阅厂家。');
    const controller=this.controller=new AbortController();
    const signal=AbortSignal.any([external,controller.signal]);
    const root=path.join(s.root,'temp','node-check-'+randomUUID());
    const prior=this.last;
    const status={scope,stage:payload.refresh?'refresh':'loading',total:0,completed:0,rows:{},failures:0,updated:0};
    this.last=status;this.changed();
    let rt;
    try{
      signal.throwIfAborted();
      if(payload.refresh){
        for(const p of profiles){
          if(!p.url)continue;
          try{await s.refresh(p.id,true,signal);status.updated++;}
          catch{signal.throwIfAborted();status.failures++;}
        }
        this.last=status;this.changed();
      }
      const profile=scope?s.vault.data.profiles.find(p=>p.id===scope):s.active();
      if(!profile)throw Error('来源订阅已变化，请重新选择。');
      const raw=scope?profile.raw:s.effectiveRaw??profile.raw;
      const cfg=parseConfig(raw),providers=cfg['proxy-providers']??{};
      for(const name of Object.keys(providers)){
        if(/^WZ 落地源 [0-9a-f]{16}$/.test(name)){delete providers[name];continue;}
        providers[name]['health-check']={enable:false};
      }
      const hasProviders=Object.keys(providers).length>0;
      const catalog=()=>scope?exitCatalog(s,scope):s.routeCatalog();
      // All requests use a private, short-lived core. Never modify the live group or its scores.
      if(hasProviders||!payload.refresh){
        const settings={...s.vault.data.settings,port:0,mode:'rule',tun:false,systemProxy:false,serviceMode:'direct',allowLan:false};
        const empty={enabled:false};
        const minimal={'proxy-providers':providers,proxies:cfg.proxies??[],rules:['MATCH,REJECT']};
        for(const field of ['dns','ipv6','hosts','unified-delay','tcp-concurrent','global-client-fingerprint'])if(cfg[field]!=null)minimal[field]=cfg[field];
        rt=this.runtime=new Runtime({root,resources:s.resources,log(){},changed(){},warmupOnStart:false,
          adapter:async()=>{throw Error('节点检测不允许接管系统网络');},
          prepareAssets:(text,options)=>s.ensureProviderAssets(text,{...options,destination:rt.dir,profiles,signal,fresh:!!payload.refresh})});
        rt.core=s.runtime.core;
        await rt.start(JSON.stringify(minimal),settings,empty);
        signal.throwIfAborted();
        if(hasProviders){
          if(scope){
            const result=await rt.api('/providers/proxies','GET',undefined,6000,signal);
            const list=Object.fromEntries(Object.entries(result.providers??{}).map(([name,p])=>[name,{proxies:(p.proxies??[]).map(({name,type})=>({name,type}))}]));
            this.remote.set(scope,{raw,providers:list});
          }else await s.refreshRouteProviders(rt,signal);
        }
        if(!payload.refresh){
          const nodes=catalog().nodes.filter(n=>!payload.only||key(n)===payload.only);
          if(!nodes.length)throw Error('没有可检测的订阅节点，请先更新节点。');
          const groups=[];
          const jobs=nodes.map((n,i)=>{
            if(!n.provider)return {node:n,target:n.name};
            const target='WZ 测试 '+i;
            groups.push(providerNodeGroup(target,n.name,n.provider));
            return {node:n,target};
          });
          if(groups.length)await rt.reload(JSON.stringify({...minimal,'proxy-groups':groups}),settings,empty,{},signal);
          status.stage='testing';status.total=jobs.length;
          if(payload.only&&prior?.scope===scope)status.rows={...prior.rows};
          for(const {node} of jobs)status.rows[key(node)]={state:'queued'};
          this.changed();
          let next=0;
          const timeout=Math.min(8000,Math.max(1000,settings.testTimeout||5000));
          const params=new URLSearchParams({url:settings.testUrl,timeout:String(timeout)});
          const worker=async()=>{
            while(next<jobs.length&&!signal.aborted){
              const {node,target}=jobs[next++],id=key(node);
              status.rows[id]={state:'testing'};this.changed();
              const start=Date.now();
              try{
                const result=await rt.api('/proxies/'+encodeURIComponent(target)+'/delay?'+params,'GET',undefined,timeout+750,signal);
                if(!Number.isFinite(result?.delay)||result.delay<=0)throw Error('unavailable');
                status.rows[id]={state:'ok',delay:result.delay,at:Date.now()};
              }catch(e){
                if(signal.aborted)return;
                const timed=Date.now()-start>=timeout-100||/timed?\s*out|timeout|超时/i.test(e.message);
                status.rows[id]={state:timed?'timeout':'failed',at:Date.now()};
              }
              status.completed++;this.changed();
            }
          };
          await Promise.all(Array.from({length:Math.min(6,jobs.length)},()=>worker()));
        }
      }
      signal.throwIfAborted();
      status.stage=payload.refresh?'updated':'done';status.at=Date.now();
      return {completed:status.completed,failures:status.failures,updated:status.updated};
    }catch(e){
      status.stage=signal.aborted?'cancelled':'error';
      for(const [k,v]of Object.entries(status.rows))if(['queued','testing'].includes(v.state))delete status.rows[k];
      if(signal.aborted)throw cancelled();
      throw e;
    }finally{
      try{if(rt)await rt.stop();}
      finally{
        this.runtime=null;this.controller=null;
        await fs.rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:150}).catch(()=>{});
        this.changed();
      }
    }
  }
}
