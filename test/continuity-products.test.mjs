import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import {WZService} from '../electron/lib/service.mjs';
import {candidateName,fallbackName} from '../electron/lib/fallback-routes.mjs';
import {proxyNodes,residentialNode} from '../electron/lib/proxy-products.mjs';
import {seedProfile,seedProduct,temp,resources,codec,config,listen,close,proxyGet,httpProxy,authSocksProxy} from './helpers.mjs';

const noSystemChanges=async action=>{
  if(action==='read')return {};
  throw new Error(`Unexpected system action: ${action}`);
};
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check,timeout=22000) {
  const end=Date.now()+timeout;
  while(Date.now()<end) {if(await check())return;await pause(110);}
  assert.fail('Expected state did not arrive');
}
const node=(name,port)=>({name,type:'http',server:'127.0.0.1',port});

test('a remote provider exposes its nodes before connect and a selected node can dial the landing', {timeout:30000}, async t=>{
  const root=await temp();
  const upstream=await httpProxy({'wz-catalog.test':'127.0.0.1'});
  const landing=await authSocksProxy({'wz-catalog.test':'127.0.0.1'});
  const origin=http.createServer((req,res)=>res.end(req.url==='/provider'
    ?JSON.stringify({proxies:[node('节点 [A]+',upstream.port),node('节点 B',1)]})
    :'catalog chain reached'));
  const port=await listen(origin);
  const app=new WZService({root,resources,codec,adapter:noSystemChanges});
  t.after(async()=>{await app.close();await close(origin);await upstream.close();await landing.close();await fs.rm(root,{recursive:true,force:true});});
  await app.init();
  const raw=config([node('固定节点',1)],{'proxy-providers':{remote:{type:'http',url:`http://127.0.0.1:${port}/provider`,path:'./fixture.yaml'}}});
  const id=await seedProfile(app,{raw});
  assert.deepEqual(app.routeCatalog().pendingProviders,['remote']);
  const catalog=await app.dispatch('loadFallbackCatalog',{profileId:id,keepPreview:false});
  assert.deepEqual(catalog.nodes.filter(p=>p.provider==='remote').map(p=>p.name).sort(),['节点 B','节点 [A]+'].sort());
  assert.equal(app.runtime.status.phase,'stopped');
  assert.equal(app.previewRuntime,null);
  await app.dispatch('saveLanding',{name:'落地',type:'socks5',server:'127.0.0.1',port:landing.port,username:'fixture-user',password:'fixture-secret'});
  const [saved]=app.vault.data.landings;
  await app.dispatch('configureChain',{upstream:'节点 [A]+',upstreamProvider:'remote',enabled:true,landingIds:[saved.id]});
  await app.dispatch('connect');
  const {proxies}=await app.runtime.api('/proxies');
  assert.deepEqual(proxies['WZ 落地前置'].all,['节点 [A]+']);
  assert.equal((await proxyGet(app.runtime.status.port,`http://wz-catalog.test:${port}/check`)).body,'catalog chain reached');
  assert.ok(upstream.hits>0&&landing.hits>0);
});

async function switchableProxy(upstream) {
  const sockets=new Set();
  let enabled=true,hits=0;
  const server=net.createServer(client=>{
    if(!enabled){client.destroy();return;}
    hits++;
    const target=net.connect(upstream.port,'127.0.0.1');
    sockets.add(client);
    client.pipe(target).pipe(client);
    client.on('error',()=>target.destroy());client.on('close',()=>{sockets.delete(client);target.destroy();});
    target.on('error',()=>client.destroy());target.on('close',()=>client.destroy());
  });
  const port=await listen(server);
  return {port,get hits(){return hits;},enable(value){enabled=value;if(!value)for(const socket of sockets)socket.destroy();},async close(){this.enable(false);await close(server);}};
}

test('real Mihomo uses first, provider-backed second, then third, and returns to a recovered primary', {timeout:100000},async()=>{
  const root=await temp(),origin=http.createServer((_req,res)=>res.writeHead(204).end()),port=await listen(origin);
  const upstream=await httpProxy({'wz-fallback.test':'127.0.0.1'});
  const first=await switchableProxy(upstream),second=await switchableProxy(upstream),third=await switchableProxy(upstream);
  const service=new WZService({root,resources,codec,adapter:noSystemChanges});
  const url=`http://wz-fallback.test:${port}/health`;
  try {
    await service.init();
    await service.command('settings',{testUrl:url,testTimeout:1000});
    const id=await service.addRaw(config([node('Primary',first.port),node('Third',third.port)],{'proxy-providers':{pool:{type:'inline',payload:[node('Second (ISP pool)',second.port)],'health-check':{enable:false}}}}));
    await service.dispatch('saveFallbackRoute',{profileId:id,name:'Fixture order',target:'@match',nodes:[{name:'Primary'},{name:'Second (ISP pool)',provider:'pool'},{name:'Third'}]});
    const route=service.active().fallbackRoutes[0],routePath='/proxies/'+encodeURIComponent(fallbackName(route));
    await service.dispatch('connect');
    const child=service.runtime.child;
    const current=async()=> (await service.runtime.api(routePath)).now;
    const main=service.runtime.status.port;
    assert.equal(await current(),'Primary');
    assert.equal((await proxyGet(main,url)).status,204);
    const secondHits=second.hits;
    first.enable(false);
    await until(async()=>await current()===candidateName(route,route.nodes[1],1));
    assert.equal((await proxyGet(main,url)).status,204);
    assert.ok(second.hits>secondHits);
    second.enable(false);
    await until(async()=>await current()==='Third');
    assert.equal((await proxyGet(main,url)).status,204);
    assert.equal(service.runtime.child,child);
    await service.dispatch('settings',{mode:'global'});
    assert.equal((await service.runtime.api('/proxies/GLOBAL')).now,fallbackName(route));
    first.enable(true);
    await until(async()=>await current()==='Primary');
    assert.equal((await proxyGet(main,url)).status,204);
  } finally {
    await service.close();await first.close();await second.close();await third.close();await upstream.close();await close(origin);
    await fs.rm(root,{recursive:true,force:true});
  }
});

test('outbound recovery keeps the listener alive, and a core exit reconnects on the same port', {timeout:40000},async()=>{
  const root=await temp(),origin=http.createServer((_req,res)=>res.writeHead(204).end()),port=await listen(origin);
  const upstream=await httpProxy({'wz-continuity.test':'127.0.0.1'}),relay=await switchableProxy(upstream);
  const service=new WZService({root,resources,codec,adapter:noSystemChanges,connectionHealth:{monitor:true,checkInterval:200,retryIntervals:[400]}});
  const url=`http://wz-continuity.test:${port}/health`;
  service.runtime.connectivityURLs=()=>[url];
  try {
    await service.init();await service.command('settings',{testUrl:url});
    await service.addRaw(config([node('Connection fixture',relay.port)]));
    await service.dispatch('connect');
    const child=service.runtime.child,entry=service.runtime.status.port;
    await until(()=>service.runtime.status.network==='online');
    relay.enable(false);
    await until(()=>service.runtime.status.network==='failed');
    assert.equal(service.runtime.child,child);
    relay.enable(true);
    await until(()=>service.runtime.status.network==='online');
    assert.equal(service.runtime.child,child);
    child.kill();
    await until(()=>service.runtime.status.phase==='running'&&service.runtime.child!==child);
    assert.equal(service.runtime.status.port,entry);
    assert.equal((await proxyGet(entry,url)).status,204);
    service.runtime.child.kill();
    await until(()=>service.lifecycle.state.phase==='waiting');
    await service.dispatch('disconnect');
    await pause(1000);
    assert.equal(service.runtime.status.phase,'stopped');
    assert.equal(service.lifecycle.state.phase,'idle');
  } finally {
    await service.close();await relay.close();await upstream.close();await close(origin);await fs.rm(root,{recursive:true,force:true});
  }
});

test('ISP text, clipboard, structured API and CLiproxy session formats validate without disclosing credentials',()=>{
  assert.deepEqual(proxyNodes('IP:端口,用户名,密码,地区\r\n203.0.113.7:443,fixture-user,fixture-password,US','socks5')[0],{name:'203.0.113.7:443',type:'socks5',server:'203.0.113.7',port:443,username:'fixture-user',password:'fixture-password'});
  assert.equal(proxyNodes('https://account:pass%3Aword@proxy.test:443','socks5')[0].password,'pass:word');
  assert.equal(proxyNodes('[2001:db8::1]:443','socks5')[0].server,'2001:db8::1');
  assert.equal(proxyNodes('{"code":0,"data":{"list":[{"ip":"192.0.2.8","port":80,"protocol":"http"}]}}','socks5')[0].type,'http');
  assert.throws(()=>proxyNodes('{"code":404,"data":["192.0.2.8:80"]}','socks5'),/业务错误/);
  assert.throws(()=>proxyNodes('203.0.113.7:443:fixture-secret:','socks5'),error=>!error.message.includes('fixture-secret'));
  const draft={host:'gateway.fixture.test',port:11000,account:'proxy-user',password:'proxy-pass',region:'US',state:'Louisiana',mode:'sticky',duration:15};
  const first=residentialNode(draft),next=residentialNode(first.session);
  assert.match(first.nodes[0].username,/^proxy-user-region-US-st-Louisiana-sid-[a-f0-9]+-t-15$/);
  assert.notEqual(first.nodes[0].username,next.nodes[0].username);
  assert.equal(residentialNode({...draft,mode:'rotating'}).nodes[0].username,'proxy-user-region-US-st-Louisiana');
});

test('API extraction keeps working ISP listener on error, swaps endpoints and supports SERP POST', {timeout:55000},async()=>{
  const root=await temp(),origin=http.createServer((_req,res)=>res.end('ISP_OK')),port=await listen(origin);
  const upstream=await httpProxy({'wz-isp.test':'127.0.0.1'}),isp=await authSocksProxy({'wz-isp.test':'127.0.0.1'});
  const isp2=await authSocksProxy({'wz-isp.test':'127.0.0.1'});
  const reservation=net.createServer(),local=await listen(reservation);await close(reservation);
  let responsePort=isp.port,broken=false,apiCalls=0;
  const imageBytes=Buffer.from([137,80,78,71,13,10,26,10,0,255]);
  const api=http.createServer((req,res)=>{
    apiCalls++;
    if(req.url==='/image'){res.writeHead(200,{'content-type':'image/png'}).end(imageBytes);return;}
    if(req.url==='/serp') {
      let body='';req.setEncoding('utf8');req.on('data',chunk=>{body+=chunk;});
      req.on('end',()=>res.writeHead(201,{'content-type':'application/json'}).end(JSON.stringify({body,authorized:req.headers.authorization==='Bearer fixture-api-key'})));
      return;
    }
    if(broken){res.writeHead(503).end();return;}
    res.end(JSON.stringify({code:0,data:[{ip:'127.0.0.1',port:responsePort,username:'fixture-user',password:'fixture-secret'}]}));
  });
  const apiPort=await listen(api),base=`http://127.0.0.1:${apiPort}`;
  const service=new WZService({root,resources,codec,adapter:noSystemChanges});
  const url=`http://wz-isp.test:${port}/verify`;
  try {
    await service.init();
    const profile=await service.addRaw(config([node('Normal subscription',upstream.port)]));
    await service.dispatch('connect');
    const id=await seedProduct(service,{entry:'api',name:'Fixture Short ISP',kind:'short-isp',scheme:'socks5',url:base+'/extract?key=fixture-key'});
    await service.dispatch('setProxyProductPort',{id,node:`127.0.0.1:${isp.port}`,port:local});
    assert.equal(service.active().id,profile);
    assert.equal((await proxyGet(local,url)).body,'ISP_OK');
    assert.ok(isp.hits>0);
    assert.equal((await proxyGet(service.runtime.status.port,url)).body,'ISP_OK');
    assert.ok(upstream.hits>0);
    broken=true;
    await assert.rejects(service.dispatch('refreshProxyProduct',{id}),/HTTP 503/);
    assert.equal((await proxyGet(local,url)).body,'ISP_OK');
    assert.ok(service.state().proxyProducts[0].error);
    broken=false;responsePort=isp2.port;
    await service.dispatch('refreshProxyProduct',{id});
    assert.equal(service.state().proxyProducts[0].error,'');
    assert.equal((await proxyGet(local,url)).body,'ISP_OK');
    assert.ok(isp2.hits>0);
    const before=JSON.stringify(service.state());
    assert.ok(!before.includes('fixture-key')&&!before.includes('fixture-secret'));
    await service.dispatch('setProxyProductRouting',{id,node:`127.0.0.1:${isp2.port}`,enabled:true});
    const {routeTarget}=service.state().proxyProducts[0];
    await service.dispatch('saveRule',{type:'DOMAIN',value:'wz-isp.test',target:routeTarget});
    const priorIsp=isp2.hits;
    assert.equal((await proxyGet(service.runtime.status.port,url)).body,'ISP_OK');
    assert.ok(isp2.hits>priorIsp);
    await service.dispatch('setProxyProductRouting',{id,enabled:false});
    assert.equal(service.vault.data.customRules[0].enabled,false);
    await service.dispatch('saveProxyProductLanding',{id,node:`127.0.0.1:${isp2.port}`});
    assert.equal(service.vault.data.landings[0].port,isp2.port);
    const serp=await service.dispatch('callProxyApi',{url:base+'/serp',method:'POST',headerName:'Authorization',headerValue:'Bearer fixture-api-key',body:'{"q":"fixture"}'});
    assert.equal(serp.status,201);assert.deepEqual(JSON.parse(serp.text),{body:'{"q":"fixture"}',authorized:true});
    const binary=await service.dispatch('callProxyApi',{url:base+'/image'});
    assert.equal(binary.contentType,'image/png');assert.equal(binary.text,undefined);
    assert.deepEqual(service.proxyProducts.lastResponse.data,imageBytes);
    assert.equal(apiCalls,5);
  } finally {
    await service.close();await upstream.close();await isp.close();await isp2.close();await close(origin);await close(api);await fs.rm(root,{recursive:true,force:true});
  }
});
