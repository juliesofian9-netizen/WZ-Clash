import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import YAML from 'yaml';
import {WZService} from '../electron/lib/service.mjs';
import {providerAssets} from '../electron/lib/config.mjs';
import {fallbackCatalog} from '../electron/lib/fallback-routes.mjs';
import {normalizeData,defaults} from '../electron/lib/storage.mjs';
import {proxyNodes,retainEndpointNames} from '../electron/lib/proxy-products.mjs';
import {decryptBackup} from '../electron/lib/portable-backup.mjs';
import {seedProfile,seedProduct,temp,resources,codec,config,listen,close,httpProxy,proxyGet} from './helpers.mjs';

async function freePort(){
  const server=net.createServer();
  const port=await listen(server);await close(server);
  return port>65490?freePort():port;
}
async function eventually(predicate,timeout=10000){
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline){if(await predicate())return;await delay(35);}
  assert.fail('Timed out waiting for the isolated core');
}
async function fixture(t,extra={}){
  const root=await temp();
  const options={root,resources,codec,adapter:async action=>{
    if(action==='read')return {ProxyEnable:{value:0}};
    if(action==='admin')return {admin:false};
    throw new Error('Fixture forbids Windows proxy changes');
  },...extra};
  let service=new WZService(options);
  t.after(async()=>{try{await service.close();}finally{await fs.rm(root,{recursive:true,force:true,maxRetries:12,retryDelay:150});}});
  await service.init();
  await service.dispatch('settings',{port:await freePort(),serviceMode:'direct',testUrl:'http://127.0.0.1:1/health'});
  return {root,get service(){return service;},async reopen(){
    await service.close();service=new WZService(options);await service.init();return service;
  }};
}
function node(name,port){return {name,type:'http',server:'127.0.0.1',port};}
async function origin(t,handler){
  const server=http.createServer(handler),port=await listen(server);
  t.after(()=>close(server));return port;
}
async function relay(t,map){
  const proxy=await httpProxy(map);t.after(()=>proxy.close());return proxy;
}

test('adding a custom rule to a node-only subscription keeps MATCH and real forwarding; a merged selector cannot select itself',async t=>{
  const {service:s}=await fixture(t);
  const host='rule-regression.test',up=await relay(t,{[host]:'127.0.0.1'});
  const port=await origin(t,(_req,res)=>res.end('route-proof'));
  await seedProfile(s,{name:'Base',raw:JSON.stringify({proxies:[node('A',up.port)]})});
  await s.dispatch('connect');
  await s.dispatch('saveRule',{type:'DOMAIN',value:'unrelated.test',target:'REJECT'});
  const rules=(await s.runtime.api('/rules')).rules;
  assert.equal(rules.at(-1).type,'Match');assert.equal(rules.at(-1).proxy,'WZ 节点选择');
  const hits=up.hits;assert.equal((await proxyGet(s.runtime.status.port,'http://'+host+':'+port+'/')).body,'route-proof');assert.ok(up.hits>hits);
  const extra=await seedProfile(s,{name:'Other',raw:config([node('B',up.port)])});
  await s.dispatch('enhancements',{value:{...s.vault.data.enhancements,mergedProfileIds:[extra]}});
  const groups=YAML.parse(s.effectiveRaw)['proxy-groups'];
  assert.ok(groups.some(g=>g.proxies?.includes('A')&&g.proxies.some(n=>n.includes('Other'))));
  assert.ok(groups.every(g=>!g.proxies?.includes(g.name)));
});

test('automatic recovery reuses its old port when free and can forward on a nearby port when occupied',async t=>{
  const {service:s}=await fixture(t,{connectionHealth:{monitor:false,retryIntervals:[600]}});
  const host='recover-regression.test',up=await relay(t,{[host]:'127.0.0.1'});
  const dest=await origin(t,(_req,res)=>res.end('recovered'));
  await seedProfile(s,{name:'Recover',raw:config([node('Entry',up.port)])});await s.dispatch('connect');
  const old=s.runtime.status.port,child=s.runtime.child;child.kill();
  await eventually(()=>s.lifecycle.state.phase==='waiting'&&s.runtime.status.phase==='stopped');
  const blocker=net.createServer(socket=>socket.end());
  await new Promise((ok,fail)=>{blocker.once('error',fail);blocker.listen(old,'127.0.0.1',ok);});
  t.after(()=>close(blocker));
  await eventually(()=>s.runtime.status.phase==='running'&&s.runtime.child!==child);
  assert.notEqual(s.runtime.status.port,old);
  assert.equal((await proxyGet(s.runtime.status.port,'http://'+host+':'+dest+'/')).body,'recovered');
  assert.equal(blocker.listening,true);
});

test('rejected duplicate imports preserve the actual previous recovery points',async t=>{
  const {service:s}=await fixture(t);const port=await origin(t,(_req,res)=>res.end(config()));
  const url='http://127.0.0.1:'+port;
  await s.dispatch('importURL',{name:'A',url:url+'/a'});await s.dispatch('importURL',{name:'B',url:url+'/b'});
  const saved=await s.dispatch('backups');
  assert.ok((await Promise.all(saved.map(b=>s.vault.readBackup(b.name)))).some(b=>b.profiles.length===1&&b.profiles[0].name==='A'));
  for(let i=0;i<3;i++)await assert.rejects(s.dispatch('importURL',{name:'B',url:url+'/b'}),/已经存在/);
  assert.deepEqual(await s.dispatch('backups'),saved);
});

test('WebDAV pending changes survive restarting; a cancelled decrypted restore cannot commit its vault or displace backups',async t=>{
  let block=false,entered,resume;
  const serviceCodec={decrypt:codec.decrypt,encrypt:async text=>{
    if(block&&JSON.parse(text).profiles[0]?.name==='Original'){
      block=false;entered();await new Promise(resolve=>{resume=resolve;});
    }
    return Buffer.from(text);
  }};
  const box=await fixture(t,{codec:serviceCodec});let s=box.service;
  const uploads=[];const port=await origin(t,(req,res)=>{
    if(req.method==='PUT'){const parts=[];req.on('data',d=>parts.push(d));req.on('end',()=>{uploads.push(Buffer.concat(parts));res.writeHead(201).end();});}
    else if(req.method==='GET')res.end(uploads.at(-1));else res.writeHead(405).end();
  });
  const password='fixture-backup-key';
  await s.dispatch('saveWebdav',{url:'http://127.0.0.1:'+port+'/dav/',backupPassword:password,autoBackup:true});
  const id=await seedProfile(s,{name:'Original',raw:config()});
  s=await box.reopen();assert.equal(s.vault.data.backupPending,true);
  await s.autoBackupDue(s.operations.signal);assert.equal(uploads.length,1);assert.equal(s.vault.data.backupPending,false);
  assert.equal((await decryptBackup(uploads[0],password)).profiles[0].name,'Original');
  await s.dispatch('editProfile',{id,name:'Current',intervalHours:24});
  const oldBackups=await s.dispatch('backups');
  const gate=new Promise(resolve=>{entered=resolve;});block=true;
  const restore=s.dispatch('webdavRestore',{name:'WZ-Clash-fixture.wzbackup',password});
  const rejected=assert.rejects(restore,e=>e.code==='WZ_CANCELLED');
  await gate;
  try{await s.dispatch('cancelOperation');}finally{resume();}
  await rejected;
  assert.equal(s.active().name,'Current');assert.equal(JSON.parse(await fs.readFile(s.vault.file)).profiles[0].name,'Current');
  assert.deepEqual(await s.dispatch('backups'),oldBackups);
  await s.dispatch('webdavRestore',{name:'WZ-Clash-fixture.wzbackup',password});
  assert.equal(s.active().name,'Original');
});

test('switching provider request headers selects the correct feed and splits traffic history across subscriptions',async t=>{
  const {service:s}=await fixture(t);
  const host='region-regression.test',north=await relay(t,{[host]:'127.0.0.1'}),south=await relay(t,{[host]:'127.0.0.1'});
  const received=[];const port=await origin(t,(req,res)=>{
    if(req.url==='/list'){
      const value=req.headers['x-region'];received.push(value);
      res.end(JSON.stringify({proxies:[node(value,value==='North'?north.port:south.port)]}));return;
    }
    res.end('x'.repeat(req.url==='/big'?128*1024:1024));
  });
  const source=value=>JSON.stringify({'proxy-providers':{region:{type:'http',url:'http://127.0.0.1:'+port+'/list',header:{'X-Region':[value]},interval:86400,'health-check':{enable:false}}},'proxy-groups':[{name:'Main',type:'select',use:['region']}],rules:['MATCH,Main']});
  const a=await seedProfile(s,{name:'North',raw:source('North')});
  const b=await seedProfile(s,{name:'South',raw:source('South')});
  assert.notEqual(providerAssets(source('North'))[0].relativePath,providerAssets(source('South'))[0].relativePath);
  await s.dispatch('connect');const pid=s.runtime.child.pid;
  assert.equal((await proxyGet(s.runtime.status.port,'http://'+host+':'+port+'/small')).body.length,1024);
  await eventually(async()=>{await s.runtime.poll();return s.statistics.current.download>=1024;});
  const nh=north.hits;await s.dispatch('activate',{id:b});assert.equal(s.runtime.child.pid,pid);
  assert.equal((await s.runtime.api('/providers/proxies/region')).proxies[0].name,'South');
  assert.equal((await proxyGet(s.runtime.status.port,'http://'+host+':'+port+'/big')).body.length,128*1024);
  await eventually(async()=>{await s.runtime.poll();return s.statistics.current.download>=128*1024;});
  assert.equal(north.hits,nh);assert.ok(south.hits);assert.ok(received.includes('South'));
  await s.dispatch('disconnect');
  const sessions=s.state().stats.sessions;assert.deepEqual(sessions.map(row=>row.profileId),[a,b]);
  assert.ok(sessions[0].download<128*1024);assert.ok(sessions[1].download>=128*1024);
});

test('deleted managed landings stay deleted on restart while pre-library vaults still migrate',async t=>{
  const box=await fixture(t);const s=box.service;
  await seedProfile(s,{name:'Fixture',raw:config()});
  const l={name:'Temporary',type:'http',server:'127.0.0.1',port:14321,username:'fixture',password:'only-fixture'};
  await s.dispatch('saveLanding',l);const id=s.state().landings[0].id;
  await s.dispatch('configureChain',{enabled:true,landingIds:[id],upstream:'入口',routeMode:'all'});
  await s.dispatch('deleteLanding',{id});
  const fresh=await box.reopen();assert.deepEqual(fresh.state().landings,[]);
  assert.equal(fresh.state().chain.landing.server,'');assert.equal(fresh.state().chain.landing.password,'');
  const legacy=defaults();delete legacy.landings;legacy.chain.landing=l;
  const imported=normalizeData(legacy);assert.equal(imported.landings.length,1);assert.equal(imported.activeLandingId,imported.landings[0].id);
});

test('a cold standalone landing probe sends provider headers and processes the same data as the main core',async t=>{
  const {service:s}=await fixture(t);const host='landing-headers.test';
  const up=await relay(t,{}),land=await relay(t,{[host]:'127.0.0.1'});
  const seen=[];const port=await origin(t,(req,res)=>{
    if(req.url==='/nodes'){seen.push(req.headers['x-list']);if(req.headers['x-list']!=='fixture'){res.writeHead(406).end();return;}
      res.end(JSON.stringify({proxies:[node('Pool',up.port)]}));return;}
    res.end('landing-proof');
  });
  await s.dispatch('settings',{testUrl:'http://'+host+':'+port+'/probe'});
  await seedProfile(s,{name:'Header source',raw:config([node('Entry',up.port)],{'proxy-providers':{pool:{type:'http',url:'http://127.0.0.1:'+port+'/nodes',header:{'X-List':['fixture']},'health-check':{enable:false}}}})});
  await s.dispatch('saveLanding',{name:'Exit',type:'http',server:'127.0.0.1',port:land.port});
  const result=await s.dispatch('testLanding',{id:s.state().landings[0].id});
  assert.equal(result.status,200);assert.ok(land.hits);assert.ok(seen.length&&seen.every(v=>v==='fixture'));assert.equal(s.runtime.status.phase,'stopped');
});

test('offline rules and managed listener preview agree with the running core',async t=>{
  const {service:s}=await fixture(t);const up=await relay(t,{'preview.test':'127.0.0.1'}),port=await origin(t,(_req,res)=>res.end('preview-port'));
  await seedProfile(s,{raw:config([node('A',up.port)],{rules:['IP-CIDR,198.51.100.0/24,DIRECT,no-resolve','MATCH,节点选择']})});
  const id=await seedProduct(s,{entry:'paste',name:'Local ISP',kind:'static',scheme:'http',text:'127.0.0.1:'+up.port});
  const dedicated=await freePort();await s.dispatch('setProxyProductPort',{id,port:dedicated,node:'127.0.0.1:'+up.port});
  for(const live of [false,true]){
    if(live)await s.dispatch('connect');
    const config=YAML.parse((await s.dispatch('configuration')).compiled);
    assert.ok(config.listeners.some(l=>l.port===dedicated&&l.listen==='127.0.0.1'));
    const rules=await s.dispatch('rules',{search:'198.51.100.0/24'});assert.equal(rules.rules[0].proxy,'DIRECT');
  }
  assert.equal((await proxyGet(dedicated,'http://preview.test:'+port+'/')).body,'preview-port');
});

test('ISP refresh keeps account identities and a subsequent metadata edit preserves the refreshed endpoints',async t=>{
  const box=await fixture(t),s=box.service;
  const parse=text=>proxyNodes(text,'http');
  const rows=['North','South'].map(username=>({host:'127.0.0.1',port:14828,username,password:'fixture'}));
  const a=parse(JSON.stringify(rows)),b=parse(JSON.stringify([...rows].reverse()));
  const fixed=retainEndpointNames(b,a);
  assert.equal(fixed.find(n=>n.username==='South').name,a[1].name);
  assert.equal(fixed.find(n=>n.username==='North').name,a[0].name);
  const id=await seedProduct(s,{entry:'paste',name:'ISP',kind:'static',scheme:'http',text:'127.0.0.1:14828'});
  const stale=s.active().sourceText;
  await s.dispatch('replaceProxyProduct',{id,entry:'paste',scheme:'http',text:'127.0.0.1:14829'});
  s.active().sourceText=stale; // Existing 2.1.1 vault after an API refresh.
  assert.equal(YAML.parse((await s.dispatch('profileDetails',{id})).raw).proxies[0].port,14829);
  await s.dispatch('saveProfile',{id,name:'Updated name',intervalHours:24});
  assert.equal(s.active().source,'isp');assert.equal(YAML.parse(s.active().raw).proxies[0].port,14829);
  const again=await box.reopen();assert.equal(YAML.parse((await again.dispatch('profileDetails',{id})).raw).proxies[0].port,14829);
});

test('offline selection and provider catalog distinguish known, removed and not yet loaded members',async t=>{
  const {service:s}=await fixture(t);
  const raw=names=>config([node('Always',14330),...names.map(n=>node(n,14331))],{'proxy-providers':{Pool:{type:'inline',payload:[node('Provided',14332)]}},'proxy-groups':[{name:'Main',type:'select',proxies:['Always',...names],use:['Pool']}],rules:['MATCH,Main']});
  const id=await seedProfile(s,{name:'Mixed',raw:raw(['Retired'])});
  await s.dispatch('selectNode',{group:'Main',name:'Retired'});
  await s.dispatch('saveProfile',{id,name:'Mixed',intervalHours:24,raw:raw([])});
  const [g]=await s.groups();assert.equal(g.now,'Always');assert.ok(g.nodes.some(n=>n.name==='Provided'));assert.equal(g.needsProviders,false);
  const remote={type:'http',url:'http://127.0.0.1:1/test'};
  const testConfig=YAML.parse(raw([]));testConfig['proxy-providers'].External=remote;testConfig['proxy-groups'][0].use.push('External');
  await s.dispatch('saveProfile',{id,name:'Mixed',intervalHours:24,raw:JSON.stringify(testConfig)});
  assert.equal((await s.groups())[0].needsProviders,true);
  assert.deepEqual(fallbackCatalog(testConfig).pendingProviders,['External']);
  assert.deepEqual(fallbackCatalog(testConfig,{External:{proxies:[]}}).pendingProviders,[]);
});

test('the desktop service rejects retired subscription import commands',async t=>{
  const {service}=await fixture(t);
  for(const action of ['discover','migrate','freecatLandings','importFreecatLanding','importFile','importDropped','importRaw','importNode','importProxyProduct']){
    await assert.rejects(service.dispatch(action,{}),/未知操作/);
  }
  assert.equal(service.state().profiles.length,0);
});

test('restoring a core selection changes the runtime executable before the next connection',async t=>{
  const {service:s}=await fixture(t),id='v1.19.33',bundled=path.join(resources,'mihomo.exe');
  await fs.mkdir(s.cores.root,{recursive:true});const file=path.join(s.cores.root,id+'.exe');await fs.copyFile(bundled,file);
  const sha256=createHash('sha256').update(await fs.readFile(file)).digest('hex');
  await fs.writeFile(path.join(s.cores.root,id+'.json'),JSON.stringify({id,version:id,sha256}));
  await seedProfile(s,{name:'Core test',raw:config()});
  await s.dispatch('backupNow');const backup=(await s.dispatch('backups'))[0];
  await s.dispatch('useCore',{id});assert.equal(s.runtime.core,file);
  await s.dispatch('restoreBackup',{name:backup.name});assert.equal(s.vault.data.activeCoreId,'bundled');
  await s.dispatch('connect');assert.equal(s.runtime.child.spawnfile,bundled);
});

test('tabular ISP input preserves leading empty columns, quoted commas, escaped quotes and TSV cells',()=>{
  const header='备注,host,port,username,password\n',fields='127.0.0.1,14721,user,"a,b""c"';
  const expected=proxyNodes(header+'note,'+fields,'http');
  assert.equal(expected[0].password,'a,b"c');
  assert.deepEqual(proxyNodes(header+','+fields,'http'),expected);
  assert.deepEqual(proxyNodes(header+'"",'+fields,'http'),expected);
  assert.equal(proxyNodes('备注\thost\tport\n\t127.0.0.1\t14721','socks5')[0].port,14721);
});
