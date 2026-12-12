import {parseConfig} from './config.mjs';
import {fallbackCatalog} from './fallback-routes.mjs';
import {autoFront,priorityFront,chosenProfiles,profilePrefix,poolMember} from './route-options.mjs';

function getProfile(data,id){
  const profile=data.profiles.find(p=>p.id===id&&!p.proxyProduct&&p.source!=='isp');
  if(!profile)throw Error('来源订阅已移除，请重新选择落地节点。');
  return profile;
}
const usable=n=>!/^WZ-ISP-|^(剩余流量|套餐到期|距离下次重置)/.test(n.name);
export function exitCatalog(service,id){
  const data=service.vault.data,profile=getProfile(data,id);
  const raw=parseConfig(profile.raw);
  const loaded=service.nodeChecks?.remote.get(id);
  const catalog=fallbackCatalog(raw,loaded?.raw===profile.raw?loaded.providers:undefined),selected=chosenProfiles(data).includes(id);
  const nodes=catalog.nodes.filter(usable),pending=new Set(catalog.pendingProviders);
  if(selected&&pending.size){
    const prefix=data.activeId===id?'':profilePrefix(profile);
    const current=service.routeCatalog();
    for(const provider of catalog.pendingProviders){
      const merged=prefix+provider;
      if(current.pendingProviders?.includes(merged))continue;
      for(const node of current.nodes){
        if(node.provider===merged&&usable(node))nodes.push({...node,provider});
      }
      pending.delete(provider);
    }
  }
  const selectedFront=data.frontChoice?.mode==='priority'?data.frontChoice.members:
    data.frontChoice?.mode==='auto'?[]:[{name:data.chain.upstream,provider:data.chain.upstreamProvider}];
  const prefix=data.activeId===id?'':profilePrefix(profile);
  if(!data.chain.upstreamProvider&&data.selections?.[data.chain.upstream]&&data.frontChoice?.mode!=='priority'&&data.frontChoice?.mode!=='auto'){
    selectedFront.push({name:data.selections[data.chain.upstream]});
  }
  return {pending:pending.size,selected,nodes:nodes.map(({name,type,provider})=>({
    name,type,provider,
    front:selected&&selectedFront.some(n=>provider?n.provider===prefix+provider&&n.name===name:!n.provider&&n.name===prefix+name)
  }))};
}

// Resolve saved references from their original supplier, never from a same-name
// node in the currently selected profile. No credentials are copied into the vault.
export function bindSubscriptionExits(config,data){
  delete config['wz-exit-bindings'];
  const chain=data.chain;
  if(!chain?.enabled||data.settings.mode==='direct'||!chain.strategy)return;
  const selected=chosenProfiles(data),sources=new Map(),bindings={};
  const forbidden=new Set(),excludedProviders=new Set();
  for(const [index,hop] of (chain.hops??[]).entries()){
    const ref=hop.subscription;if(!ref)continue;
    const profile=getProfile(data,ref.profileId);
    if(!sources.has(profile.id))sources.set(profile.id,parseConfig(profile.raw));
    const raw=sources.get(profile.id);
    const key=poolMember(hop,index);
    const prefix=profile.id===data.activeId?'':profilePrefix(profile);
    if(ref.provider){
      const p=raw['proxy-providers']?.[ref.provider];
      if(!p||!Object.hasOwn(raw['proxy-providers'],ref.provider))throw Error('落地节点的提供者已移除，请重新选择。');
      const alias='WZ 落地源 '+key.slice(-16);
      const providers=config['proxy-providers']??={};
      if(Object.hasOwn(providers,alias))throw Error('订阅中存在与落地提供者同名的配置');
      providers[alias]=structuredClone(p);
      bindings[key]={provider:alias,name:ref.name};
      if(selected.includes(profile.id)){
        excludedProviders.add(ref.name);
        if(chain.upstreamProvider===prefix+ref.provider&&chain.upstream===ref.name)throw Error('前置与落地不能是同一节点。');
        if(data.frontChoice?.members?.some(n=>n.provider===prefix+ref.provider&&n.name===ref.name))throw Error('请先从前置优先级中移除该落地节点。');
      }
    }else{
      const node=raw.proxies?.find(n=>n.name===ref.name);
      if(!node||!usable(node)||/^(direct|reject|reject-drop|pass|dns|compatible)$/i.test(node.type))throw Error('订阅中已找不到落地节点，请重新选择。');
      bindings[key]={node:structuredClone(node)};
      if(selected.includes(profile.id))forbidden.add(prefix+ref.name);
    }
  }
  if(!Object.keys(bindings).length)return;
  config['wz-exit-bindings']=bindings;
  const groups=config['proxy-groups']??[];
  if(chain.upstream===autoFront){
    const group=groups.find(g=>g.name===autoFront);
    if(!group)throw Error('自动前置不可用，请重新选择。');
    if(group.proxies)group.proxies=group.proxies.filter(n=>!forbidden.has(n));
    if(excludedProviders.size){
      const escape=name=>name.replace(/[.*+?^$()|[\]{}\\]/g,'\\$&');
      group['exclude-filter']='^(?:'+[...excludedProviders].map(escape).join('|')+')$';
      group['empty-fallback']='REJECT';
    }
    if(!group.proxies?.length&&!group.use?.length)throw Error('没有可用的前置节点，请添加其他节点或订阅。');
  }else if(!chain.upstreamProvider){
    const visiting=new Set();
    const blocked=name=>forbidden.has(name)||excludedProviders.has(name);
    const prune=name=>{
      if(blocked(name))throw Error('前置与落地不能使用同一节点，请指定不同的前置节点。');
      if(visiting.has(name))return;
      visiting.add(name);
      const group=groups.find(g=>g.name===name);
      if(!group)return;
      if(group['include-all']||group['include-all-proxies']||group['include-all-providers'])throw Error('该前置策略包含全部节点，请选择单个前置或使用自动选择。');
      if(blocked(data.selections?.[name])||name===priorityFront&&group.proxies?.some(blocked))throw Error('落地节点已被指定为前置，请先修改前置选择。');
      if(group.proxies)group.proxies=group.proxies.filter(n=>!blocked(n));
      if(excludedProviders.size&&group.use?.length){
        const escape=n=>n.replace(/[.*+?^$()|[\]{}\\]/g,'\\$&');
        const omit='^(?:'+[...excludedProviders].map(escape).join('|')+')$';
        group['exclude-filter']=group['exclude-filter']?'(?:'+group['exclude-filter']+')|'+omit:omit;
        group['empty-fallback']='REJECT';
      }
      if(!group.proxies?.length&&!group.use?.length)throw Error('该策略没有其他前置节点，请选择不同的前置。');
      group.proxies?.forEach(prune);
    };
    prune(chain.upstream);
  }
}
