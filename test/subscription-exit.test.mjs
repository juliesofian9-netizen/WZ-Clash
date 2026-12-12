import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import {WZService} from '../electron/lib/service.mjs';
import {rendererCommand} from '../electron/lib/renderer-commands.mjs';
import {config,proxyAdapter,temp,resources,codec,authSocksProxy,httpProxy,listen,close,proxyGet} from './helpers.mjs';
import {effectiveConfig} from '../electron/lib/enhancements.mjs';
import {parseConfig} from '../electron/lib/config.mjs';
import {autoFront} from '../electron/lib/route-options.mjs';

async function fixture(t){
  const root=await temp(),svc=new WZService({root,resources,codec,adapter:proxyAdapter()});
  await svc.init();clearInterval(svc.scheduler);
  const web=http.createServer((q,r)=>q.url==='/check'?r.writeHead(204).end():r.end('through two hops'));
  const port=await listen(web),host={'wz-landing.test':'127.0.0.1'};
  const front=await httpProxy(host),exit=await authSocksProxy(host);
  t.after(async()=>{await svc.close();await exit.close();await front.close();await close(web);await fs.rm(root,{recursive:true,force:true,maxRetries:6})});
  const entry={name:'共享节点',type:'http',server:'127.0.0.1',port:front.port};
  const final={name:'出口一',type:'socks5',server:'127.0.0.1',port:exit.port,username:'fixture-user',password:'fixture-secret'};
  const base='http://wz-landing.test:'+port;
  await svc.command('settings',{mode:'global',port:0,systemProxy:false,testUrl:base+'/check',testTimeout:1300});
  return {s:svc,base,entry,final,front,exit,port};
}
for(const kind of ['same','different','inline','http']){
 test('a subscription node acts as the actual landing via a distinct front: '+kind,{timeout:40000},async t=>{
  const {s,base,entry,final,front,exit,port}=await fixture(t);
  let id,provider;
  if(kind==='same')id=await s.addRaw(config([entry,final]),{name:'A'});
  if(kind==='different'){
    await s.addRaw(config([entry]),{name:'A'});
    final.name=entry.name;
    id=await s.addRaw(config([final]),{name:'B'});
  }
  if(kind==='inline'||kind==='http'){
    provider='Pool';
    let def={type:'inline',payload:[final]};
    if(kind==='http'){
      const feed=http.createServer((_req,res)=>res.end(JSON.stringify({proxies:[final]})));
      const fp=await listen(feed);t.after(()=>close(feed));
      def={type:'http',url:'http://127.0.0.1:'+fp+'/nodes',interval:3600};
    }
    id=await s.addRaw(config([entry],{'proxy-providers':{Pool:def}}),{name:'A'});
    if(kind==='http')await s.dispatch('loadFallbackCatalog',{profileId:id,keepPreview:false});
  }
  await s.dispatch('selectFront',{mode:'node',name:entry.name});
  const catalog=await rendererCommand(s,'exitCatalog',{profileId:id});
  assert.ok(!JSON.stringify(catalog).includes('fixture-secret'));
  const chosen=catalog.nodes.find(n=>n.name===final.name);
  assert.ok(chosen&&!chosen.front,JSON.stringify(catalog));
  const ref={name:final.name,profileId:id,provider};
  const landing=await rendererCommand(s,'saveExitSource',{kind:'subscription',name:'订阅出口',subscription:ref});
  assert.ok(!JSON.stringify(s.vault.data.landings).includes('fixture-secret'));
  await rendererCommand(s,'selectExitPool',{ids:[landing],enabled:true,strategy:'priority'});
  await assert.rejects(s.dispatch('deleteProfile',{id}),/引用/);
  if(kind==='same'){
    await assert.rejects(s.dispatch('selectFront',{mode:'node',name:final.name}),/同一节点/);
    await s.dispatch('selectFront',{mode:'auto'});
    const cfg=parseConfig(await effectiveConfig(s.vault.data));
    assert.deepEqual(cfg['proxy-groups'].find(x=>x.name===autoFront).proxies,[entry.name]);
  }
  await s.dispatch('connect');
  const oldFront=front.hits,oldExit=exit.hits;
  const response=await proxyGet(s.runtime.status.port,base+'/page');assert.equal(response.body,'through two hops');
  assert.ok(front.hits>oldFront,'front was skipped');assert.ok(exit.hits>oldExit,'exit was skipped');
  await exit.close();
  const denied=await proxyGet(s.runtime.status.port,'http://127.0.0.1:'+port+'/page').then(r=>r.body,()=>null);
  assert.notEqual(denied,'through two hops');
  await s.dispatch('disconnect');
 });
}
test('entry editing does not disclose credentials, permit transferring them, or re-extract on API rename',async t=>{
 const {s,exit}=await fixture(t);
 const staticId=await s.dispatch('saveExitSource',{kind:'static',scheme:'socks5',server:'127.0.0.1',port:exit.port,username:'fixture-user',password:'fixture-secret',name:'ISP'});
 const details=await rendererCommand(s,'exitDetails',{id:staticId});
 assert.equal(details.protectedAuth,true);assert.ok(!JSON.stringify(details).includes('fixture-'));
 await assert.rejects(s.dispatch('saveExitSource',{...details,keepAuth:true,scheme:'socks5',server:'different.invalid'}),/更换/);
 await s.dispatch('saveExitSource',{...details,keepAuth:true,scheme:'socks5',name:'Renamed'});
 assert.equal(s.vault.data.landings[0].password,'fixture-secret');
 let calls=0;const api=http.createServer((_q,r)=>{calls++;r.end('socks5://fixture-user:fixture-secret@127.0.0.1:'+exit.port)});
 const p=await listen(api);t.after(()=>close(api));
 const id=await s.dispatch('saveExitSource',{kind:'traffic',name:'Traffic',feed:{url:'http://127.0.0.1:'+p+'/?token=fixture-secret',headerName:'X-Test',headerValue:'fixture-key',method:'GET',scheme:'socks5',interval:0}});
 const safe=await rendererCommand(s,'exitDetails',{id});assert.ok(!JSON.stringify(safe).includes('fixture-'));
 await s.dispatch('saveExitSource',{...safe,keepAuth:true,name:'Updated',feed:{interval:5}});
 assert.equal(calls,1);assert.equal(s.vault.data.landings[1].feed.headerValue,'fixture-key');
 for(const name of ['profileDetails','configuration','serviceInfo','installService','exportBackup'])assert.throws(()=>rendererCommand(s,name,{}),/不支持/);
 assert.throws(()=>rendererCommand(s,'settings',{startAtLogin:true}),/不支持/);
});
test('TUN setup waits for a user request, handles cancellation and verifies readiness without connecting',async()=>{
 let installs=0,ready=false,verify=0;
 const service={vault:{data:{settings:{tun:true}}},runtime:{core:'fixture',status:{phase:'stopped'}},lifecycle:{requested:false},
  nativeService:{available:async()=>ready,verifyCore:async()=>{verify++}},
  dispatch:async action=>{assert.equal(action,'installService');installs++;if(installs===1)return {canceled:true};ready=true;return {ok:true};}};
 assert.equal((await rendererCommand(service,'tunStatus')).ready,false);assert.equal(installs,0);
 assert.ok((await rendererCommand(service,'installTunService')).canceled);
 assert.ok((await rendererCommand(service,'installTunService')).ready);assert.equal(verify,1);
 service.runtime.status.phase='running';await assert.rejects(rendererCommand(service,'installTunService'),/断开/);assert.equal(installs,2);
});
