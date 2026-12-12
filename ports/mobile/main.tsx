import './compat.mjs';
import {call} from './compat.mjs';
import {MobileService} from './service.mjs';
import {wzSupportSite,wzIspLinks} from '../../package.json';
import React from 'react';
import {createRoot} from 'react-dom/client';
import {Workbench} from '../../src/Workbench';

const host=window.webkit?.messageHandlers?.wz?(window.wzLocalOnly?'ios-lite':'ios'):window.WZNative?.platform?.()??'android';
document.documentElement.dataset.native=host;
const service=new MobileService(call,host);
const ready=service.init();
const links=new Set([wzSupportSite,...Object.values(wzIspLinks)]);
document.addEventListener('click',e=>{
  const anchor=e.target.closest?.('a');
  if(!anchor)return;
  e.preventDefault();
  if(links.has(anchor.href))void call('open',{url:anchor.href}).catch(()=>{});
});
let listener;
window.wzLink=url=>{if(typeof url==='string'&&url.startsWith('wzclash://')&&url.length<=8192)listener?.(url)};
window.wzBack=()=>{
  const dialog=document.querySelector('dialog[open]');
  if(dialog){
    if(dialog.dispatchEvent(new Event('cancel',{cancelable:true})))dialog.close();
    return true;
  }
  if(!document.querySelector('nav button:first-child[aria-current]')){
    document.querySelector('nav button:first-child')?.click();return true;
  }
  return false;
};
window.wz={
  state:async()=>{await ready;return service.state()},
  command:async(action,args)=>{try{await ready;return {ok:true,data:await service.dispatch(action,args)}}catch(e){
    const message=String(e.message??'操作失败');
    return {ok:false,error:/https?:\/\/|password|token=|secret|Bearer /i.test(message)?'请求失败，请检查线路和地址':message.slice(0,180),code:e.code};
  }},
  subscribe:fn=>{service.listeners.add(fn);return ()=>service.listeners.delete(fn)},
  onDeepLink:fn=>{listener=fn;return ()=>{listener=undefined}}
};
createRoot(document.getElementById('root')).render(<Workbench/>);
ready.then(()=>{
  setInterval(()=>service.tick(),1500);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void service.tick()});
  void call('ready').then(url=>window.wzLink(url)).catch(()=>{});
}).catch(()=>{});
