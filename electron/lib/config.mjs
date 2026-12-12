import YAML from 'yaml';
import { createHash } from 'node:crypto';
import {defaultSelector,privateRules,providerNodeGroup} from './fallback-routes.mjs';
import {addExitPool,poolMode} from './route-options.mjs';

const builtins = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE', 'GLOBAL']);
export const LIMIT = 12 * 1024 * 1024;
export const managedListeners='wz-managed-listeners';
const landingDialerGroup='WZ 落地前置';
export const landingDialer=chain=>chain.upstreamProvider?landingDialerGroup:chain.upstream;
export const defaultProxyGroup=config=>({name:defaultSelector,type:'select',proxies:(config.proxies??[]).map(node=>node.name),use:Object.keys(config['proxy-providers']??{})});
export const defaultRules = config => [...privateRules, `MATCH,${config['proxy-groups']?.[0]?.name ?? defaultSelector}`];
export function parseConfig(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > LIMIT) throw new Error('配置文件超过 12 MB 限制');
  if (!text.trim() || /^\s*</.test(text)) throw new Error('订阅返回空内容或网页，请使用 Clash / Mihomo 订阅地址');
  const doc = YAML.parseDocument(text, { uniqueKeys: true, maxAliasCount: 50 });
  if (doc.errors.length) throw new Error('YAML 格式错误，请检查订阅或配置文件');
  const config = doc.toJS({ maxAliasCount: 50 });
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('需要有效的 YAML 配置或可识别的节点链接');
  if (config.proxies !== undefined && !Array.isArray(config.proxies)) throw new Error('proxies 必须是节点列表');
  const proxies = config.proxies ?? [];
  const providers = config['proxy-providers'] ?? {};
  const groups = config['proxy-groups'] ?? [];
  if (!Array.isArray(groups) || !providers || typeof providers !== 'object' || Array.isArray(providers)) throw new Error('策略组或订阅提供者格式错误');
  if (!proxies.length && !Object.keys(providers).length) throw new Error('配置中没有代理节点或 proxy-providers');
  const placeholder = p => ['http','socks5'].includes(p?.type) && ['127.0.0.1','0.0.0.0','localhost','::1'].includes(p.server) && Number(p.port) <= 1;
  const loopbackNotice=proxies.every(p=>['http','socks5'].includes(p?.type)&&['127.0.0.1','0.0.0.0','localhost','::1'].includes(p.server)&&!p.username&&!p.password)&&proxies.some(p=>/流量.*(?:用尽|耗尽|不足)|(?:订阅|套餐).*(?:过期|到期)|请续费|expired|exhausted/i.test(p.name??''));
  if (!Object.keys(providers).length && proxies.length && (proxies.every(placeholder)||loopbackNotice)) {
    throw new Error('订阅只返回了流量用尽或到期提示，没有可连接节点。请检查套餐或更换订阅；原配置已保留');
  }
  const names = new Set(builtins);
  const register = node => {
    if (!node || typeof node.name !== 'string' || !node.name.trim() || typeof node.type !== 'string') throw new Error('节点和策略组必须包含名称及类型');
    if (names.has(node.name)) throw new Error('配置存在重复或保留的节点名称');
    names.add(node.name);
  };
  proxies.forEach(register);
  // Mihomo allows the built-in GLOBAL policy to be defined as a group.
  names.delete('GLOBAL');
  groups.forEach(register);
  if (config.rules !== undefined && (!Array.isArray(config.rules) || config.rules.some(x => typeof x !== 'string'))) throw new Error('规则必须是字符串列表');
  return config;
}

export function summarize(config) {
  return { nodes: config.proxies?.length ?? 0, groups: config['proxy-groups']?.length ?? 0, providers: Object.keys(config['proxy-providers'] ?? {}).length, rules: config.rules?.length ?? 0 };
}

function safeProviders(input, kind) {
  if (input === undefined) return undefined;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('provider 配置格式错误');
  return Object.fromEntries(Object.entries(input).map(([name, raw]) => {
    const p = structuredClone(raw);
    if (!p || typeof p !== 'object') throw new Error('provider 内容无效');
    if(p.type==='file'){
      if(!/^\.\/providers\/local-[a-f0-9]{64}\.(yaml|txt|mrs)$/.test(p.path??''))throw new Error('本地提供者需要随配置文件导入为托管附件');
      return [name,p];
    }
    if (p.type === 'http') {
      const url = new URL(p.url);
      if (!['https:', 'http:'].includes(url.protocol)) throw new Error('provider 仅支持 HTTP / HTTPS');
      const headers = Object.entries(p.header ?? {}).map(([key,value]) => [key.toLowerCase(), value]);
      headers.sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
      const identity = JSON.stringify([name, url.href, headers, p.format ?? 'yaml', p.behavior ?? '']);
      const digest = createHash('sha256').update(identity).digest('hex').slice(0, 24);
      p.path = `./providers/${kind}-${digest}.${p.format === 'mrs' ? 'mrs' : 'yaml'}`;
    } else if (p.type !== 'inline') throw new Error('provider 类型仅支持 http / inline');
    return [name, p];
  }));
}

export function providerAssets(raw){
  const source=typeof raw==='string'?parseConfig(raw):raw;
  return ['proxy','rule'].flatMap(kind=>{
    const key=`${kind}-providers`,providers=safeProviders(source[key],kind)??{};
    return Object.entries(providers).filter(([,p])=>p.type==='http').map(([name,p])=>({name,kind,url:p.url,format:p.format??'yaml',relativePath:p.path,sourcePath:source[key][name].path,...(p.header?{headers:p.header}:{})}));
  });
}

export function compileConfig(raw, settings, chain, runtime) {
  const source = typeof raw === 'string' ? parseConfig(raw) : structuredClone(raw);
  const config = {};
  for (const key of ['proxies', 'proxy-groups', 'rules', 'sub-rules', 'hosts', 'sniffer', 'ipv6', 'tcp-concurrent', 'unified-delay', 'find-process-mode', 'global-client-fingerprint', 'global-ua','keep-alive-interval','keep-alive-idle','disable-keep-alive','interface-name','routing-mark','geodata-loader','geosite-matcher','etag-support','global-padding','url-rewrite']) {
    if (source[key] !== undefined) config[key] = structuredClone(source[key]);
  }
  config['proxy-providers'] = safeProviders(source['proxy-providers'], 'proxy');
  config['rule-providers'] = safeProviders(source['rule-providers'], 'rule');
  if (!config['proxy-groups']?.length) {
    config['proxy-groups'] = [defaultProxyGroup(config)];
  }
  if (!config.rules?.length) {
    config.rules = defaultRules(config);
  }
  const useLanding=chain?.enabled&&settings.mode!=='direct';
  if (useLanding) {
    const landing = chain.landing;
    if (!poolMode(chain)&&(!landing || !['socks5', 'http'].includes(landing.type) || !landing.server?.trim() || !Number.isInteger(Number(landing.port)) || +landing.port < 1 || +landing.port > 65535)) throw new Error('请填写有效的落地代理类型、地址和端口');
    const names=new Set([...(config.proxies??[]),...config['proxy-groups']].map(p=>p.name));
    const reserved=chain.upstreamProvider?['WZ 落地','WZ 落地出口',landingDialerGroup]:['WZ 落地','WZ 落地出口'];
    if(reserved.some(name=>names.has(name)))throw new Error('订阅名称与 WZ 落地保留名称冲突');
    if(!chain.upstream||(!chain.upstreamProvider&&chain.upstream==='GLOBAL')||!(chain.upstreamProvider?Object.hasOwn(config['proxy-providers'],chain.upstreamProvider):names.has(chain.upstream)))throw new Error('前置节点已不存在或不能用作前置，请重新选择落地链路的前置节点');
    if(chain.upstreamProvider)config['proxy-groups'].push(providerNodeGroup(landingDialerGroup,chain.upstream,chain.upstreamProvider));
    config.proxies ??= [];
    if(poolMode(chain)){
      addExitPool(config,chain,settings,landingDialer(chain),source['wz-exit-bindings']);
    }else{
      const hops=chain.hops?.length?chain.hops:[landing];
      if(hops.length>8)throw new Error('落地链路最多 8 跳');
      let previous=landingDialer(chain);
      for(let i=0;i<hops.length;i++){
        const hop=hops[i],name=hops.length===1?'WZ 落地':`WZ 落地 ${i+1}`;
        if(!['socks5','http'].includes(hop.type)||!hop.server?.trim()||!Number.isInteger(+hop.port)||+hop.port<1||+hop.port>65535)throw new Error('链路中的落地地址或端口无效');
        if(config.proxies.some(p=>p.name===name)||config['proxy-groups'].some(p=>p.name===name))throw new Error('订阅节点名称与落地保留名称冲突');
        const proxy={name,type:hop.type,server:hop.server.trim(),port:+hop.port,udp:hop.type==='socks5','dialer-proxy':previous};
        for(const key of ['username','password'])if(hop[key])proxy[key]=hop[key];
        if(hop.type==='http'&&hop.tls)proxy.tls=true;
        config.proxies.push(proxy);previous=name;
      }
      config['proxy-groups'].unshift({ name: 'WZ 落地出口', type: 'select', proxies: [previous] });
    }
    if(chain.routeAll!==false)config.rules=[...(Array.isArray(source['wz-custom-rules'])?source['wz-custom-rules']:[]),'IP-CIDR,127.0.0.0/8,DIRECT,no-resolve','IP-CIDR,10.0.0.0/8,DIRECT,no-resolve','IP-CIDR,172.16.0.0/12,DIRECT,no-resolve','IP-CIDR,192.168.0.0/16,DIRECT,no-resolve','IP-CIDR6,::1/128,DIRECT,no-resolve','IP-CIDR6,fc00::/7,DIRECT,no-resolve','IP-CIDR6,fe80::/10,DIRECT,no-resolve','MATCH,WZ 落地出口'];
    else if(chain.routeGroup){
      const group=config['proxy-groups'].find(g=>g.name===chain.routeGroup);
      if(!group||group.type!=='select')throw new Error('请选择一个手动策略组作为落地使用范围');
      const visited=new Set();const reaches=name=>{if(name===chain.routeGroup)return true;if(visited.has(name))return false;visited.add(name);const g=config['proxy-groups'].find(g=>g.name===name),p=config.proxies.find(p=>p.name===name);return (g?.proxies??[]).some(reaches)||(p?.['dialer-proxy']?reaches(p['dialer-proxy']):false);};
      if(reaches(landingDialer(chain)))throw new Error('前置不能依赖同一个落地目标组，否则会形成循环');
      group.proxies=[...new Set([...(group.proxies??[]),'WZ 落地出口'])];
    }
  }
  const globalTarget=settings.mode==='global'&&(useLanding?'WZ 落地出口':source['wz-global-route']);
  const globalIndex=config['proxy-groups'].findIndex(group=>group.name==='GLOBAL');
  if(globalTarget&&globalIndex>=0){
    const group=config['proxy-groups'][globalIndex];
    if(group.type==='select'){
      group.proxies=[...new Set([...(group.proxies??[]),globalTarget])];
    }else{
      // An automatic group cannot be pinned to WZ's requested global exit.
      config['proxy-groups'][globalIndex]={name:'GLOBAL',type:'select',proxies:[globalTarget]};
    }
  }
  Object.assign(config, {
    'mixed-port': runtime.port, 'allow-lan': false, 'bind-address': '127.0.0.1',
    'external-controller': runtime.serviceMode===true?'':`127.0.0.1:${runtime.controllerPort}`, secret: runtime.secret,
    mode: settings.mode, 'log-level': 'info', 'geodata-mode': true, 'geo-auto-update': false,
    profile: { 'store-selected': false, 'store-fake-ip': false },
    tun: { enable: !!settings.tun, device: 'WZClash', stack: 'mixed', 'auto-route': true, 'auto-detect-interface': true, 'dns-hijack': ['any:53'], 'strict-route': true },
    dns: { 'enhanced-mode':'fake-ip','fake-ip-range':'198.18.0.1/16','default-nameserver':['223.5.5.5','119.29.29.29'],nameserver:['https://dns.alidns.com/dns-query','https://cloudflare-dns.com/dns-query'],...(source.dns??{}),enable:true,listen:'127.0.0.1:0' }
  });
  if(runtime.bindManaged&&!runtime.bootstrap) {
    const used=new Set([runtime.port,runtime.controllerPort]);
    for(const {name,port} of source[managedListeners]??[]) {
      if(!/^WZ-ISP-[a-f0-9]{12}$/.test(name)||!Number.isInteger(port)||port<1024||port>65535||used.has(port)||!config.proxies?.some(node=>node.name===name))throw new Error('住宅代理专用端口无效或冲突');
      (config.listeners??=[]).push({name,type:'mixed',listen:'127.0.0.1',port,proxy:name,users:[]});
      used.add(port);
    }
  }
  if(settings.ipv6!==null&&settings.ipv6!==undefined)config.ipv6=!!settings.ipv6;
  if(settings.sniffer!==null&&settings.sniffer!==undefined)config.sniffer={...(config.sniffer??{}),enable:!!settings.sniffer};
  if(settings.tcpConcurrent!==undefined)config['tcp-concurrent']=!!settings.tcpConcurrent;
  if(settings.unifiedDelay!==undefined)config['unified-delay']=!!settings.unifiedDelay;
  config['log-level']=settings.logLevel??'info';
  Object.assign(config.tun,{stack:settings.tunStack??'mixed',mtu:settings.tunMtu??1500,'strict-route':settings.tunStrictRoute!==false});
  if(runtime.bootstrap){
    delete config['rule-providers'];delete config['sub-rules'];
    config.rules=[`MATCH,${useLanding?'WZ 落地出口':source['wz-global-route']??config['proxy-groups'][0].name}`];
    config.dns={'enable':true,'listen':'127.0.0.1:0','enhanced-mode':'fake-ip','default-nameserver':['223.5.5.5','119.29.29.29'],'nameserver':['https://dns.alidns.com/dns-query'],'proxy-server-nameserver':source.dns?.['proxy-server-nameserver']??['223.5.5.5']};
  }
  return YAML.stringify(config, { lineWidth: 0 });
}

export function subscriptionInfo(headers) {
  const usage = {};
  for (const pair of (headers.get('subscription-userinfo') ?? '').split(';')) {
    const [key, raw] = pair.trim().split('=');
    const num = Number(raw);
    if (['upload', 'download', 'total', 'expire'].includes(key) && Number.isFinite(num) && num >= 0) usage[key] = num;
  }
  let name;
  const cd = headers.get('content-disposition') ?? '';
  try { name = cd.match(/filename\*=UTF-8''([^;]+)/i)?.[1]; if (name) name = decodeURIComponent(name); } catch { name = undefined; }
  name ??= cd.match(/filename="?([^";]+)"?/i)?.[1];
  const hours = Number(headers.get('profile-update-interval'));
  let website;try{const url=new URL(headers.get('profile-web-page-url'));if(['https:','http:'].includes(url.protocol)&&!url.username&&!url.password)website=url.href;}catch{}
  return { usage,...(website?{website}:{}), name: name?.replace(/\.(yaml|yml)$/i, '').slice(0, 80), intervalHours: hours > 0 ? Math.min(168, Math.max(1, hours)) : 24 };
}

export function subscriptionURL(value) {
  let url = new URL(value.trim());
  if (['clash:', 'clash-verge:', 'wzclash:'].includes(url.protocol)) {
    const target = url.searchParams.get('url');
    if (!target) throw new Error('导入链接缺少 url 参数');
    url = new URL(target);
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('请输入有效的 HTTP / HTTPS 订阅链接');
  return url.href;
}
