import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import {setTimeout as pause} from 'node:timers/promises';
import {WZService} from '../electron/lib/service.mjs';
import {ConnectionLifecycle} from '../electron/lib/lifecycle.mjs';
import {temp,resources,codec,listen,close,config,proxyAdapter,httpProxy,proxyGet} from './helpers.mjs';

async function fixture(t,monitor=false){
  const root=await temp(),svc=new WZService({root,resources,codec,adapter:proxyAdapter(),connectionHealth:{monitor}});
  await svc.init();clearInterval(svc.scheduler);
  svc.runtime.verifyBeforeTakeover=true;
  t.after(async()=>{await svc.close();await fs.rm(root,{recursive:true,force:true,maxRetries:5});});
  return svc;
}

test('renderer updates exclude history, subscription data, legacy credentials and inactive rule text',async t=>{
  const app=await fixture(t);
  const id=await app.addRaw(config(),{name:'示例',url:'https://example.invalid/demo?token=private-marker'});
  const data=app.vault.data;
  data.settings.lanPassword='private-marker';
  data.profiles[0].enhancements={merge:{enabled:true,yaml:'private-marker'}};
  data.enhancements.script.code='private-marker';
  data.dnsOverride.yaml='private-marker';
  data.webdav.url='https://example.invalid/private-marker';
  app.runtime.status.connections=[{host:'private-marker'}];
  app.logs.push({text:'private-marker'});
  const state=app.workspaceState();
  assert.ok(!JSON.stringify(state).includes('private-marker'));
  assert.equal(state.profiles[0].urlHost,'example.invalid');
  assert.deepEqual(state.selectedProfileIds,[id]);
  assert.equal('connections' in state.runtime,false);
  assert.equal(state.fallbackCatalog,app.workspaceState().fallbackCatalog);
  await app.dispatch('selectSources',{ids:[]});
  assert.equal(app.workspaceState().fallbackCatalog.nodes.length,0);
});

test('foreground schedule checks earlier, tray keeps previous frequency and disconnect clears checks',()=>{
  const runtime={status:{phase:'running',network:'online',networkCheckedAt:Date.now()}};
  const c=new ConnectionLifecycle({runtime,log(){}});
  c.connected();assert.equal(c.nextDelay(),25000);
  c.setVisible(true);assert.equal(c.nextDelay(),10000);
  runtime.status.network='failed';assert.equal(c.nextDelay(),3500);
  c.setVisible(false);assert.equal(c.nextDelay(),8000);
  runtime.status.network='unknown';assert.equal(c.nextDelay(),350);
  c.cancel();assert.equal(c.requested,false);
});

test('direct probe alone cannot report a healthy rule exit during background or manual checks', {timeout:25000},async t=>{
  const srv=http.createServer((_req,res)=>res.writeHead(204).end()),port=await listen(srv);
  const proxy=await httpProxy(),second=await httpProxy();
  t.after(async()=>{await close(srv);await proxy.close();await second.close();});
  const app=await fixture(t),rt=app.runtime;
  const url='http://127.0.0.1:'+port+'/health';
  rt.connectivityURLs=()=>[url];
  await app.dispatch('settings',{port:0,testUrl:url,testTimeout:1200});
  await app.addRaw(config([{name:'primary',type:'http',server:'127.0.0.1',port:proxy.port},{name:'backup',type:'http',server:'127.0.0.1',port:second.port}],{
    rules:['IP-CIDR,127.0.0.0/8,DIRECT,no-resolve','MATCH,节点选择']}));
  await app.dispatch('connect',{connectionMode:'rule'});
  assert.equal(rt.status.network,'online');
  await proxy.close();
  assert.equal((await proxyGet(rt.status.port,url)).status,204);
  await assert.rejects(rt.checkConnectivity({background:true,timeout:1100}),/代理出口/);
  assert.equal(rt.status.network,'failed');assert.equal(rt.status.networkDelay,0);
  await assert.rejects(app.dispatch('checkConnectivity'),/代理出口/);
  assert.equal(rt.status.network,'failed');assert.equal(rt.status.phase,'running');
  await rt.api('/proxies/'+encodeURIComponent('节点选择'),'PUT',{name:'backup'});
  await app.dispatch('checkConnectivity');
  assert.equal(rt.status.network,'online');assert.ok(second.hits>0);
  assert.ok(rt.status.networkDelay>0);
});

test('front priority resolves to a real node, direct mode clears it and schedules a new check', {timeout:30000},async t=>{
  const srv=http.createServer((_req,res)=>res.writeHead(204).end()),port=await listen(srv);
  const good=await httpProxy();
  t.after(async()=>{await close(srv);await good.close()});
  const app=await fixture(t,true),rt=app.runtime;
  const url='http://127.0.0.1:'+port+'/health';
  rt.connectivityURLs=()=>[url];
  await app.dispatch('settings',{port:0,testUrl:url,testTimeout:1100});
  await app.addRaw(config([{name:'bad',type:'http',server:'127.0.0.1',port:1},{name:'good',type:'http',server:'127.0.0.1',port:good.port}]));
  await app.dispatch('selectFront',{mode:'priority',members:[{name:'bad'},{name:'good'}]});
  await app.dispatch('connect',{connectionMode:'global'});
  await rt.poll();
  assert.equal(app.workspaceState().runtime.activeFront,'good');
  await app.dispatch('connectionMode',{mode:'direct'});
  assert.equal(app.workspaceState().runtime.activeFront,null);
  const t0=Date.now();
  while(rt.status.network!=='online'&&Date.now()-t0<3000)await pause(40);
  assert.equal(rt.status.network,'online');assert.equal(rt.status.systemProxy,false);
  await app.dispatch('disconnect');
  assert.equal(rt.status.network,'unknown');assert.equal(rt.status.networkCheckedAt,0);
});

test('an obsolete on-demand check cannot publish stale success after cancellation',async t=>{
  const {runtime:rt}=await fixture(t);
  const status=rt.status;status.phase='running';
  let resolve;
  rt.connectionProbe=async()=>new Promise(r=>{resolve=r});
  const slow=rt.checkConnectivity({urls:['http://127.0.0.1:1']});
  rt.connectionProbe=async()=>({status:204,delay:19});
  await rt.checkConnectivity({urls:['http://127.0.0.1:1']});
  resolve({status:204,delay:111});
  await assert.rejects(slow,e=>e.code==='WZ_CANCELLED');
  assert.equal(status.networkDelay,19);
  status.phase='stopped';
});
