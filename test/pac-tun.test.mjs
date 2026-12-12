import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {PacServer,pacScript} from '../electron/lib/pac.mjs';
import {Runtime} from '../electron/lib/runtime.mjs';
import {temp,resources,settings,config,proxyAdapter} from './helpers.mjs';
test('PAC serves only its random endpoint and routes bypass hosts without a silent direct fallback',async()=>{
  const pac=new PacServer();
  try{
    const url=await pac.start(17899,'<local>;*.internal;127.*'),response=await fetch(url);assert.equal(response.status,200);
    const text=await response.text(),context=vm.createContext({isPlainHostName:host=>!host.includes('.'),shExpMatch:(host,pattern)=>new RegExp('^'+pattern.split('*').map(p=>p.replaceAll('.','\\.')).join('.*')+'$').test(host)});
    vm.runInContext(text,context);
    assert.equal(context.FindProxyForURL('http://printer','printer'),'DIRECT');assert.equal(context.FindProxyForURL('https://x.internal','x.internal'),'DIRECT');
    assert.equal(context.FindProxyForURL('https://example.test','example.test'),'PROXY 127.0.0.1:17899; SOCKS5 127.0.0.1:17899');
    assert.equal((await fetch(new URL('/missing',url))).status,404);assert.throws(()=>pacScript(0),/端口/);
  }finally{await pac.close();}
});
test('all three TUN stacks and a separate authenticated LAN bind validate without creating routes',async()=>{
  const root=await temp(),runtime=new Runtime({root,resources,log(){},changed(){},adapter:proxyAdapter()});
  try{
    for(const tunStack of ['mixed','system','gvisor'])await runtime.validate(config(),{...settings,tun:true,tunStack},{enabled:false});
    await runtime.validate(config(),{...settings,allowLan:true,bindAddress:'127.0.0.2',lanUsername:'fixture',lanPassword:'fixture-secret'},{enabled:false});
    assert.equal(runtime.child,undefined);assert.equal(runtime.status.phase,'stopped');
  }finally{await fs.rm(root,{recursive:true,force:true});}
});
