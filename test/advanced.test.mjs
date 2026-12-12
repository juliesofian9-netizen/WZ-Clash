import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {WZService} from '../electron/lib/service.mjs';
import {ConnectionLifecycle} from '../electron/lib/lifecycle.mjs';
import {CoreManager} from '../electron/lib/core-manager.mjs';
import {GeodataManager,readGeodata,syncGeodata} from '../electron/lib/geodata.mjs';
import {updatedSettings} from '../electron/lib/settings.mjs';
import {parseAppUpdate,updateSource} from '../electron/lib/app-update.mjs';
import {davRequest,parseDavListing} from '../electron/lib/webdav.mjs';
import {defaults} from '../electron/lib/storage.mjs';
import {effectiveConfig} from '../electron/lib/enhancements.mjs';
import {temp,resources,codec,config,proxyAdapter,httpProxy,listen,close,proxyGet} from './helpers.mjs';

test('background startup and resume preserve another client and PAC',async()=>{
  let connected=0,polls=0;
  const service={active:()=>({id:'x'}),vault:{data:{settings:{systemProxy:true}}},runtime:{status:{phase:'stopped'},cancelConnectivity(){},async api(){},async poll(){polls++;}},proxyAdapter:async()=>({ProxyEnable:{value:1}}),log(){},emit(){},async command(){connected++;}};
  const lifecycle=new ConnectionLifecycle(service);
  assert.equal(await lifecycle.autoConnect(),false);assert.equal(connected,0);
  service.proxyAdapter=async()=>({ProxyEnable:{value:0},AutoConfigURL:{value:'http://fixture.test/proxy.pac'}});
  assert.equal(await lifecycle.autoConnect(),false);
  service.proxyAdapter=async()=>({ProxyEnable:{value:0}});
  assert.equal(await lifecycle.autoConnect(),true);assert.equal(connected,1);
  service.runtime.status.phase='running';lifecycle.suspended();await lifecycle.resumed();
  assert.equal(polls,1);assert.equal(connected,1);assert.equal(service.runtime.status.network,'unknown');
  service.runtime.status.phase='running';lifecycle.suspended();service.runtime.status.phase='stopped';
  service.proxyAdapter=async()=>({ProxyEnable:{value:1}});
  await lifecycle.resumed();assert.equal(connected,1);
});
test('resume restarts a failed owned core while preserving a newly changed proxy',async()=>{
  const before={ProxyEnable:{value:1},ProxyServer:{value:'127.0.0.1:10001'}},own={ProxyEnable:{value:1},ProxyServer:{value:'127.0.0.1:10002'},WZClashLease:{value:'owned-session'}};
  let snapshot=own,starts=0;
  const service={active:()=>({}),vault:{data:{settings:{systemProxy:true}}},runtime:{status:{phase:'running'},lease:{lease:{sessionId:'owned-session',endpoint:'127.0.0.1:10002',before}},cancelConnectivity(){},async api(){throw new Error('core exited');},async stop(){this.status.phase='stopped';snapshot=before;}},proxyAdapter:async()=>snapshot,log(){},async command(){starts++;}};
  const lifecycle=new ConnectionLifecycle(service);lifecycle.suspended();await lifecycle.resumed();assert.equal(starts,1);
  service.runtime.status.phase='running';snapshot={ProxyEnable:{value:1},ProxyServer:{value:'127.0.0.1:10003'}};
  service.runtime.stop=async function(){this.status.phase='stopped';};lifecycle.suspended();await lifecycle.resumed();assert.equal(starts,1);
});
test('invalid candidate core is rejected before stopping a running core',async()=>{
  let stopped=0;const runtime={core:'old-core',status:{phase:'running'},async validate(){throw new Error('bad candidate');},async stop(){stopped++;}};
  const manager=new CoreManager({root:'unused',runtime,effectiveRaw:'raw',vault:{data:{settings:{},chain:{},selections:{},activeCoreId:'old'}}});
  manager.resolve=async()=>'candidate-core';
  await assert.rejects(manager.use('new'),/bad candidate/);assert.equal(stopped,0);assert.equal(runtime.core,'old-core');
});
test('advanced settings validate LAN authentication, binding, DNS test options and appearance',()=>{
  const original=defaults().settings;
  assert.throws(()=>updatedSettings(original,{allowLan:true}),/用户名和密码/);
  assert.throws(()=>updatedSettings(original,{bindAddress:'host.invalid'}),/绑定地址/);
  assert.throws(()=>updatedSettings(original,{testTimeout:20}),/测速超时/);
  assert.throws(()=>updatedSettings(original,{fontSize:25}),/字号/);
  const next=updatedSettings(original,{allowLan:true,lanUsername:'fixture',lanPassword:'test-only',bindAddress:'127.0.0.2',fontSize:18,density:'compact',autoConnect:true,reconnectOnResume:false});
  assert.equal(next.allowLan,true);assert.equal(original.allowLan,false);
});
test('geodata update commits all four official hashes atomically and preserves old generation on corruption',async()=>{
  const root=await temp(),names=['geoip.dat','geosite.dat','country.mmdb','GeoLite2-ASN.mmdb'];
  const bytes=Buffer.from('TEST_GEODATA'),hash=createHash('sha256').update(bytes).digest('hex');let corrupt=false;
  const service={root,runtime:{status:{phase:'stopped'}},log(){},async download(url){
    if(url.includes('/releases/tags/'))return{text:JSON.stringify({published_at:'2026-01-01',assets:names.map(name=>({name,digest:'sha256:'+hash,browser_download_url:'https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/'+name}))})};
    return{data:corrupt&&url.endsWith('geosite.dat')?Buffer.from('CORRUPT'):bytes};
  }};
  try{
    const manager=new GeodataManager(service),record=await manager.update();assert.equal(Object.keys(record.hashes).length,4);
    const target=path.join(root,'cache');await fs.mkdir(target);await syncGeodata(root,target);assert.deepEqual(await fs.readFile(path.join(target,'Country.mmdb')),bytes);
    corrupt=true;await assert.rejects(manager.update(),/SHA-256/);assert.equal((await readGeodata(root)).id,record.id);
    assert.equal((await fs.readdir(path.join(root,'geodata'))).filter(n=>n!=='active.json').length,1);
    corrupt=false;await manager.update();const latest=await manager.update();
    assert.deepEqual((await fs.readdir(path.join(root,'geodata'))).filter(n=>n!=='active.json'),[latest.id]);
    service.runtime.status.phase='running';await assert.rejects(manager.update(),/断开/);
  }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('application updates compare semantic versions and reject untrusted schemes',()=>{
  assert.equal(parseAppUpdate('{"version":"2.10.0","url":"https://example.test/download"}','2.9.0').available,true);
  assert.equal(parseAppUpdate('{"version":"2.0.0","url":"https://example.test/download"}','2.1.0').available,false);
  assert.throws(()=>updateSource('file:///C:/run.exe'),/HTTPS/);
  assert.throws(()=>parseAppUpdate('{"version":"not-a-version"}','2.0.0'),/版本号/);
});
test('subscription downloads can use the WZ route or direct network without consulting another client',async()=>{
  const root=await temp(),server=http.createServer((_req,res)=>res.end('WZ_DOWNLOAD_OK')),port=await listen(server);
  const own=await httpProxy({'resource.invalid':'127.0.0.1'}),other=await httpProxy({'resource.invalid':'127.0.0.1'});
  let reads=0;const url='http://resource.invalid:'+port+'/';
  const service=new WZService({root,resources,codec,adapter:async()=>{reads++;return {ProxyEnable:{value:1},ProxyServer:{value:'127.0.0.1:'+other.port}};}});
  try{
    assert.equal((await service.download(url,{proxy:'http://127.0.0.1:'+own.port})).text,'WZ_DOWNLOAD_OK');
    assert.equal((await service.download('http://127.0.0.1:'+port+'/',{via:'direct'})).text,'WZ_DOWNLOAD_OK');
    await assert.rejects(service.download(url,{proxy:'http://127.0.0.1:1',timeout:1000}));
    await assert.rejects(service.download(url,{via:'proxy'}),/请先连接 WZ/);
    assert.ok(own.hits>0);assert.equal(other.hits,0);assert.equal(reads,0);
  }finally{await service.close();server.closeAllConnections?.();await close(server);await own.close();await other.close();await fs.rm(root,{recursive:true,force:true});}
});
test('switching to global selects the main manual group after automatic groups',async()=>{
  const calls=[],runtime=(await import('../electron/lib/runtime.mjs')).Runtime.prototype;
  const raw=JSON.stringify({proxies:[{name:'A',type:'http',server:'127.0.0.1',port:1234}],'proxy-groups':[{name:'自动',type:'fallback',proxies:['A']},{name:'主选择',type:'select',proxies:['自动']}]});
  const context={api:async(...args)=>calls.push(args)};
  await runtime.selectGlobal.call(context,raw,{mode:'global'},{enabled:false},{GLOBAL:{all:['DIRECT','自动','主选择']}},{});
  assert.equal(calls[0][2].name,'主选择');
});
test('HTTP providers honor required headers and load Base64 node lists through real Mihomo',async()=>{
  const root=await temp(),upstream=await httpProxy({'wz-uri.test':'127.0.0.1'});
  const server=http.createServer((req,res)=>{
    if(req.url==='/nodes'){if(req.headers['x-wz-fixture']!=='required'){res.writeHead(403);res.end();return;}res.end(Buffer.from('http://127.0.0.1:'+upstream.port+'#URI-Provider').toString('base64'));return;}
    res.end('URI_PROVIDER_OK');
  });
  const port=await listen(server),service=new WZService({root,resources,codec,adapter:proxyAdapter()});
  try{
    await service.init();await service.command('settings',{systemProxy:false});
    await service.addRaw(JSON.stringify({'proxy-providers':{remote:{type:'http',url:'http://127.0.0.1:'+port+'/nodes',header:{'X-WZ-Fixture':['required']}}},'proxy-groups':[{name:'主选择',type:'select',use:['remote']}],rules:['MATCH,主选择']}));
    await service.command('connect');
    assert.equal((await service.command('providers')).proxies.find(p=>p.name==='remote').nodes,1);
    assert.equal((await proxyGet(service.runtime.status.port,'http://wz-uri.test:'+port+'/')).body,'URI_PROVIDER_OK');
  }finally{await service.close();await upstream.close();await close(server);await fs.rm(root,{recursive:true,force:true});}
});
test('automatic fallback is checked before taking the proxy and can skip an unreachable first node',async()=>{
  const root=await temp(),upstream=await httpProxy({'wz-auto.test':'127.0.0.1'}),server=http.createServer((_req,res)=>{res.writeHead(204);res.end();}),port=await listen(server);
  const service=new WZService({root,resources,codec,adapter:proxyAdapter()});
  try{
    await service.init();await service.command('settings',{systemProxy:false,mode:'global'});
    await service.addRaw(JSON.stringify({proxies:[{name:'bad',type:'http',server:'127.0.0.1',port:1},{name:'good',type:'http',server:'127.0.0.1',port:upstream.port}],'proxy-groups':[{name:'自动回退',type:'fallback',proxies:['bad','good'],url:'http://wz-auto.test:'+port+'/204'},{name:'主选择',type:'select',proxies:['自动回退']}],rules:['MATCH,主选择']}));
    await service.command('connect');assert.equal((await service.runtime.api('/proxies/'+encodeURIComponent('自动回退'))).now,'good');
    assert.equal((await proxyGet(service.runtime.status.port,'http://wz-auto.test:'+port+'/204')).status,204);
  }finally{await service.close();await upstream.close();await close(server);await fs.rm(root,{recursive:true,force:true});}
});
test('WebDAV uploads encrypted bytes, lists only backups, and never follows credential redirects',async()=>{
  const files=new Map();let seenAuth=false;
  const server=http.createServer(async(req,res)=>{
    seenAuth=req.headers.authorization==='Basic '+Buffer.from('fixture:pass').toString('base64');
    if(req.url==='/redirect/'){res.writeHead(302,{Location:'/elsewhere/'});res.end();return;}
    if(req.method==='PUT'){const chunks=[];for await(const chunk of req)chunks.push(chunk);files.set(req.url,Buffer.concat(chunks));res.writeHead(201);res.end();return;}
    if(req.method==='GET'){res.end(files.get(req.url));return;}
    res.writeHead(207);res.end('<d:multistatus xmlns:d="DAV:"><d:response><d:href>/WZ-Clash-fixture.wzbackup</d:href><d:getcontentlength>6</d:getcontentlength></d:response><d:response><d:href>/secret.txt</d:href></d:response></d:multistatus>');
  });
  const port=await listen(server),base='http://127.0.0.1:'+port+'/',options={username:'fixture',password:'pass'};
  try{
    assert.equal((await davRequest(base,'PUT','WZ-Clash-fixture.wzbackup',{...options,body:Buffer.from('opaque')})).status,201);assert.equal(seenAuth,true);
    assert.equal((await davRequest(base,'GET','WZ-Clash-fixture.wzbackup',options)).data.toString(),'opaque');
    assert.deepEqual(parseDavListing((await davRequest(base,'PROPFIND','',options)).data.toString()),[{name:'WZ-Clash-fixture.wzbackup',size:6}]);
    await assert.rejects(davRequest(base+'redirect/','GET','',options),/重定向/);
    assert.throws(()=>parseDavListing('<!DOCTYPE x [<!ENTITY x SYSTEM "file://secret">]>'),/格式/);
  }finally{await close(server);}
});
test('saved multi-hop landings, custom rules and backup restore operate against real Mihomo',{timeout:90000},async()=>{
  const root=await temp(),upstream=await httpProxy(),a=await httpProxy(),b=await httpProxy({'wz-target.test':'127.0.0.1'});
  const server=http.createServer((_req,res)=>res.end('ADVANCED_ROUTE_OK')),port=await listen(server);
  const service=new WZService({root,resources,codec,adapter:proxyAdapter()});
  try{
    await service.init();await service.command('settings',{systemProxy:false,serviceMode:'direct'});
    await service.addRaw(config([{name:'入口',type:'http',server:'127.0.0.1',port:upstream.port}]),{name:'原配置'});
    for(const [name,endpoint]of [['落地 A',a],['落地 B',b]])await service.command('saveLanding',{name,type:'http',server:'127.0.0.1',port:endpoint.port,username:'',password:''});
    await service.command('configureChain',{landingIds:service.vault.data.landings.map(p=>p.id),upstream:'入口',routeMode:'all',enabled:true});
    await service.command('connect');
    await service.command('settings',{testUrl:'http://wz-target.test:'+port+'/'});
    const mainPid=service.runtime.child.pid;
    assert.equal((await service.command('testLanding',{id:service.vault.data.landings[1].id})).status,200);
    assert.equal(service.runtime.child.pid,mainPid);
    assert.equal((await proxyGet(service.runtime.status.port,'http://wz-target.test:'+port+'/')).body,'ADVANCED_ROUTE_OK');
    assert.ok(upstream.hits&&a.hits&&b.hits);
    const originalPid=service.runtime.child.pid;
    await assert.rejects(service.transaction(data=>{data.chain.upstream='missing';},{restart:true}),/前置|不存在/);
    assert.equal(service.runtime.child.pid,originalPid);assert.equal(service.runtime.status.phase,'running');
    assert.equal((await proxyGet(service.runtime.status.port,'http://wz-target.test:'+port+'/after-rejection')).status,200);
    await service.command('saveRule',{type:'DOMAIN-SUFFIX',value:'blocked.test',target:'REJECT'});
    assert.ok((await service.command('rules',{search:'blocked.test'})).rules.length);
    await service.command('disconnect');await service.command('backupNow');const backup=(await service.command('backups'))[0];
    await service.command('settings',{theme:'dark'});await service.command('restoreBackup',{name:backup.name});
    assert.equal(service.vault.data.settings.theme,'system');assert.equal(service.vault.data.landings.length,2);
    const portable=await service.advanced.exportPortable('fixture-password');const count=service.vault.data.profiles.length;
    await assert.rejects(service.advanced.importPortable(portable,'wrong-password'),/密码错误|损坏/);assert.equal(service.vault.data.profiles.length,count);
  }finally{await service.close();await upstream.close();await a.close();await b.close();await close(server);await fs.rm(root,{recursive:true,force:true});}
});
test('previously saved profile enhancement stages still run in order',async()=>{
  const stages=[
    {type:'merge',code:'prepend-rules:\n  - DOMAIN,global.test,DIRECT\n'},
    {type:'script',code:'function main(config){config.ipv6=true;return config;}'},
    {type:'merge',code:'ipv6: false\n'},
    {type:'merge',code:'prepend-rules:\n  - DOMAIN,local.test,REJECT\ndelete-rules:\n  - DOMAIN,global.test,DIRECT\n'}
  ];
  const raw=await effectiveConfig({profiles:[{id:'x',name:'Fixture',raw:config(),enhancements:{stages}}],activeId:'x'});
  assert.ok(raw.includes('ipv6: false'));assert.ok(raw.includes('DOMAIN,local.test,REJECT'));assert.ok(!raw.includes('DOMAIN,global.test,DIRECT'));
});
