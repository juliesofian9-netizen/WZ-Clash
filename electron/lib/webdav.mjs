import http from 'node:http';
import https from 'node:https';
import {HttpsProxyAgent} from 'https-proxy-agent';
const limit=128*1024*1024;
export function davEndpoint(value){
  const url=new URL(value);
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('WebDAV 地址无效，请把用户名和密码填在独立字段');
  if(!url.pathname.endsWith('/'))url.pathname+='/';url.hash='';return url;
}
export function davRequest(base,method,name='',{username='',password='',body,proxy,signal,timeout=30000}={}){
  const root=davEndpoint(base);
  if(name&&(!/^[a-zA-Z0-9._-]+$/.test(name)||name.includes('..')))throw new Error('备份文件名无效');
  const url=new URL(name?encodeURIComponent(name):'',root);
  return new Promise((resolve,reject)=>{
    let settled=false;const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve(value);};
    const req=(url.protocol==='https:'?https:http).request(url,{method,signal,agent:proxy?new HttpsProxyAgent(proxy):undefined,headers:{Authorization:`Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,...(method==='PROPFIND'?{Depth:'1','Content-Type':'application/xml; charset=utf-8'}:{}),...(body?{'Content-Length':body.length,'Content-Type':method==='PUT'?'application/octet-stream':'application/xml'}:{})}},res=>{
      if(res.statusCode>=300&&res.statusCode<400){res.resume();finish(new Error('WebDAV 重定向未跟随，请填写最终地址以保护账户信息'));return;}
      const chunks=[];let size=0;
      res.on('data',chunk=>{size+=chunk.length;if(size>limit){finish(new Error('远端备份超过 128 MB 限制'));req.destroy();return;}chunks.push(chunk);});
      res.on('error',()=>finish(new Error('WebDAV 响应中断')));res.on('end',()=>finish(null,{status:res.statusCode,data:Buffer.concat(chunks)}));
    });
    const timer=setTimeout(()=>{finish(new Error('WebDAV 请求超时'));req.destroy();},timeout);
    req.on('error',error=>finish(Object.assign(new Error(signal?.aborted?'操作已取消':'WebDAV 连接失败，请检查地址、账户或网络'),{code:signal?.aborted?'WZ_CANCELLED':error.code})));
    req.end(body);
  });
}
function decodeXml(value){return value.replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'");}
export function parseDavListing(xml){
  if(xml.length>8*1024*1024||/<!DOCTYPE|<!ENTITY/i.test(xml))throw new Error('WebDAV 列表格式不支持');
  const files=[];
  for(const match of xml.matchAll(/<(?:[\w-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?response>/gi)){
    const href=match[1].match(/<(?:[\w-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?href>/i)?.[1];if(!href)continue;
    let name;try{name=decodeURIComponent(decodeXml(href).split('/').filter(Boolean).at(-1)??'');}catch{continue;}
    if(!/^WZ-Clash-[a-zA-Z0-9._-]+\.wzbackup$/.test(name))continue;
    const size=Number(match[1].match(/<(?:[\w-]+:)?getcontentlength[^>]*>(\d+)</i)?.[1]??0);
    files.push({name,size});
  }
  return files.sort((a,b)=>b.name.localeCompare(a.name));
}
