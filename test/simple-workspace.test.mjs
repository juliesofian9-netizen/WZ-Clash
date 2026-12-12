import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import {Transform} from 'node:stream';
import {setTimeout as pause} from 'node:timers/promises';
import YAML from 'yaml';
import {WZService} from '../electron/lib/service.mjs';
import {compileConfig} from '../electron/lib/config.mjs';
import {effectiveConfig} from '../electron/lib/enhancements.mjs';
import {poolMember,exitGroup,autoFront,priorityFront} from '../electron/lib/route-options.mjs';
import {temp,resources,codec,config,listen,close,httpProxy,authSocksProxy,proxyGet} from './helpers.mjs';

async function app(t){
  const root=await temp(),svc=new WZService({root,resources,codec,adapter:async a=>{if(a==='read')return {};throw Error('unexpected host action');}});
  await svc.init();clearInterval(svc.scheduler);
  t.after(async()=>{await svc.close();await fs.rm(root,{recursive:true,force:true});});return svc;
}
const node=(name,port)=>({name,type:'http',server:'127.0.0.1',port});
async function relay(upstream,delay=0){
  const sockets=new Set();let available=true;
  const server=net.createServer(async s=>{
    sockets.add(s);s.on('error',()=>{});s.once('close',()=>sockets.delete(s));
    if(!available){s.destroy();return;}
    const d=net.connect(upstream.port,'127.0.0.1');sockets.add(d);d.on('error',()=>s.destroy());d.once('close',()=>{sockets.delete(d);s.destroy();});s.once('close',()=>d.destroy());s.pipe(d);
    if(delay)d.pipe(new Transform({transform(chunk,enc,cb){setTimeout(()=>cb(null,chunk),delay);}})).pipe(s);else d.pipe(s);
  });const port=await listen(server);
  return {port,switch(on){available=on;if(!on)for(const s of sockets)s.destroy();},async close(){this.switch(false);await close(server);}};
}
async function until(f,ms=30000){const end=Date.now()+ms;while(Date.now()<end){if(await f())return;await pause(130);}assert.fail('route did not switch in time');}

test('multiple selected subscriptions contribute distinct same-name nodes and survive removing the primary',async t=>{
  const svc=await app(t),a=await svc.addRaw(config([node('same',12001)]),{name:'A'}),b=await svc.addRaw(config([node('same',12002)]),{name:'B'});
  await svc.dispatch('selectSources',{ids:[a,b]});assert.deepEqual(svc.state().selectedProfileIds,[a,b]);
  const second=svc.routeCatalog().nodes.find(n=>n.name.startsWith('B · '));assert.ok(second);
  await svc.dispatch('selectFront',{mode:'node',name:second.name});
  let raw=YAML.parse(await effectiveConfig(svc.vault.data));assert.equal(raw['wz-global-route'],second.name);
  await svc.dispatch('selectSources',{ids:[b]});assert.equal(svc.active().id,b);assert.equal(svc.vault.data.chain.upstream,'same');
  await svc.dispatch('selectSources',{ids:[b,a]});await svc.dispatch('selectFront',{mode:'auto'});
  raw=YAML.parse(await effectiveConfig(svc.vault.data));assert.equal(raw['proxy-groups'].find(g=>g.name===autoFront).proxies.length,2);
  const fresh=new WZService({root:svc.root,resources,codec,adapter:async()=>({})});await fresh.vault.open();assert.deepEqual(fresh.state().selectedProfileIds,[b,a]);
  await svc.dispatch('selectSources',{ids:[]});assert.equal(svc.active(),undefined);assert.deepEqual(svc.state().selectedProfileIds,[]);
});

test('ordered exits independently traverse the same front, fail over on outage and return to priority; automatic mode picks the faster exit', {timeout:115000},async t=>{
  const svc=await app(t),origin=http.createServer((req,res)=>req.url==='/health'?res.writeHead(204).end():res.end('through-exit'));
  const port=await listen(origin),hosts={'wz-exit-pool.test':'127.0.0.1'},front=await httpProxy(hosts),a=await authSocksProxy(hosts),b=await authSocksProxy(hosts),slow=await relay(a,220),fast=await relay(b);
  t.after(async()=>{await slow.close();await fast.close();await a.close();await b.close();await front.close();await close(origin);});
  const url='http://wz-exit-pool.test:'+port+'/health';await svc.command('settings',{mode:'global',testUrl:url,testTimeout:1500});
  await svc.addRaw(config([node('front',front.port)]));await svc.dispatch('selectFront',{mode:'node',name:'front'});
  const add=(name,p)=>svc.dispatch('saveExitSource',{name,kind:'static',server:'127.0.0.1',port:p,scheme:'socks5',username:'fixture-user',password:'fixture-secret'});
  const one=await add('First',slow.port),two=await add('Second',fast.port);
  await svc.dispatch('selectExitPool',{ids:[one,two],enabled:true,strategy:'priority'});
  const cfg=YAML.parse(compileConfig(await effectiveConfig(svc.vault.data),svc.vault.data.settings,svc.vault.data.chain,{port:0,controllerPort:0,secret:'test'}));
  const [first,second]=[one,two].map((id,i)=>poolMember({id},i));
  assert.deepEqual(cfg['proxy-groups'].find(g=>g.name===exitGroup).proxies,[first,second]);
  assert.deepEqual(cfg.proxies.filter(n=>[first,second].includes(n.name)).map(n=>n['dialer-proxy']),['front','front']);
  await svc.dispatch('connect');const rt=svc.runtime,now=async()=>(await rt.api('/proxies/'+encodeURIComponent(exitGroup))).now;
  const through=async dest=>{const count=dest.hits;assert.equal((await proxyGet(rt.status.port,'http://wz-exit-pool.test:'+port+'/content')).body,'through-exit');assert.ok(dest.hits>count);};
  await until(async()=>await now()===first);await through(a);
  slow.switch(false);await until(async()=>await now()===second,36000);await through(b);await rt.poll();await until(async()=>rt.status.activeExitId===two,8000);
  slow.switch(true);await until(async()=>await now()===first,36000);await through(a);
  await svc.dispatch('selectExitPool',{ids:[one,two],enabled:true,strategy:'auto'});
  await until(async()=>await now()===second);await through(b);
  slow.switch(false);fast.switch(false);
  const blocked=await proxyGet(rt.status.port,'http://127.0.0.1:'+port+'/content').then(r=>r.body,()=>null);
  assert.notEqual(blocked,'through-exit','when every configured exit is down traffic must not use direct access');
  await svc.dispatch('disconnect');assert.equal(rt.status.phase,'stopped');
});

test('ordered front nodes can fall through to a second supplier before the saved landing; removing that supplier reconciles the order', {timeout:40000},async t=>{
  const svc=await app(t),origin=http.createServer((_req,res)=>res.writeHead(204).end()),port=await listen(origin),hosts={'ordered-front.test':'127.0.0.1'};
  const good=await httpProxy(hosts),dead=await relay(good),exit=await authSocksProxy(hosts);dead.switch(false);
  t.after(async()=>{await dead.close();await good.close();await exit.close();await close(origin);});
  const a=await svc.addRaw(config([node('Front',dead.port)]),{name:'A'}),b=await svc.addRaw(config([node('Front',good.port)]),{name:'B'});
  await svc.dispatch('selectSources',{ids:[a,b]});
  const second=svc.routeCatalog().nodes.find(n=>n.name.startsWith('B · ')).name;
  await svc.dispatch('selectFront',{mode:'priority',members:[{name:'Front'},{name:second}]});
  await assert.rejects(svc.dispatch('selectFront',{mode:'priority',members:[{name:second},{name:second}]}));
  const id=await svc.dispatch('saveExitSource',{name:'Exit',kind:'static',server:'127.0.0.1',port:exit.port,scheme:'socks5',username:'fixture-user',password:'fixture-secret'});
  await svc.dispatch('selectExitPool',{ids:[id],enabled:true,strategy:'priority'});const url='http://ordered-front.test:'+port+'/check';
  await svc.command('settings',{mode:'global',testUrl:url,testTimeout:1200});
  await svc.dispatch('connect');
  const g=await svc.runtime.api('/proxies/'+encodeURIComponent(priorityFront));assert.equal(g.type,'Fallback');assert.equal(g.now,second);
  assert.equal((await proxyGet(svc.runtime.status.port,url)).status,204);assert.ok(exit.hits&&good.hits);
  await svc.dispatch('disconnect');await svc.dispatch('selectSources',{ids:[b]});
  assert.deepEqual(svc.vault.data.frontChoice.members,[{name:'Front'}]);
});

test('metered API endpoints refresh atomically, persist auth, keep the last valid data on failure and residential sessions rotate',async t=>{
  const svc=await app(t);let nodes='127.0.0.1:12301\n127.0.0.1:12302',requests=0;
  const server=http.createServer((req,res)=>{requests++;if(req.headers['x-key']!=='example'){res.writeHead(401).end();return;}res.end(nodes);});
  const port=await listen(server);t.after(()=>close(server));
  const id=await svc.dispatch('saveExitSource',{name:'Metered',kind:'traffic',feed:{url:'http://127.0.0.1:'+port,method:'GET',headerName:'X-Key',headerValue:'example',scheme:'socks5',username:'acct',password:'pass',interval:1}});
  const current=()=>svc.vault.data.landings.find(l=>l.id===id);
  assert.equal(current().endpoints.length,2);assert.equal(current().endpoints[0].username,'acct');assert.equal(requests,1);
  nodes='127.0.0.1:12303';current().lastAttempt=Date.now()-61000;await svc.landingSources.refreshDue(new AbortController().signal);
  assert.equal(current().port,12303);nodes='bad';await assert.rejects(svc.dispatch('refreshExitSource',{id}));assert.equal(current().port,12303);
  const sticky=await svc.dispatch('saveExitSource',{name:'Residential',kind:'residential',scheme:'http',server:'gateway.test',port:8000,username:'acct',password:'pass',region:'US',sessionMode:'sticky',duration:15});
  const gateway=()=>svc.vault.data.landings.find(l=>l.id===sticky);const before=gateway().username;assert.match(before,/-sid-.*-t-15/);
  await svc.dispatch('refreshExitSource',{id:sticky});assert.notEqual(gateway().username,before);
  const rotating=await svc.dispatch('saveExitSource',{name:'Rotating',kind:'residential',scheme:'socks5',server:'gateway.test',port:8000,username:'acct',password:'pass',region:'DE',sessionMode:'rotating'});
  assert.equal(svc.vault.data.landings.find(l=>l.id===rotating).username,'acct-region-DE');
  const ordinary=await svc.dispatch('saveExitSource',{name:'As issued',kind:'residential',scheme:'https',server:'gateway.test',port:443,username:'provider-format',password:'pass',sessionMode:'provider'});
  assert.equal(svc.vault.data.landings.find(l=>l.id===ordinary).username,'provider-format');
});

test('custom, system and inherited DNS resolve to the actual compiled configuration',async t=>{
  const svc=await app(t);await svc.addRaw(config([node('a',12111)],{dns:{nameserver:['9.9.9.9'],'nameserver-policy':{'+.example.com':'9.9.9.9'}}}));
  const dns=async()=>YAML.parse(compileConfig(await effectiveConfig(svc.vault.data),svc.vault.data.settings,svc.vault.data.chain,{port:0,controllerPort:0,secret:'test'})).dns;
  await svc.dispatch('setResolver',{mode:'custom',servers:['https://dns.alidns.com/dns-query','1.1.1.1']});assert.deepEqual((await dns()).nameserver,['https://dns.alidns.com/dns-query','1.1.1.1']);
  await assert.rejects(svc.dispatch('setResolver',{mode:'custom',servers:['bad value']}));assert.equal((await dns())['nameserver-policy'],undefined);
  await svc.dispatch('setResolver',{mode:'system'});assert.deepEqual((await dns())['proxy-server-nameserver'],['system']);
  await svc.dispatch('setResolver',{mode:'subscription'});assert.deepEqual((await dns()).nameserver,['9.9.9.9']);
});
