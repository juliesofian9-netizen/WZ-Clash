import {randomBytes,createHash} from 'node:crypto';
import {isIP} from 'node:net';
import YAML from 'yaml';
import {downloadText,cancelled} from './net.mjs';
import {managedListeners,defaultProxyGroup} from './config.mjs';

export const productSelector='住宅与 ISP 出口';
const endpointPattern=/^(\[[^\]]+\]|[^:\s]+):(\d{1,5})(?::([^:]*):(.*))?$/;
const schemes={http:['http',false],https:['http',true],socks5:['socks5',false],socks5h:['socks5',false]};

function protocol(value) {
  const result=schemes[String(value??'').replace(/:\/?\/?$/,'').toLowerCase()];
  if(!Array.isArray(result))throw new Error('代理协议须为 HTTP、HTTPS 或 SOCKS5');
  return result;
}

function endpoint({address,host,port,username='',password='',scheme}) {
  const [type,tls]=protocol(scheme);
  if(address!==undefined) {
    const match=String(address).trim().match(endpointPattern);
    if(!match)throw new Error('代理地址须为主机:端口，IPv6 地址请加方括号');
    [,host,port]=match;
    if(match[3]!==undefined){username=match[3];password=match[4];}
  }
  const server=String(host??'').trim().replace(/^\[([^\]]+)\]$/,'$1'),number=Number(port);
  const user=String(username??''),pass=String(password??'');
  if((!isIP(server)&&!(/^[a-z\d](?:[a-z\d.-]*[a-z\d.])?$/i.test(server)&&server.length<=253))||!/^\d{1,5}$/.test(String(port))||number<1||number>65535)throw new Error('代理主机或端口无效');
  if(!!user!==!!pass||/[\r\n\0]/.test(user+pass)||Buffer.byteLength(user)>255||Buffer.byteLength(pass)>255)throw new Error('账密模式需要完整的用户名和密码，白名单模式请将两项留空');
  return {type,server,port:number,...(tls?{tls:true}:{}),...(user?{username:user,password:pass}:{})};
}

function lineEndpoint(value,scheme) {
  if(value.includes('://')) {
    const match=value.match(/^([\w-]+):\/\/(.+)$/);
    if(!match)throw new Error('代理链接无效');
    const [,proto,rest]=match;
    if(endpointPattern.test(rest))return endpoint({address:rest,scheme:proto});
    const url=new URL(`${proto}://${rest}`);
    // URL.port omits an explicitly supplied default port for HTTP(S).
    const port=rest.split('@').at(-1).match(/:(\d{1,5})\/?$/)?.[1];
    if(!port||url.search||url.hash||(url.pathname&&url.pathname!=='/'))throw new Error('代理链接须包含主机和端口');
    return endpoint({host:url.hostname,port,username:decodeURIComponent(url.username),password:decodeURIComponent(url.password),scheme:proto});
  }
  const fields=value.split(/[\t,\s]+/);
  if(fields.length===3)return endpoint({address:fields[0],username:fields[1],password:fields[2],scheme});
  if(fields.length===4)return endpoint({host:fields[0],port:fields[1],username:fields[2],password:fields[3],scheme});
  if(value.includes('@')) {
    const two=value.split('@');
    if(two.length===2&&endpointPattern.test(two[0])) {
      const colon=two[1].indexOf(':');
      if(colon<1)throw new Error('代理账号格式无效');
      return endpoint({address:two[0],username:two[1].slice(0,colon),password:two[1].slice(colon+1),scheme});
    }
    return lineEndpoint(`${scheme}://${value}`,scheme);
  }
  return endpoint({address:value,scheme});
}

function* delimitedRows(text,separator){
  let row=[],field='',quoted=false;
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(quoted){
      if(ch!=='"'){field+=ch;continue;}
      if(text[i+1]==='"'){field+='"';i++;}else quoted=false;
    }else if(ch==='"'&&!field.trim()){quoted=true;field='';}
    else if(ch===separator){row.push(field.trim());field='';}
    else if(ch==='\n'||ch==='\r'){
      if(ch==='\r'&&text[i+1]==='\n')i++;
      row.push(field.trim());if(row.some(Boolean))yield row;
      row=[];field='';
    }else field+=ch;
  }
  if(quoted)throw new Error('CSV 清单的引号未闭合');
  row.push(field.trim());if(row.some(Boolean))yield row;
}
function csvRows(text,scheme) {
  const header=text.split(/\r?\n/).find(line=>line.trim())??'';
  const separator=header.includes('\t')?'\t':',';
  if(!header.includes(separator))return null;
  const rows=delimitedRows(text,separator);
  const names=(rows.next().value??[]).map(name=>name.toLowerCase().replace(/[\s_-]/g,''));
  const find=(...fields)=>names.findIndex(name=>fields.includes(name));
  const address=find('ip:端口','ip:port','ip：端口','地址:端口','proxy','address','代理地址');
  const host=find('ip','ip地址','host','主机','server','域名'),port=find('port','端口');
  if(address<0&&(host<0||port<0))return null;
  const user=find('username','user','用户名','账号','账户'),pass=find('password','pass','密码'),proto=find('protocol','协议','type');
  return Array.from(rows,(fields,index)=>{
    try{return endpoint({address:fields[address],host:fields[host],port:fields[port],username:fields[user],password:fields[pass],scheme:fields[proto]||scheme});}
    catch{throw new Error(`代理清单第 ${index+2} 行格式无效`);}
  });
}

function decodeRows(value,scheme,depth=0) {
  if(depth>5)throw new Error('代理响应结构过深');
  if(Array.isArray(value))return value.flatMap(item=>decodeRows(item,scheme,depth+1));
  if(typeof value==='string') {
    const text=value.trim().replace(/^\uFEFF/,'');
    if(!text)return [];
    if(/^[\[{]/.test(text)&&!/^\[[a-f\d:]+\]:\d/i.test(text))return decodeRows(JSON.parse(text),scheme,depth+1);
    return csvRows(value.replace(/^\uFEFF/,''),scheme)??text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean).map((line,index)=>{
      try{return lineEndpoint(line,scheme);}
      catch{throw new Error(`代理清单第 ${index+1} 行无效，可使用 host:port、SOCKS5 / HTTP 链接或账号密码格式`);}
    });
  }
  if(!value||typeof value!=='object'||value.success===false||value.error||value.errors?.length)throw new Error('API 未返回可用的代理清单');
  if(value.code!==undefined&&!['0','200','success','ok'].includes(String(value.code).toLowerCase()))throw new Error('代理 API 返回业务错误，请检查账号、白名单或套餐');
  const {ip,host,server,hostname,port,proxy,address,username,user,account,password,pass,pwd,protocol:proto,type,tls}=value;
  const hostValue=host??server??hostname??ip;
  const selectedScheme=type==='http'&&tls?'https':proto??type??scheme;
  if(hostValue&&port)return [endpoint({host:hostValue,port,username:username??user??account,password:password??pass??pwd,scheme:selectedScheme})];
  if(typeof (proxy??address??hostValue)==='string') {
    const addr=proxy??address??hostValue;
    return [addr.includes('://')?lineEndpoint(addr,selectedScheme):endpoint({address:addr,username:username??user??account,password:password??pass??pwd,scheme:selectedScheme})];
  }
  for(const key of ['data','list','proxies','ips','result','results','records','items','proxy_list','ip_list','ipList','proxyList']) {
    if(value[key]!==undefined)return decodeRows(value[key],scheme,depth+1);
  }
  throw new Error('API 返回内容没有可识别的代理字段');
}

export function proxyNodes(text,scheme) {
  protocol(scheme);
  if(typeof text!=='string'||Buffer.byteLength(text)>256*1024)throw new Error('代理清单须小于 256 KB');
  let nodes;
  try {nodes=decodeRows(text,scheme);}
  catch(error) {if(error instanceof SyntaxError)throw new Error('代理 API 返回的 JSON 无法解析');throw error;}
  const unique=[...new Map(nodes.map(node=>[JSON.stringify(node),node])).values()];
  if(!unique.length||unique.length>500)throw new Error('一次导入须包含 1–500 个有效代理端点');
  const seen=new Map();
  return unique.map(node=>{
    const address=`${isIP(node.server)===6?`[${node.server}]`:node.server}:${node.port}`;
    const ordinal=(seen.get(address)??0)+1;seen.set(address,ordinal);
    return {name:ordinal===1?address:`${address} (${ordinal})`,...node};
  });
}

// Display names are also Mihomo selector keys. Retain names assigned to surviving endpoints.
export function retainEndpointNames(nodes,previous){
  const account=node=>JSON.stringify([node.type,!!node.tls,node.server,node.port,node.username??'']);
  const pools=new Map();
  for(const node of previous){
    const key=account(node);
    if(!pools.has(key))pools.set(key,[]);
    pools.get(key).push(node);
  }
  const matched=new Map(),used=new Set();
  function claim(index,old){
    matched.set(index,old.name);used.add(old.name);
    const pool=pools.get(account(old));
    pool.splice(pool.indexOf(old),1);
  }
  nodes.forEach((node,i)=>{
    const old=pools.get(account(node))?.find(item=>item.password===node.password);
    if(old)claim(i,old);
  });
  // Only consider a password rotation if there is one old and one new candidate.
  const remaining=new Map();
  nodes.forEach((node,i)=>{if(!matched.has(i)){const key=account(node);remaining.set(key,(remaining.get(key)??0)+1);}});
  nodes.forEach((node,i)=>{
    const key=account(node),pool=pools.get(key);
    if(!matched.has(i)&&remaining.get(key)===1&&pool?.length===1)claim(i,pool[0]);
  });
  return nodes.map((node,i)=>{
    if(matched.has(i))return {...node,name:matched.get(i)};
    const base=node.name.replace(/ \(\d+\)$/,'');
    let name=node.name,ordinal=2;
    while(used.has(name))name=`${base} (${ordinal++})`;
    used.add(name);return {...node,name};
  });
}

export function residentialNode(payload) {
  const host=String(payload.host??''),port=String(payload.port??''),account=String(payload.account??''),password=String(payload.password??'');
  const region=String(payload.region??'').toUpperCase(),state=String(payload.state??'').trim(),mode=payload.mode;
  const duration=Number(payload.duration);
  if(!account||/[\s\0]|-region-/i.test(account)||!password||!/^[A-Z]{2}$/.test(region)||!/^[a-z\d. ]{0,64}$/i.test(state)||!['sticky','rotating'].includes(mode))throw new Error('请填写代理账号、密码、两位国家代码和会话方式');
  if(mode==='sticky'&&(!Number.isInteger(duration)||duration<1||duration>120))throw new Error('粘性会话须为 1–120 分钟');
  const session=mode==='sticky'?randomBytes(6).toString('hex'):'';
  const username=`${account}-region-${region}${state?`-st-${state}`:''}${session?`-sid-${session}-t-${duration}`:''}`;
  const node=endpoint({host,port,username,password,scheme:payload.scheme??'socks5'});
  return {nodes:[{name:`${region} · ${mode==='sticky'?'粘性会话':'轮换出口'}`,...node}],session:session?{host,port,account,password,region,state,mode,duration,scheme:payload.scheme??'socks5'}:undefined};
}

export function productConfig(nodes) {
  return YAML.stringify({proxies:nodes,'proxy-groups':[{name:productSelector,type:'select',proxies:nodes.map(node=>node.name)}],rules:[`MATCH,${productSelector}`]},{lineWidth:0});
}

export function productRequest(payload,{extract=false}={}) {
  let url;
  try {url=new URL(payload.url);}
  catch {throw new Error('请输入有效的 API 地址');}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.hash||url.href.length>8192)throw new Error('API 地址须使用 HTTP 或 HTTPS，认证信息可填在请求头');
  const method=payload.method??'GET',via=payload.via??'direct';
  if(extract)protocol(payload.scheme);
  const body=typeof payload.body==='string'?payload.body:'';
  if(!['GET','POST'].includes(method)||!['direct','wz'].includes(via)||Buffer.byteLength(body)>128*1024)throw new Error('请求方式或内容无效');
  const headers={Accept:extract?'application/json,text/plain,*/*':'*/*'};
  const headerName=String(payload.headerName??'').trim(),headerValue=String(payload.headerValue??'').trim();
  if(headerName||headerValue) {
    if(!/^[\w-]{1,64}$/.test(headerName)||!headerValue||/[^\x20-\x7e]/.test(headerValue)||headerValue.length>4096||/^(host|connection|proxy-.*|content-(length|encoding|type)|transfer-encoding|accept-encoding)$/i.test(headerName))throw new Error('认证请求头名称或内容无效');
    if(url.protocol==='http:'&&!['localhost','127.0.0.1','[::1]'].includes(url.hostname))throw new Error('带认证请求头的 API 地址须使用 HTTPS');
    headers[headerName]=headerValue;
  }
  if(method==='POST') {
    const contentType=payload.contentType??'application/json';
    if(!['application/json','application/x-www-form-urlencoded','text/plain'].includes(contentType))throw new Error('请选择请求正文格式');
    headers['Content-Type']=contentType;
    headers['Content-Length']=String(Buffer.byteLength(body));
  }
  return {url:url.href,method,via,headers,...(method==='POST'?{body}:{}),...(extract?{scheme:payload.scheme,interval:extractInterval(payload.interval)}:{})};
}

function extractInterval(value) {
  const interval=Number(value??0);
  if(![0,1,3,5,10,15,30,60].includes(interval))throw new Error('请选择有效的 API 提取间隔');
  return interval;
}

export async function sendProductRequest(request,runtime,signal,maxBytes,{binary=false}={}) {
  if(signal?.aborted)throw cancelled();
  let proxy;
  if(request.via==='wz') {
    if(runtime.status.phase!=='running')throw new Error('请先连接 WZ Clash，或将 API 请求改为直连');
    proxy=`http://127.0.0.1:${runtime.status.port}`;
  }
  try {
    return await downloadText(request.url,{proxy,headers:request.headers,method:request.method,body:request.body,signal,maxBytes,binary,returnStatus:true,allowRedirects:false});
  } catch(error) {
    if(signal?.aborted||error.code==='WZ_CANCELLED')throw cancelled();
    throw new Error('API 请求未完成，请检查网络、地址或响应大小');
  }
}

export const productAlias=id=>`WZ-ISP-${createHash('sha256').update(id).digest('hex').slice(0,12)}`;

export function applyProductExits(config,profiles) {
  delete config[managedListeners];
  for(const profile of profiles.filter(item=>item.proxyProduct?.localPort||item.proxyProduct?.routing)) {
    const product=profile.proxyProduct;
    const nodes=YAML.parse(profile.raw).proxies;
    const selected=nodes.find(node=>node.name===product.portNode)??nodes[0];
    const name=productAlias(profile.id);
    config.proxies??=[];
    if(!config['proxy-groups']?.length)config['proxy-groups']=[defaultProxyGroup(config)];
    if(config.proxies.some(node=>node.name===name)||(config['proxy-groups']??[]).some(group=>group.name===name))throw new Error('订阅与住宅代理专用端口的出口重名');
    config.proxies.push({...selected,name});
    if(product.localPort)(config[managedListeners]??=[]).push({name,port:product.localPort});
  }
}
