import {randomUUID} from 'node:crypto';

export const defaultSelector = 'WZ 节点选择';
export const defaultPolicy = '@match';
export const privateRules=['IP-CIDR,127.0.0.0/8,DIRECT,no-resolve','IP-CIDR,10.0.0.0/8,DIRECT,no-resolve','IP-CIDR,172.16.0.0/12,DIRECT,no-resolve','IP-CIDR,192.168.0.0/16,DIRECT,no-resolve'];
const nonNetwork = new Set(['direct','reject','reject-drop','pass','dns','compatible','rematch']);
const catalogKey = ({name,provider}) => JSON.stringify([provider??'',name]);
const isNetwork = ({type}) => !nonNetwork.has(String(type).toLowerCase());
export const fallbackName = route => `WZ 备用 · ${route.name}`;
export const candidateName = (route,node,index) => node.provider ? `WZ-${route.id}-${index+1}` : node.name;

export function providerNodeGroup(name, node, provider) {
  const filter=`^${node.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}$`;
  return {name,type:'select',use:[provider],filter,'empty-fallback':'REJECT',hidden:true};
}

export function fallbackCatalog(config, loadedProviders={}) {
  const providers=config['proxy-providers']??{};
  const groups=config['proxy-groups']??[];
  const selectors=groups.length
    ? groups.filter(group=>['select','selector'].includes(group.type.toLowerCase())&&!group.hidden).map(group=>group.name)
    : [defaultSelector];
  const nodes=(config.proxies??[]).filter(node=>isNetwork(node)&&!/^WZ-ISP-[a-f0-9]{12}$/.test(node.name)).map(({name,type})=>({name,type}));
  const pendingProviders=[];
  for(const [provider,spec] of Object.entries(providers)) {
    if(/^WZ 落地源 [0-9a-f]{16}$/.test(provider))continue;
    if(spec.type!=='inline'&&!Array.isArray(loadedProviders[provider]?.proxies))pendingProviders.push(provider);
    const entries=loadedProviders[provider]?.proxies??spec.payload??[];
    const {['additional-prefix']:prefix='', ['additional-suffix']:suffix=''}=spec.override??{};
    for(const entry of entries) {
      if(typeof entry?.name!=='string'||!isNetwork(entry))continue;
      nodes.push({name:loadedProviders[provider]?entry.name:`${prefix}${entry.name}${suffix}`,type:entry.type,provider});
    }
  }
  return {targets:[defaultPolicy,...selectors],nodes:[...new Map(nodes.map(node=>[catalogKey(node),node])).values()],providerCount:Object.keys(providers).length,pendingProviders};
}

export function checkedFallback(payload,catalog,existing) {
  const name=typeof payload.name==='string'?payload.name.trim():'';
  const target=typeof payload.target==='string'?payload.target:'';
  if(!name||name.length>72||/[,\r\n]/.test(name))throw new Error('请输入 1–72 个字符的备用路由名称，名称中不能有逗号');
  if(!catalog.targets.includes(target)&&target!==existing?.target)throw new Error('请选择接收此备用路由的手动策略组');
  if(!Array.isArray(payload.nodes)||payload.nodes.length<2||payload.nodes.length>20)throw new Error('请按顺序选择 2–20 个订阅节点');
  const known=new Set([...catalog.nodes,...(existing?.nodes??[])].map(catalogKey));
  const selected=new Set();
  const nodes=payload.nodes.map(node=>{
    if(!node||typeof node.name!=='string'||(node.provider!==undefined&&typeof node.provider!=='string'))throw new Error('备用节点格式无效');
    const key=catalogKey(node);
    if(!known.has(key)||selected.has(key))throw new Error('备用节点必须来自当前订阅，且每个节点只能添加一次');
    selected.add(key);
    return {name:node.name,...(node.provider?{provider:node.provider}:{})};
  });
  return {id:existing?.id??randomUUID(),name,target,nodes,enabled:payload.enabled!==false};
}

export function applyFallbackRoutes(config,routes,settings) {
  delete config['wz-global-route'];
  const enabled=(routes??[]).filter(route=>route.enabled);
  if(!enabled.length)return;
  const catalog=fallbackCatalog(config);
  if(!config['proxy-groups']?.length) {
    config['proxy-groups']=[{name:defaultSelector,type:'select',proxies:(config.proxies??[]).map(node=>node.name),use:Object.keys(config['proxy-providers']??{})}];
  }
  const groups=config['proxy-groups'];
  const available=new Set(catalog.nodes.filter(node=>!node.provider).map(node=>node.name));
  const knownProviderNodes=new Set(catalog.nodes.filter(node=>node.provider).map(catalogKey));
  const occupied=new Set([...(config.proxies??[]),...groups].map(node=>node.name));
  const add=group=>{
    if(occupied.has(group.name))throw new Error('订阅包含同名策略，请更换备用路由名称');
    occupied.add(group.name);
    groups.push(group);
  };
  for(const route of enabled) {
    if(!catalog.targets.includes(route.target))continue;
    const name=fallbackName(route),members=[];
    for(const [index,node] of route.nodes.entries()) {
      if(node.provider) {
        if(!Object.hasOwn(config['proxy-providers']??{},node.provider))continue;
        if(!catalog.pendingProviders.includes(node.provider)&&!knownProviderNodes.has(catalogKey(node)))continue;
        const wrapper=candidateName(route,node,index);
        add(providerNodeGroup(wrapper,node.name,node.provider));
        members.push(wrapper);
      } else if(available.has(node.name))members.push(node.name);
    }
    add({name,type:'fallback',proxies:members.length?members:['REJECT'],url:settings.testUrl??'https://www.gstatic.com/generate_204',interval:15,timeout:Math.min(settings.testTimeout??5000,5000),lazy:false,'max-failed-times':2,'expected-status':'200-299'});
    if(route.target===defaultPolicy) {
      if(!config.rules?.length)config.rules=[...privateRules];
      const index=config.rules.findIndex(rule=>/^MATCH\s*,/i.test(rule.trim()));
      if(index>=0)config.rules[index]=`MATCH,${name}`;
      else config.rules.push(`MATCH,${name}`);
      config['wz-global-route']=name;
      continue;
    }
    const target=groups.find(group=>group.name===route.target);
    target.proxies=[name,...(target.proxies??[])];
    target['default-selected']=name;
  }
}
