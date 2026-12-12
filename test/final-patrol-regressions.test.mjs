import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import {setTimeout as pause} from 'node:timers/promises';
import {WZService} from '../electron/lib/service.mjs';
import {temp,resources,codec,listen,close,config,proxyAdapter} from './helpers.mjs';

async function fixture(t){
  const root=await temp(),service=new WZService({root,resources,codec,adapter:proxyAdapter(),connectionHealth:{monitor:false,retryIntervals:[80]}});
  await service.init();clearInterval(service.scheduler);
  t.after(async()=>{await service.close();await fs.rm(root,{recursive:true,force:true});});return service;
}
test('selecting an offline provider node keeps its siblings until the provider definition changes',async t=>{
  const service=await fixture(t),origin=http.createServer((_q,res)=>res.end(JSON.stringify({proxies:['One','Two'].map((name,i)=>({name,type:'http',server:'127.0.0.1',port:12112+i}))})));
  const port=await listen(origin);t.after(()=>close(origin));
  const raw=url=>JSON.stringify({'proxy-providers':{Feed:{type:'http',url:'http://127.0.0.1:'+port+url,path:'./feed.yaml'}},'proxy-groups':[{name:'Main',type:'select',use:['Feed']}],rules:['MATCH,Main']});
  const id=await service.addRaw(raw('/a'),{name:'A'});await service.dispatch('loadFallbackCatalog',{profileId:id,keepPreview:false});
  const names=()=>service.state().fallbackCatalog.nodes.map(n=>n.name).sort();assert.deepEqual(names(),['One','Two']);
  await service.dispatch('selectFront',{mode:'node',provider:'Feed',name:'One'});assert.deepEqual(names(),['One','Two']);
  await service.dispatch('setResolver',{mode:'system'});assert.deepEqual(names(),['One','Two']);
  await service.dispatch('saveProfile',{id,name:'A',intervalHours:24,raw:raw('/b')});assert.deepEqual(names(),[]);
  assert.deepEqual(service.state().fallbackCatalog.pendingProviders,['Feed']);
});
for(const action of ['selectSources','deleteProfile']){
  test(action+' cancels pending reconnection after the final active supplier is removed',async t=>{
    const s=await fixture(t),id=await s.addRaw(config(),{name:'A'});
    s.lifecycle.waitForUplink(19899);assert.equal(s.lifecycle.state.phase,'waiting');
    await s.dispatch(action,action==='selectSources'?{ids:[]}:{id});await pause(220);
    assert.equal(s.active(),undefined);assert.equal(s.lifecycle.state.phase,'idle');assert.equal(s.lifecycle.requested,false);
    assert.equal(s.runtime.status.phase,'stopped');
  });
}
test('TUN without privileges points to options present in the three-page client',async t=>{
  const s=await fixture(t);await s.addRaw(config(),{name:'A'});
  await assert.rejects(s.dispatch('connect',{connectionMode:'tun'}),e=>/管理员/.test(e.message)&&!/高级工具|内核与服务页/.test(e.message));
  assert.equal(s.runtime.status.phase,'stopped');
});

test('deleting the last selected supplier during a retry never starts an unchecked supplier',async t=>{
  const s=await fixture(t),a=await s.addRaw(config(),{name:'A'}),b=await s.addRaw(config(),{name:'B'});
  let starts=0;
  s.runtime.start=async()=>{starts++;throw Error('no reconnect expected');};
  s.lifecycle.waitForUplink(19899);
  await s.dispatch('deleteProfile',{id:a});
  await pause(200);
  assert.equal(starts,0);
  assert.deepEqual(s.state().selectedProfileIds,[]);
  assert.equal(s.vault.data.profiles[0].id,b);
  assert.equal(s.lifecycle.state.phase,'idle');
  assert.equal(s.lifecycle.requested,false);
  assert.equal(s.runtime.status.phase,'stopped');
});
test('a still selected secondary remains available, while another unchecked supplier stays excluded',async t=>{
  const s=await fixture(t),a=await s.addRaw(config(),{name:'A'}),b=await s.addRaw(config(),{name:'B'});
  await s.addRaw(config(),{name:'C'});
  await s.dispatch('selectSources',{ids:[a,b]});
  s.lifecycle.retryIntervals=[60000];
  s.lifecycle.waitForUplink(19899);
  await s.dispatch('deleteProfile',{id:a});
  assert.deepEqual(s.state().selectedProfileIds,[b]);
  assert.equal(s.lifecycle.state.phase,'waiting');
  assert.equal(s.lifecycle.requested,true);
});
test('failed removal during retry preserves the original selection and intent',async t=>{
  const s=await fixture(t),id=await s.addRaw(config(),{name:'A'});
  const save=s.vault.save;
  s.lifecycle.retryIntervals=[60000];
  s.lifecycle.waitForUplink(19899);
  s.vault.save=async()=>{throw Error('write refused');};
  try{await assert.rejects(s.dispatch('deleteProfile',{id}),/write refused/);}
  finally{s.vault.save=save;}
  assert.equal(s.active().id,id);
  assert.equal(s.lifecycle.state.phase,'waiting');
  assert.equal(s.lifecycle.requested,true);
});
test('restarting in direct mode schedules the initial health check instead of reusing the prior deadline',async t=>{
  const s=await fixture(t);
  await s.addRaw(config(),{name:'A'});
  await s.dispatch('settings',{port:0,serviceMode:'direct',testUrl:'http://127.0.0.1:1/check'});
  await s.dispatch('connect',{connectionMode:'global'});
  const delays=[];
  s.lifecycle.monitor=true;
  s.lifecycle.schedule=(_callback,ms)=>delays.push(ms);
  await s.dispatch('connectionMode',{mode:'direct'});
  assert.equal(s.runtime.status.phase,'running');
  assert.equal(s.runtime.status.systemProxy,false);
  assert.equal(delays.length,1);
  assert.ok(delays[0]>0&&delays[0]<s.lifecycle.checkInterval);
});
