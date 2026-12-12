import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {WZService} from '../electron/lib/service.mjs';
import {resources,codec,config,proxyAdapter,httpProxy,listen,close} from './helpers.mjs';
async function workspaceTemp(){const base=path.resolve('.test-data');await fs.mkdir(base,{recursive:true});return fs.mkdtemp(path.join(base,'workflow-'));}

test('disconnect during a mode switch prevents a delayed reconnect',async()=>{
  const root=await workspaceTemp(),service=new WZService({root,resources,codec,adapter:proxyAdapter()});
  const entered=Promise.withResolvers(),resume=Promise.withResolvers();
  let stops=0,starts=0;
  try{
    await service.init();await service.addRaw(config());
    service.runtime.status.phase='running';
    service.runtime.validate=async()=>{};
    service.runtime.start=async()=>{starts++;service.runtime.status.phase='running';};
    service.runtime.stop=async()=>{
      if(++stops===1){entered.resolve();await resume.promise;}
      service.runtime.status.phase='stopped';
    };
    const switchMode=service.dispatch('connectionMode',{mode:'global'});
    const rejected=assert.rejects(switchMode,error=>error.code==='WZ_CANCELLED');
    await entered.promise;
    const disconnect=service.dispatch('disconnect');
    resume.resolve();
    await rejected;await disconnect;
    assert.equal(starts,0);
    assert.equal(service.runtime.status.phase,'stopped');
  }finally{resume.resolve();await service.close();await fs.rm(root,{recursive:true,force:true});}
});

test('an unavailable node cannot replace a working system-proxy selection',async()=>{
  const root=await workspaceTemp(),service=new WZService({root,resources,codec,adapter:proxyAdapter()});
  service.runtime.verifyBeforeTakeover=true;service.runtime.status.phase='running';service.runtime.status.systemProxy=true;
  service.groups=async()=>[{name:'选择',type:'Selector',now:'working',nodes:[{name:'working'},{name:'broken'}]}];
  const calls=[];service.runtime.api=async(route,method)=>{calls.push({route,method});throw new Error('fixture unreachable');};
  try{await assert.rejects(service.command('selectNode',{group:'选择',name:'broken'}),/保留当前节点/);assert.equal(calls.some(c=>c.method==='PUT'),false);}
  finally{service.runtime.status.phase='stopped';service.runtime.status.systemProxy=false;await service.close();await fs.rm(root,{recursive:true,force:true});}
});
test('a user can select and test a node before connecting without system takeover',async()=>{
  const root=await workspaceTemp(),proxy=await httpProxy({'offline-check.test':'127.0.0.1'}),origin=http.createServer((_req,res)=>{res.writeHead(204);res.end();}),port=await listen(origin);
  let writes=0;const adapter=async action=>{if(action==='read')return{};writes++;throw new Error('Network mutation during offline node test');};
  const service=new WZService({root,resources,codec,adapter});
  try{
    await service.init();await service.addRaw(config([{name:'bad',type:'http',server:'127.0.0.1',port:1},{name:'good',type:'http',server:'127.0.0.1',port:proxy.port}]));
    await service.command('settings',{testUrl:'http://offline-check.test:'+port+'/204'});
    await service.command('selectNode',{group:'节点选择',name:'good'});
    assert.equal((await service.groups())[0].now,'good');
    const results=await Promise.all([service.command('testNode',{name:'good'}),service.command('testNode',{name:'good'})]);
    assert.ok(results.every(r=>r.delay>0));assert.equal(service.runtime.status.phase,'stopped');assert.equal(writes,0);
    await service.stopPreview();assert.equal(service.previewRuntime,null);
  }finally{await service.close();await proxy.close();await close(origin);await fs.rm(root,{recursive:true,force:true});}
});
test('editing a saved hop updates every active chain snapshot, including non-final hops',async()=>{
  const root=await workspaceTemp(),service=new WZService({root,resources,codec,adapter:proxyAdapter()});
  try{
    await service.init();await service.addRaw(config());
    await service.command('saveLanding',{name:'First',type:'socks5',server:'127.0.0.1',port:5001,password:'old'});
    await service.command('saveLanding',{name:'Last',type:'socks5',server:'127.0.0.1',port:5002,password:'last'});
    const [first,last]=service.vault.data.landings;
    await service.command('configureChain',{enabled:true,upstream:'入口',landingIds:[first.id,last.id],routeMode:'all'});
    await service.command('saveLanding',{...first,password:'new'});
    assert.equal(service.vault.data.chain.hops[0].password,'new');
    await service.command('saveLanding',{...last,password:'updated-last'});
    assert.equal(service.vault.data.chain.hops[1].password,'updated-last');assert.equal(service.vault.data.chain.landing.password,'updated-last');
  }finally{await service.close();await fs.rm(root,{recursive:true,force:true});}
});
