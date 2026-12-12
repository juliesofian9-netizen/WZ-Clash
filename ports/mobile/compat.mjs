// Local-only document. Support Android 11's stock WebView as well as current WKWebView.
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex} from '@noble/hashes/utils';
export function createHash(name){
  if(name!=='sha256')throw Error('不支持的摘要算法');
  const hash=sha256.create();
  return {update(input){hash.update(input);return this},digest(){return bytesToHex(hash.digest())}};
}
export const randomBytes=n=>{const hex=bytesToHex(crypto.getRandomValues(new Uint8Array(n)));return {toString:()=>hex}};
export const randomUUID=()=>crypto.randomUUID?.()??'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,x=>
  ((crypto.getRandomValues(new Uint8Array(1))[0]&(x==='x'?15:3))|(x==='x'?0:8)).toString(16));
export function isIP(s){
  if(/^\d{1,3}(\.\d{1,3}){3}$/.test(s)&&s.split('.').every(x=>String(+x)===x&&+x<=255))return 4;
  if(s.includes(':')&&/^[\da-f:.]+$/i.test(s))try{new URL('http://['+s+']/');return 6}catch{}
  return 0;
}
globalThis.Buffer??={byteLength:value=>new TextEncoder().encode(value).length};
globalThis.structuredClone??=value=>value===undefined?undefined:JSON.parse(JSON.stringify(value));
Object.hasOwn??=((obj,key)=>Object.prototype.hasOwnProperty.call(obj,key));
Array.prototype.at??=function(index){return this[index<0?this.length+index:index]};
String.prototype.replaceAll??=function(match,value){return this.split(match).join(value)};
AbortSignal.prototype.throwIfAborted??=function(){if(this.aborted)throw cancelled()};
export const cancelled=()=>Object.assign(Error('已取消'),{code:'WZ_CANCELLED'});
export async function downloadText(url,{headers,method,body,signal,maxBytes,proxy}){
  signal?.throwIfAborted();
  const result=await call('http',{url,headers,method,body,limit:maxBytes,proxy:proxy?Number(new URL(proxy).port):0});
  signal?.throwIfAborted();
  return result;
}

const pending=new Map();
globalThis.wzReply=raw=>{
  const {id,data,error}=typeof raw==='string'?JSON.parse(raw):raw;
  const cb=pending.get(id);if(!cb)return;
  clearTimeout(cb.timer);pending.delete(id);
  if(error)cb.reject(Error(error));else cb.resolve(data);
};
export function call(action,args={}){
  return new Promise((resolve,reject)=>{
    const id=randomUUID(),msg=JSON.stringify({id,action,args});
    const timer=setTimeout(()=>{pending.delete(id);reject(Error('系统响应超时，请重试'))},action==='start'?100000:45000);
    pending.set(id,{resolve,reject,timer});
    try{
      if(globalThis.webkit?.messageHandlers?.wz)webkit.messageHandlers.wz.postMessage(msg);
      else globalThis.WZNative.post(msg);
    }catch{clearTimeout(timer);pending.delete(id);reject(Error('无法连接系统服务'))}
  });
}
