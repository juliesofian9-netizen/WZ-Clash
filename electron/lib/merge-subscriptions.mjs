import {defaultProxyGroup} from './config.mjs';
import {profilePrefix} from './route-options.mjs';

export function mergeSubscriptions(base,extras){
  const output=structuredClone(base),extraTargets=[];
  const main=output['proxy-groups']?.find(group=>group.type==='select');
  for(const {profile,config}of extras){
    const prefix=profilePrefix(profile);
    const names=new Map([...(config.proxies??[]),...(config['proxy-groups']??[])].map(p=>[p.name,prefix+p.name]));
    const providers=new Map(Object.keys(config['proxy-providers']??{}).map(name=>[name,prefix+name]));
    for(const proxy of config.proxies??[]){const p=structuredClone(proxy);p.name=names.get(p.name);if(names.has(p['dialer-proxy']))p['dialer-proxy']=names.get(p['dialer-proxy']);(output.proxies??=[]).push(p);}
    for(const group of config['proxy-groups']??[]){const g=structuredClone(group);g.name=names.get(g.name);if(names.has(g['default-selected']))g['default-selected']=names.get(g['default-selected']);if(g.proxies)g.proxies=g.proxies.map(n=>names.get(n)??n);if(g.use)g.use=g.use.map(n=>providers.get(n)??n);(output['proxy-groups']??=[]).push(g);}
    for(const [name,provider]of Object.entries(config['proxy-providers']??{})){const p=structuredClone(provider);if(names.has(p['dialer-proxy']))p['dialer-proxy']=names.get(p['dialer-proxy']);(output['proxy-providers']??={})[providers.get(name)]=p;}
    if(config['proxy-groups']?.length)extraTargets.push(names.get(config['proxy-groups'][0].name));
    else extraTargets.push(...(config.proxies??[]).map(p=>names.get(p.name)));
    if(!config['proxy-groups']?.length&&providers.size){(output['proxy-groups']??=[]).push({name:prefix+'订阅节点',type:'select',use:[...providers.values()]});extraTargets.push(prefix+'订阅节点');}
  }
  if(extraTargets.length) {
    const receiver=main??defaultProxyGroup(base);
    if(!main){
      if(base['proxy-groups']?.length){
        receiver.name='WZ 合并选择';
        receiver.proxies.unshift(base['proxy-groups'][0].name);
      }
      output['proxy-groups']=[receiver,...(output['proxy-groups']??[])];
    }
    receiver.proxies=[...new Set([...(receiver.proxies??[]),...extraTargets])];
  }
  return output;
}
