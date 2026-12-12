import http from 'node:http';
import https from 'node:https';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { LIMIT } from './config.mjs';
import {createGunzip,createInflate,createBrotliDecompress} from 'node:zlib';

export function cancelled() {return Object.assign(new Error('操作已取消'),{code:'WZ_CANCELLED'});}

export function downloadText(url, { proxy, headers = {}, timeout = 20000, maxBytes = LIMIT, redirects = 0, signal, deadline = Date.now()+timeout, binary=false, method='GET', body, returnStatus=false, allowRedirects=true } = {}) {
  return new Promise((resolve, reject) => {
    if(signal?.aborted)return reject(cancelled());
    let target;
    try{target=new URL(url);if(!['http:','https:'].includes(target.protocol))throw new Error();}
    catch{return reject(new Error('只支持有效的 HTTP / HTTPS 订阅地址'));}
    let settled=false,request,timer;
    const abort=()=>finish(cancelled());
    const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);if(error){reject(error);request?.destroy(error);}else resolve(value);};
    request = (target.protocol === 'https:' ? https : http).request(target, {
      method,
      agent: proxy ? new HttpsProxyAgent(proxy) : false,
      headers: { 'User-Agent': 'clash.meta/WZ-Clash', Accept: 'application/yaml,text/yaml,text/plain,*/*', 'Accept-Encoding': 'identity', ...headers }
    }, response => {
      if (allowRedirects && [301, 302, 303, 307, 308].includes(response.statusCode)) {
        response.destroy();
        if (redirects >= 5 || !response.headers.location) return finish(new Error('订阅重定向次数过多或缺少地址'));
        let next;
        try{next=new URL(response.headers.location,target);if(!['https:','http:'].includes(next.protocol))throw new Error();}
        catch{return finish(new Error('订阅服务器返回了无效的重定向地址'));}
        if (target.protocol === 'https:' && next.protocol !== 'https:') return finish(new Error('订阅重定向到不安全的 HTTP 地址'));
        const nextHeaders={...headers};if(next.origin!==target.origin)for(const key of Object.keys(nextHeaders))if(['authorization','cookie','proxy-authorization','host'].includes(key.toLowerCase()))delete nextHeaders[key];
        return finish(null,downloadText(next.href, { proxy, headers:nextHeaders, timeout, maxBytes, redirects: redirects + 1, signal, deadline,binary }));
      }
      if (!returnStatus && response.statusCode !== 200) { response.resume(); return finish(new Error(`订阅服务器返回 HTTP ${response.statusCode}`)); }
      if (Number(response.headers['content-length']) > maxBytes) { finish(new Error('下载内容超过大小限制'));response.destroy();return; }
      const encoding=String(response.headers['content-encoding']??'identity').toLowerCase();
      const decoders={gzip:createGunzip,deflate:createInflate,br:createBrotliDecompress};
      if(encoding!=='identity'&&!decoders[encoding]){finish(new Error('订阅使用了不支持的压缩格式'));response.destroy();return;}
      const stream=decoders[encoding]?response.pipe(decoders[encoding]()):response;
      const chunks = []; let size = 0;
      response.on('error',()=>finish(new Error('订阅下载中断，请重试')));
      response.on('aborted',()=>finish(new Error('订阅内容未下载完整，请重试')));
      stream.on('data', chunk => {
        size += chunk.length;
        if (size > maxBytes) { finish(new Error('下载或解压后的内容超过大小限制'));stream.destroy();response.destroy();return; }
        chunks.push(chunk);
      });
      stream.on('error',()=>finish(new Error('订阅压缩内容损坏或下载中断')));
      stream.on('end', () => finish(null,{ ...(binary?{data:Buffer.concat(chunks)}:{text:Buffer.concat(chunks).toString('utf8')}), ...(returnStatus?{status:response.statusCode}:{}), headers: new Headers(Object.entries(response.headers).filter(([,v]) => v !== undefined).map(([k,v]) => [k, Array.isArray(v) ? v.join(', ') : String(v)])) }));
    });
    timer = setTimeout(() => finish(new Error('订阅下载超时，请检查网络后重试')),Math.max(1,deadline-Date.now()));
    request.on('error', e => finish(e.code==='WZ_CANCELLED'||signal?.aborted?cancelled():new Error(e.message.includes('超时') ? e.message : `订阅下载失败，请检查网络或服务器${/^[A-Z0-9_]{1,40}$/.test(e.code??'')?`（${e.code}）`:''}`)));
    signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
    if(!settled)request.end(body);
  });
}

export const downloadBytes=(url,options={})=>downloadText(url,{...options,binary:true});

export function probeProxy(proxy,url,{signal,timeout=6000}={}){
  return new Promise((resolve,reject)=>{
    const started=Date.now();
    const request=(new URL(url).protocol==='http:'?http:https).get(url,{agent:new HttpsProxyAgent(proxy),signal},response=>{
      response.resume();
      if(response.statusCode>=200&&response.statusCode<300)resolve({delay:Date.now()-started,status:response.statusCode});
      else reject(new Error(`联网自检返回 HTTP ${response.statusCode}`));
    });
    const timer=setTimeout(()=>request.destroy(new Error('联网自检超时')),timeout);
    request.on('close',()=>clearTimeout(timer));
    request.on('error',error=>reject(signal?.aborted?cancelled():Object.assign(new Error('未能通过当前代理完成联网自检，请检查所选节点或落地账户'),{cause:error})));
  });
}
