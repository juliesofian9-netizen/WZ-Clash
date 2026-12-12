import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {WZService} from '../electron/lib/service.mjs';
import {resources,codec,config,proxyAdapter,listen,close} from './helpers.mjs';
const setup=async()=>{const base=path.resolve(import.meta.dirname,'..','.test-data');await fs.mkdir(base,{recursive:true});const root=await fs.mkdtemp(path.join(base,'preview-lifecycle-')),service=new WZService({root,resources,codec,adapter:proxyAdapter()});await service.init();return{root,service,async close(){await service.close();await fs.rm(root,{recursive:true,force:true});}};};

test('cancelTests invalidates preview creation before configuration evaluation completes',async()=>{
  const fixture=await setup(),service=fixture.service;
  try{
    await service.addRaw(config(),{name:'Fixture'});
    const testing=service.command('testNode',{name:'入口'}),rejected=assert.rejects(testing,error=>error.code==='WZ_CANCELLED');
    await service.command('cancelTests');await rejected;
    assert.equal(service.previewRuntime,null);assert.equal(service.previewPromise,null);assert.equal(service.delayControllers.size,0);
    assert.equal((await fs.readdir(path.join(fixture.root,'temp'))).filter(name=>name.startsWith('node-preview-')).length,0);
  }finally{await fixture.close();}
});

test('cancelTests cancels preview provider downloads and leaves the real cache untouched',{timeout:20000},async()=>{
  const fixture=await setup(),service=fixture.service;let received;const ready=new Promise(resolve=>received=resolve);
  const server=http.createServer((_req,res)=>{res.writeHead(200);res.write('proxies:');received();}),port=await listen(server);
  try{
    await service.addRaw(JSON.stringify({'proxy-providers':{fixture:{type:'http',url:'http://127.0.0.1:'+port+'/nodes'}},'proxy-groups':[{name:'节点选择',type:'select',use:['fixture']}],rules:['MATCH,节点选择']}));
    const preparing=service.command('prepareNodes'),rejected=assert.rejects(preparing,error=>error.code==='WZ_CANCELLED');
    await ready;const time=Date.now();await service.command('cancelTests');await rejected;
    assert.ok(Date.now()-time<4000);assert.equal(service.previewRuntime,null);
    assert.equal((await fs.readdir(path.join(service.runtime.dir,'providers')).catch(()=>[])).length,0);
  }finally{await close(server);await fixture.close();}
});

test('offline preview can load a dead automatic group and deleting the active profile invalidates it',{timeout:20000},async()=>{
  const fixture=await setup(),service=fixture.service;
  try{
    const first=await service.addRaw(config([{name:'first',type:'http',server:'127.0.0.1',port:13333}],{'proxy-groups':[{name:'dead-auto',type:'fallback',proxies:['first'],url:'http://127.0.0.1:1/204'},{name:'main',type:'select',proxies:['dead-auto']}],rules:['MATCH,main']}));
    await service.addRaw(config([{name:'second',type:'http',server:'127.0.0.1',port:13334}]),{name:'Second'});
    const groups=await service.command('prepareNodes');assert.ok(groups.some(group=>group.nodes.some(node=>node.name==='first')));
    const previousRoot=service.previewRuntime.root;await service.command('deleteProfile',{id:first});
    assert.equal(service.previewRuntime,null);assert.equal(await fs.access(previousRoot).then(()=>true,()=>false),false);
    assert.ok((await service.groups()).some(group=>group.nodes.some(node=>node.name==='second')));
    await service.command('prepareNodes');const nextRoot=service.previewRuntime.root;await service.command('clean');
    assert.equal(service.previewRuntime,null);assert.equal(await fs.access(nextRoot).then(()=>true,()=>false),false);
  }finally{await fixture.close();}
});
