import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import {Runtime,freePort} from '../electron/lib/runtime.mjs';
import {WZService} from '../electron/lib/service.mjs';
import {ProxyLease} from '../electron/lib/sysproxy.mjs';
import {temp,resources,codec,config,settings,proxyAdapter,httpProxy,authSocksProxy,listen,close,proxyGet} from './helpers.mjs';

test('freePort skips an occupied listener',async()=>{const s=net.createServer();const port=await listen(s);try{assert.notEqual(await freePort(port),port);}finally{await close(s);}});
test('freePort asks Windows for an available port when the preferred range is unavailable',async()=>{
  const reserved=new Set(Array.from({length:30},(_,i)=>17910+i));
  const port=await freePort(17910,30,reserved);
  assert.ok(port>1023&&!reserved.has(port));
  await assert.rejects(freePort(17910,1,reserved),/已被占用/);
});
test('real Mihomo relays requests through an upstream and landing proxy', {timeout:60000},async()=>{
  const root=await temp(),upstream=await httpProxy(),landing=await httpProxy({'wz-target.test':'127.0.0.1'});
  const target=http.createServer((_req,res)=>res.end('WZ_CHAIN_VERIFIED'));const targetPort=await listen(target);
  const rt=new Runtime({root,resources,adapter:proxyAdapter(),log:()=>{},changed:()=>{}});
  try{
    const raw=config([{name:'入口',type:'http',server:'127.0.0.1',port:upstream.port}]);
    const chain={enabled:true,upstream:'入口',routeAll:true,landing:{type:'http',server:'127.0.0.1',port:landing.port,username:'',password:'',tls:false}};
    await rt.start(raw,settings,chain);
    assert.equal(rt.status.phase,'running');assert.ok(rt.status.version);await assert.rejects(fs.access(rt.runtimeFile));
    const response=await proxyGet(rt.status.port,`http://wz-target.test:${targetPort}/verify`);
    assert.equal(response.status,200);assert.equal(response.body,'WZ_CHAIN_VERIFIED');assert.ok(upstream.hits>=1);assert.ok(landing.hits>=1);
    await rt.poll();assert.ok(rt.status.download>0);
    await rt.stop();assert.equal(rt.status.phase,'stopped');assert.equal(rt.child,null);
  }finally{await rt.stop();await upstream.close();await landing.close();await close(target);await fs.rm(root,{recursive:true,force:true});}
});
test('subscription import, scheduled refresh, failure rollback, selection and deletion use a real core',{timeout:120000},async()=>{
  const root=await temp();let body=config();let hits=0;
  const server=http.createServer((_req,res)=>{hits++;res.setHeader('subscription-userinfo','upload=2; download=3; total=1000');res.setHeader('profile-update-interval','2');res.end(body);});const port=await listen(server);
  const service=new WZService({root,resources,codec,adapter:proxyAdapter()});
  try{
    await service.init();
    const id=await service.command('importURL',{url:`http://127.0.0.1:${port}/subscribe?token=fixture`,name:'测试订阅'});
    assert.equal(service.state().profiles[0].nodes,1);assert.equal(service.state().profiles[0].usage.total,1000);assert.equal(service.state().profiles[0].intervalHours,2);
    await service.command('settings',{systemProxy:false});await service.command('connect');
    await service.command('selectNode',{group:'节点选择',name:'入口'});assert.equal(service.vault.data.selections['节点选择'],'入口');
    await service.command('settings',{mode:'global'});assert.equal((await service.runtime.api('/proxies/GLOBAL')).now,'节点选择');
    await service.command('settings',{mode:'rule'});
    const old=service.active().raw;body='<html>broken subscription</html>';
    await assert.rejects(service.command('refresh',{id}));assert.equal(service.active().raw,old);assert.equal(service.runtime.status.phase,'running');assert.ok(service.state().profiles[0].error);
    body=config([{name:'更新后的节点',type:'http',server:'127.0.0.1',port:12345}]);service.active().lastAttempt=Date.now()-3*3600000;
    await service.updateDue();assert.ok(service.active().raw.includes('更新后的节点'),JSON.stringify(service.logs));assert.equal(service.runtime.status.phase,'running');assert.ok(hits>=3);
    const groups=await service.groups();assert.ok(groups.some(g=>g.nodes.some(n=>n.name==='更新后的节点')));
    await assert.rejects(service.command('chain',{enabled:true,upstream:'missing',routeAll:true,landing:{type:'http',server:'127.0.0.1',port:80,username:'',password:'',tls:false}}));assert.equal(service.vault.data.chain.enabled,false);assert.equal(service.runtime.status.phase,'running');
    await assert.rejects(service.command('deleteProfile',{id}));
    await service.command('disconnect');await service.command('deleteProfile',{id});assert.equal(service.state().profiles.length,0);
  }finally{await service.close();await close(server);await fs.rm(root,{recursive:true,force:true});}
});
test('HTTP proxy providers load into groups and stay inside the managed cache',{timeout:45000},async()=>{
  const root=await temp();const provider=http.createServer((_req,res)=>res.end(config()));const port=await listen(provider);
  const rt=new Runtime({root,resources,adapter:proxyAdapter(),log:()=>{},changed:()=>{}});
  try{
    const raw=JSON.stringify({'proxy-providers':{remote:{type:'http',url:`http://127.0.0.1:${port}/nodes`,path:'../../escape.yaml',interval:3600,proxy:'DIRECT'}},'proxy-groups':[{name:'提供者选择',type:'select',use:['remote']}],rules:['MATCH,提供者选择']});
    await rt.start(raw,settings,{enabled:false});
    const deadline=Date.now()+5000;let all=[];
    while(Date.now()<deadline){all=(await rt.api('/proxies')).proxies['提供者选择'].all;if(all.includes('入口'))break;await new Promise(r=>setTimeout(r,100));}
    assert.ok(all.includes('入口'));
    const files=await fs.readdir(path.join(rt.dir,'providers'));assert.ok(files.some(x=>/^proxy-[\da-f]+\.yaml$/.test(x)));await assert.rejects(fs.access(path.join(root,'escape.yaml')));
  }finally{await rt.stop();await close(provider);await fs.rm(root,{recursive:true,force:true});}
});
test('bundled geodata validate standard GEOIP and GEOSITE subscription rules',{timeout:45000},async()=>{
  const root=await temp();const rt=new Runtime({root,resources,adapter:proxyAdapter(),log:()=>{},changed:()=>{}});
  try{await rt.validate(config(undefined,{rules:['GEOSITE,cn,DIRECT','GEOIP,CN,DIRECT','MATCH,节点选择']}),settings,{enabled:false});}finally{await rt.stop();await fs.rm(root,{recursive:true,force:true});}
});
test('unexpected real-core exit restores the acquired proxy lease',{timeout:45000},async()=>{
  const root=await temp(),adapter=proxyAdapter(),before=await adapter('read');
  const rt=new Runtime({root,resources,adapter,log:()=>{},changed:()=>{}});
  try{
    await rt.start(config(),{...settings,systemProxy:true},{enabled:false});assert.equal((await adapter('read')).ProxyEnable.value,1);
    rt.child.kill();const deadline=Date.now()+10000;while(Date.now()<deadline&&rt.status.phase!=='stopped')await new Promise(r=>setTimeout(r,80));
    assert.equal(rt.status.phase,'stopped');assert.deepEqual(await adapter('read'),before);await assert.rejects(fs.access(rt.runtimeFile));
  }finally{await rt.stop();await fs.rm(root,{recursive:true,force:true});}
});
test('startup restores orphaned proxy before reporting a corrupted vault',async()=>{
  const root=await temp(),adapter=proxyAdapter(),before=await adapter('read');
  try{
    await new ProxyLease(path.join(root,'proxy-lease.json'),adapter).acquire(7899);await fs.writeFile(path.join(root,'settings.vault'),'corrupt');
    const service=new WZService({root,resources,codec,adapter});await assert.rejects(service.init(),/加密配置读取失败/);assert.deepEqual(await adapter('read'),before);assert.equal(await fs.readFile(path.join(root,'settings.vault'),'utf8'),'corrupt');
  }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('shutdown cancels a stalled scheduled update and does not start the next download',{timeout:10000},async()=>{
  const root=await temp();let received,hits=0;const ready=new Promise(r=>received=r);
  const server=http.createServer((_req,res)=>{hits++;res.writeHead(200);res.write('partial');received();});const port=await listen(server);
  const service=new WZService({root,resources,codec,adapter:proxyAdapter()});
  try{
    await service.init();service.vault.data.profiles=[1,2].map(id=>({id:String(id),name:'test',raw:config(),url:`http://127.0.0.1:${port}/${id}`,intervalHours:1,lastAttempt:0,error:''}));
    const updating=service.enqueue(()=>service.updateDue());await ready;
    const now=Date.now();await service.close();await updating;assert.ok(Date.now()-now<2000);assert.equal(hits,1);assert.ok(service.vault.data.profiles.every(p=>p.error===''));
  }finally{await service.close();await close(server);await fs.rm(root,{recursive:true,force:true});}
});
test('proxy ownership loss is shown and shutdown preserves the new owner',{timeout:30000},async()=>{
  const root=await temp(),baseAdapter=proxyAdapter();let external=false,externalRestores=0;
  const adapter=async(action,payload)=>{
    if(external&&action==='read'){const s=await baseAdapter('read');s.ProxyServer.value='127.0.0.1:7897';return s;}
    if(external&&action==='restore'){externalRestores++;return{changed:false};}
    return baseAdapter(action,payload);
  };
  const rt=new Runtime({root,resources,adapter,log:()=>{},changed:()=>{}});
  try{await rt.start(config(),{...settings,systemProxy:true},{enabled:false});external=true;rt.nextLeaseCheck=0;await rt.poll();assert.equal(rt.status.systemProxy,false);assert.match(rt.status.proxyWarning,/其他程序/);await rt.stop();assert.equal((await adapter('read')).ProxyServer.value,'127.0.0.1:7897');assert.ok(externalRestores>0);}
  finally{await rt.stop();await fs.rm(root,{recursive:true,force:true});}
});
test('unreachable selected proxy fails connectivity checks while core state stays explicit',{timeout:20000},async()=>{
  const root=await temp();const rt=new Runtime({root,resources,adapter:proxyAdapter(),log:()=>{},changed:()=>{}});
  try{await rt.start(config(),settings,{enabled:false});assert.equal(rt.status.network,'unknown');await assert.rejects(rt.checkConnectivity());assert.equal(rt.status.phase,'running');assert.equal(rt.status.network,'failed');}
  finally{await rt.stop();await fs.rm(root,{recursive:true,force:true});}
});
test('authenticated SOCKS5 landing traverses the upstream and never falls back on bad credentials',{timeout:40000},async()=>{
  const root=await temp(),upstream=await httpProxy(),landing=await authSocksProxy({'wz-socks.test':'127.0.0.1'});
  let targetHits=0;const target=http.createServer((_req,res)=>{targetHits++;res.end('SOCKS5_AUTH_CHAIN_OK');});const port=await listen(target);
  const rt=new Runtime({root,resources,adapter:proxyAdapter(),log:()=>{},changed:()=>{}});
  const raw=config([{name:'入口',type:'http',server:'127.0.0.1',port:upstream.port}]);
  const chain={enabled:true,upstream:'入口',routeAll:true,landing:{type:'socks5',server:'127.0.0.1',port:landing.port,username:'fixture-user',password:'fixture-secret'}};
  try{
    await rt.start(raw,settings,chain);
    assert.equal((await proxyGet(rt.status.port,`http://wz-socks.test:${port}/`)).body,'SOCKS5_AUTH_CHAIN_OK');assert.ok(upstream.hits>0&&landing.hits>0);
    await rt.reload(raw,settings,{...chain,landing:{...chain.landing,password:'wrong'}});
    const before=targetHits;const result=await proxyGet(rt.status.port,`http://wz-socks.test:${port}/bad`);assert.ok(result.status>=400);assert.equal(targetHits,before);assert.ok(landing.rejected>0);
  }finally{await rt.stop();await landing.close();await upstream.close();await close(target);await fs.rm(root,{recursive:true,force:true});}
});
