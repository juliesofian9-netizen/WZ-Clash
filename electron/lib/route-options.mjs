import {createHash} from 'node:crypto';
import {isIP} from 'node:net';
import {providerNodeGroup} from './fallback-routes.mjs';

export const autoFront='WZ 订阅自动选择';
export const priorityFront='WZ 订阅优先顺序';
export const providerFront='WZ 订阅指定节点';
export const exitGroup='WZ 落地出口';
export const poolMode=chain=>['priority','auto'].includes(chain?.strategy);
export const profilePrefix=p=>p.name+' · '+p.id.slice(0,6)+' · ';
export function chosenProfiles(data){
  const known=new Set(data.profiles.map(p=>p.id));
  if(!known.has(data.activeId))return [];
  return [...new Set([data.activeId,...(data.enhancements?.mergedProfileIds??[])])].filter(id=>known.has(id));
}
export function automaticGroup(name,type,settings,proxies=[],use=[]){
  return {name,type,...(proxies.length?{proxies}:{}),...(use.length?{use}:{}),
    url:settings.testUrl||'https://www.gstatic.com/generate_204',interval:15,timeout:Math.min(settings.testTimeout||5000,5000),
    lazy:false,'max-failed-times':1,'expected-status':'200-299',...(type==='url-test'?{tolerance:60}:{})};
}
function addGroup(config,g){
  if([...(config.proxies??[]),...(config['proxy-groups']??[])].some(x=>x.name===g.name))throw new Error('订阅中已有同名策略：'+g.name);
  (config['proxy-groups']??=[]).push(g);
}
export function applyFrontChoice(config,choice,settings){
  if(!choice)return;
  const nodes=config.proxies??[],groups=config['proxy-groups']??[],providers=config['proxy-providers']??{};
  const replaceable=new Set([...nodes,...groups].map(x=>x.name));replaceable.add('GLOBAL');
  let target=choice.name;
  if(choice.mode==='auto'){
    target=autoFront;
    let names=nodes.filter(n=>!n.name.startsWith('WZ-ISP-')&&!/^(剩余流量|套餐到期|距离下次重置)/.test(n.name)).map(n=>n.name);
    if(!names.length&&!Object.keys(providers).length)names=nodes.map(n=>n.name);
    addGroup(config,automaticGroup(target,'url-test',settings,names,Object.keys(providers)));
  }else if(choice.mode==='priority'){
    target=priorityFront;
    const members=[];
    for(const item of choice.members){
      if(item.provider){
        if(!Object.hasOwn(providers,item.provider))continue;
        const tag='WZ 优先节点 '+createHash('sha256').update(JSON.stringify([item.provider,item.name])).digest('hex').slice(0,16);
        addGroup(config,providerNodeGroup(tag,item.name,item.provider));members.push(tag);
      }else if(nodes.some(n=>n.name===item.name))members.push(item.name);
    }
    addGroup(config,automaticGroup(target,'fallback',settings,members.length?members:['REJECT']));
  }else if(choice.provider){
    if(!Object.hasOwn(providers,choice.provider))throw new Error('所选节点的提供者已移除，请重新选择');
    target=providerFront;addGroup(config,providerNodeGroup(target,choice.name,choice.provider));
  }else if(!replaceable.has(target)||target==='GLOBAL'){throw new Error('所选前置已不在订阅中');}
  const rewrite=rule=>{
    if(/^SUB-RULE,/i.test(rule))return rule;
    const parts=rule.split(','),i=parts.length-(parts.at(-1)?.trim().toLowerCase()==='no-resolve'?2:1);
    if(i>0&&replaceable.has(parts[i].trim()))parts[i]=target;
    return parts.join(',');
  };
  config.rules=(config.rules?.length?config.rules:['MATCH,'+target]).map(rewrite);
  for(const [name,rules] of Object.entries(config['sub-rules']??{}))if(Array.isArray(rules))config['sub-rules'][name]=rules.map(rewrite);
  config['wz-global-route']=target;
  config['wz-front-selected']=true;
}

export const poolMember=(hop,index)=>hop.id?'WZ 出口 '+createHash('sha256').update(hop.id).digest('hex').slice(0,16):'WZ 出口 '+(index+1);
export function addExitPool(config,chain,settings,dialer,bindings={}){
  const hops=chain.hops?.length?chain.hops:[chain.landing],targets=[];
  const occupied=new Set([...(config.proxies??[]),...config['proxy-groups']].map(p=>p.name));
  const reserve=name=>{if(occupied.has(name))throw new Error('落地与订阅策略重名：'+name);occupied.add(name);};
  for(const [index,hop] of hops.entries()){
    const name=poolMember(hop,index),endpoints=hop.endpoints?.length?hop.endpoints:[hop];
    if(hop.subscription){
      reserve(name);
      const binding=bindings[name];
      if(binding?.node){
        config.proxies.push({...structuredClone(binding.node),name,'dialer-proxy':dialer});
      }else if(binding?.provider&&config['proxy-providers']?.[binding.provider]){
        const source=config['proxy-providers'][binding.provider];
        const prefix=name+' / ';
        source.override={...source.override,'dialer-proxy':dialer,'additional-prefix':prefix+(source.override?.['additional-prefix']??'')};
        source['health-check']={enable:false};
        config['proxy-groups'].push(providerNodeGroup(name,prefix+binding.name,binding.provider));
      }else throw Error('订阅落地未能解析，请重新选择节点。');
      targets.push(name);continue;
    }
    const members=[];for(const [j,ep] of endpoints.entries()){
      if(!['http','socks5'].includes(ep.type)||!ep.server?.trim()||!Number.isInteger(+ep.port)||+ep.port<1||+ep.port>65535)throw new Error('落地的地址、协议或端口无效');
      const member=endpoints.length===1?name:name+' / '+(j+1);reserve(member);
      const p={name:member,type:ep.type,server:ep.server.trim(),port:+ep.port,udp:ep.type==='socks5','dialer-proxy':dialer};
      if(ep.username)p.username=ep.username;if(ep.password)p.password=ep.password;if(ep.tls)p.tls=true;
      config.proxies.push(p);members.push(member);
    }
    if(members.length>1){reserve(name);config['proxy-groups'].push(automaticGroup(name,'fallback',settings,members));}
    targets.push(name);
  }
  reserve(exitGroup);
  config['proxy-groups'].unshift(targets.length===1?{name:exitGroup,type:'select',proxies:targets}:automaticGroup(exitGroup,chain.strategy==='priority'?'fallback':'url-test',settings,targets));
}

export function checkedResolver(mode,values){
  if(!['subscription','system','custom'].includes(mode))throw new Error('请选择 DNS 解析方式');
  if(mode!=='custom')return {mode,servers:[]};
  if(!Array.isArray(values)||!values.length||values.length>32)throw new Error('请填写 1–32 个 DNS 服务器');
  const servers=[...new Set(values.map(v=>String(v).trim()))];
  for(const s of servers){
    if(!s||s.length>2048||/\s/.test(s))throw new Error('请每行填写一个有效的 DNS 地址');
    if(isIP(s)||s==='system')continue;
    let u;try{u=new URL(s.includes('://')?s:'udp://'+s);}catch{throw new Error('DNS 地址格式无效');}
    if(!['udp:','tcp:','tls:','https:','quic:','h3:'].includes(u.protocol)||!u.hostname||u.username||u.password||(!s.includes('://')&&!isIP(u.hostname.replace(/^\[|\]$/g,''))))throw new Error('DNS 请使用 IP 地址或加密 DNS URL');
  }
  return {mode,servers};
}
export function applyResolver(config,choice){
  if(!choice||choice.mode==='subscription')return;
  const servers=choice.mode==='system'?['system']:choice.servers;
  const dns={...config.dns,nameserver:servers,'proxy-server-nameserver':servers,'direct-nameserver':servers};
  for(const k of ['nameserver-policy','proxy-server-nameserver-policy','fallback','fallback-filter'])delete dns[k];
  config.dns=dns;
}
