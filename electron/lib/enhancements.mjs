import YAML from 'yaml';
import {getQuickJS} from 'quickjs-emscripten';
import {parseConfig,LIMIT,defaultProxyGroup,defaultRules} from './config.mjs';
import {applyFallbackRoutes} from './fallback-routes.mjs';
import {applyProductExits} from './proxy-products.mjs';
import {redact} from './storage.mjs';
import {applyFrontChoice,applyResolver,profilePrefix} from './route-options.mjs';
import {bindSubscriptionExits} from './subscription-exits.mjs';

export function validatePlain(value,depth=0){
  if(depth>60)throw new Error('配置层级过深');
  if(!value||typeof value!=='object')return;
  for(const [key,item]of Object.entries(value)){
    if(['__proto__','prototype','constructor'].includes(key))throw new Error('配置含有不支持的对象键');
    validatePlain(item,depth+1);
  }
}
export function parseMapping(text,label='扩展配置'){
  if(!text?.trim())return {};
  if(Buffer.byteLength(text)>LIMIT)throw new Error(`${label}超过大小限制`);
  const doc=YAML.parseDocument(text,{uniqueKeys:true,maxAliasCount:50});
  if(doc.errors.length)throw new Error(`${label} YAML 格式无效`);
  if(doc.contents===null)return {};
  const value=doc.toJS({maxAliasCount:50});
  if(!value||Array.isArray(value)||typeof value!=='object')throw new Error(`${label}必须是对象`);
  validatePlain(value);return value;
}
function deepMerge(base,patch){
  const out=structuredClone(base);
  for(const [key,value]of Object.entries(patch)){
    if(value&&typeof value==='object'&&!Array.isArray(value)&&out[key]&&typeof out[key]==='object'&&!Array.isArray(out[key]))out[key]=deepMerge(out[key],value);
    else out[key]=structuredClone(value);
  }
  return out;
}
export function applyMerge(base,text){
  const patch=parseMapping(text),ordinary={},special=[];
  for(const [key,value]of Object.entries(patch)){
    const match=key.match(/^(prepend|append|delete)-(.+)$/);
    if(match){if(!Array.isArray(value))throw new Error(`${key} 必须是列表`);special.push([match[1],match[2],value]);}
    else ordinary[key]=value;
  }
  const out=deepMerge(base,ordinary);
  for(const [placement,key,value]of special){if(out[key]!==undefined&&!Array.isArray(out[key]))throw new Error(`${key} 不能使用列表增强`);out[key]=placement==='delete'?(out[key]??[]).filter(item=>!value.some(v=>JSON.stringify(v)===JSON.stringify(item)||(typeof v==='string'&&item?.name===v))):placement==='prepend'?[...value,...(out[key]??[])]:[...(out[key]??[]),...value];}
  return out;
}
export async function applyScript(config,code,profileName,{timeout=1000,onLog}={}){
  if(!code?.trim())return config;
  if(Buffer.byteLength(code)>256*1024)throw new Error('脚本超过 256 KB 限制');
  const engine=await getQuickJS(),runtime=engine.newRuntime();
  runtime.setMemoryLimit(64*1024*1024);runtime.setMaxStackSize(1024*1024);
  const deadline=Date.now()+timeout;runtime.setInterruptHandler(()=>Date.now()>deadline);
  const context=runtime.newContext();
  try{
    const input=context.newString(JSON.stringify(config)),name=context.newString(profileName);
    context.setProp(context.global,'__wzInput',input);context.setProp(context.global,'__wzProfileName',name);input.dispose();name.dispose();
    const result=context.evalCode(`var __wzMessages=[];globalThis.console={};for(var __wzLevel of ['log','info','warn','error','debug']){console[__wzLevel]=function(...args){if(__wzMessages.length<30)__wzMessages.push(args.map(v=>{try{return typeof v==='string'?v:JSON.stringify(v)}catch{return '[对象]'}}).join(' ').slice(0,2048));};}\n${code}\n;if(typeof main!=='function')throw new Error('脚本需要 main(config, profileName) 函数');JSON.stringify({config:main(JSON.parse(__wzInput),__wzProfileName),logs:__wzMessages});`);
    if(result.error){const problem=context.dump(result.error);result.error.dispose();throw new Error(Date.now()>deadline?'脚本运行超时，原配置已保留':`脚本执行失败：${String(problem?.message??problem).slice(0,200)}`);}
    const text=context.getString(result.value);result.value.dispose();
    if(!text||Buffer.byteLength(text)>LIMIT)throw new Error('脚本必须返回有效配置对象，且大小不超过 12 MB');
    const packet=JSON.parse(text),value=packet.config;if(!value||Array.isArray(value)||typeof value!=='object')throw new Error('脚本必须返回配置对象');
    const secrets=new Set(),seen=new WeakSet();
    const find=(obj)=>{if(!obj||typeof obj!=='object'||seen.has(obj))return;seen.add(obj);for(const [key,v]of Object.entries(obj)){if(/password|passwd|uuid|token|secret|private.?key|authorization|username/i.test(key)&&typeof v==='string'&&v.length>=4)secrets.add(v);else if(v&&typeof v==='object')find(v);}};find(config);
    for(const message of packet.logs??[]){let safe=redact(message);for(const secret of secrets)safe=safe.replaceAll(secret,'[已隐藏]');onLog?.(safe);}
    validatePlain(value);return value;
  }finally{context.dispose();runtime.dispose();}
}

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

export const ruleTypes=['DOMAIN','DOMAIN-SUFFIX','DOMAIN-KEYWORD','DOMAIN-REGEX','GEOSITE','GEOIP','IP-CIDR','IP-CIDR6','SRC-IP-CIDR','DST-PORT','SRC-PORT','PROCESS-NAME','PROCESS-PATH','NETWORK','RULE-SET','MATCH'];
export function ruleLine(rule){
  if(!ruleTypes.includes(rule.type))throw new Error('规则类型无效');
  if(typeof rule.target!=='string'||!rule.target.trim()||/[\r\n,]/.test(rule.target))throw new Error('请选择有效的规则目标');
  if(rule.type==='MATCH')return `MATCH,${rule.target}`;
  if(typeof rule.value!=='string'||!rule.value.trim()||/[\r\n,]/.test(rule.value)||rule.value.length>1024)throw new Error('规则内容无效');
  return `${rule.type},${rule.value.trim()},${rule.target}${rule.noResolve&&['GEOIP','IP-CIDR','IP-CIDR6','SRC-IP-CIDR'].includes(rule.type)?',no-resolve':''}`;
}
export async function effectiveConfig(data,{onLog}={}){
  const profile=data.profiles.find(p=>p.id===data.activeId);if(!profile)return null;
  let config=parseConfig(profile.raw);
  const selected=(data.enhancements?.mergedProfileIds??[]).filter(id=>id!==profile.id);
  const extras=selected.map(id=>data.profiles.find(p=>p.id===id)).filter(Boolean).map(profile=>({profile,config:parseConfig(profile.raw)}));
  if(extras.length)config=mergeSubscriptions(config,extras);
  const global=data.enhancements??{},local=profile.enhancements??{};
  for(const enhancement of [global,local]){
    for(const stage of enhancement.stages??[]){if(stage.enabled===false)continue;if(stage.type==='merge')config=applyMerge(config,stage.code);else if(stage.type==='script')config=await applyScript(config,stage.code,profile.name,{onLog});}
    if(enhancement.merge?.enabled)config=applyMerge(config,enhancement.merge.yaml);
    if(enhancement.script?.enabled)config=await applyScript(config,enhancement.script.code,profile.name,{onLog});
  }
  applyFallbackRoutes(config,profile.fallbackRoutes,data.settings);
  applyProductExits(config,data.profiles);
  applyFrontChoice(config,data.frontChoice,data.settings);
  bindSubscriptionExits(config,data);
  const rules=(data.customRules??[]).filter(r=>r.enabled!==false).map(ruleLine);
  delete config['wz-custom-rules'];
  if(rules.length){config.rules=[...rules,...(config.rules?.length?config.rules:defaultRules(config))];config['wz-custom-rules']=rules;}
  if(data.dnsOverride?.enabled)config.dns=parseMapping(data.dnsOverride.yaml,'DNS 配置');
  applyResolver(config,data.resolverChoice);
  const text=YAML.stringify(config,{lineWidth:0});parseConfig(text);return text;
}
