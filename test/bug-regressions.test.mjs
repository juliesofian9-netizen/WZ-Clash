import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {defaults} from '../electron/lib/storage.mjs';
import {temp,resources as sourceResources,codec,config,proxyAdapter,httpProxy} from './helpers.mjs';
const installation=process.env.WZ_TEST_INSTALLATION_ROOT;
const {WZService}=await import(installation?pathToFileURL(path.join(installation,'resources','app.asar','electron','lib','service.mjs')).href:'../electron/lib/service.mjs');
const resources=installation?path.join(installation,'resources','core'):sourceResources;

test('rejecting a running restore does not write any provider attachments',async()=>{
  const root=await temp(),service=new WZService({root,resources,codec,adapter:proxyAdapter()});
  const backup=defaults(),assetPath='./providers/local-'+('a'.repeat(64))+'.yaml';
  backup.profiles=[{id:'backup',name:'Backup',raw:config(),localAssets:[{path:assetPath,data:Buffer.from('proxies: []').toString('base64')}]}];backup.activeId='backup';
  service.runtime.status.phase='running';
  try{
    await assert.rejects(service.advanced.restore(backup),/断开/);
    assert.equal(await fs.access(path.resolve(service.runtime.dir,assetPath)).then(()=>true,()=>false),false,'a rejected restore must not touch the running cache');
  }finally{service.runtime.status.phase='stopped';await service.close();await fs.rm(root,{recursive:true,force:true});}
});
test('editing an inactive profile validates that profile without reloading the active core',async()=>{
  const root=await temp(),proxy=await httpProxy(),service=new WZService({root,resources,codec,adapter:proxyAdapter()});
  try{
    await service.init();await service.command('settings',{systemProxy:false});
    await service.addRaw(config([{name:'Active node',type:'http',server:'127.0.0.1',port:proxy.port}]),{name:'Active'});
    const inactive=await service.addRaw(config([{name:'Saved node',type:'http',server:'127.0.0.1',port:proxy.port}],{'proxy-groups':[{name:'备用策略',type:'select',proxies:['Saved node']}],rules:['MATCH,备用策略']}),{name:'Inactive'});
    await service.command('saveRule',{type:'DOMAIN',value:'active-only.test',target:'节点选择'});
    await service.command('connect');const pid=service.runtime.child.pid,old=service.vault.data.profiles.find(p=>p.id===inactive).raw;
    let reloads=0;const reload=service.runtime.reload.bind(service.runtime);service.runtime.reload=async(...args)=>{reloads++;return reload(...args);};
    await assert.rejects(service.command('saveProfile',{id:inactive,name:'Invalid edit',intervalHours:24,raw:config([{name:'Invalid',type:'unsupported-fixture-protocol',server:'127.0.0.1',port:1234}])}),/校验/);
    assert.equal(service.vault.data.profiles.find(p=>p.id===inactive).raw,old);assert.equal(service.runtime.child.pid,pid);assert.equal(reloads,0);
    await service.command('saveProfile',{id:inactive,name:'Valid edit',intervalHours:24,raw:old});
    assert.equal(reloads,0,'editing another profile must not interrupt the current one');
  }finally{await service.close();await proxy.close();await fs.rm(root,{recursive:true,force:true});}
});
test('restoring the latest snapshot refreshes the effective configuration shown to the UI',async()=>{
  const root=await temp(),service=new WZService({root,resources,codec,adapter:proxyAdapter()});
  try{
    await service.init();
    await service.addRaw(config([{name:'Snapshot node A',type:'http',server:'127.0.0.1',port:1234}]),{name:'A'});
    await service.command('backupNow');
    service.vault.data.profiles[0].raw=config([{name:'Current node B',type:'http',server:'127.0.0.1',port:1234}]);
    service.effectiveRaw=service.vault.data.profiles[0].raw;await service.vault.save();
    await service.command('restore');
    assert.equal(service.state().upstreams.some(p=>p.name==='Snapshot node A'),true,'restored nodes must immediately match the restored configuration');
    assert.equal(service.state().upstreams.some(p=>p.name==='Current node B'),false);
  }finally{await service.close();await fs.rm(root,{recursive:true,force:true});}
});
