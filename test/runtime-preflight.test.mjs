import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import YAML from 'yaml';
import {Runtime} from '../electron/lib/runtime.mjs';
import {probeProxy} from '../electron/lib/net.mjs';
import {resources,settings,config,proxyAdapter,httpProxy,listen,close} from './helpers.mjs';
const temp=async()=>{const base=path.resolve(import.meta.dirname,'..','.test-data');await fs.mkdir(base,{recursive:true});return fs.mkdtemp(path.join(base,'preflight-'));};

test('production runtime requires preflight while isolated adapters are explicitly separate',()=>{
  const common={root:'.',resources,log(){},changed(){}};
  assert.equal(new Runtime(common).verifyBeforeTakeover,true);
  assert.equal(new Runtime({...common,adapter:proxyAdapter()}).verifyBeforeTakeover,false);
  assert.equal(new Runtime({...common,adapter:proxyAdapter(),verifyBeforeTakeover:true}).verifyBeforeTakeover,true);
});

test('failed end-to-end connection check never acquires the proxy lease',{timeout:20000},async()=>{
  const root=await temp(),adapter=proxyAdapter();let applies=0,checks=0;
  const runtime=new Runtime({root,resources,log(){},changed(){},adapter:async(action,payload)=>{if(action==='apply')applies++;return adapter(action,payload);},verifyBeforeTakeover:true,connectionProbe:async()=>{checks++;throw new Error('unreachable fixture');}});
  try{
    await assert.rejects(runtime.start(config(),{...settings,systemProxy:true},{enabled:false}),/未接管系统网络/);
    assert.ok(checks>=2);assert.equal(applies,0);assert.equal(runtime.status.phase,'stopped');assert.equal((await adapter('read')).ProxyEnable.value,0);
  }finally{await runtime.stop();await fs.rm(root,{recursive:true,force:true});}
});

test('real local HTTP forwarding succeeds before a simulated proxy lease can be applied',{timeout:20000},async()=>{
  const root=await temp(),proxy=await httpProxy({'wz-preflight.test':'127.0.0.1'}),server=http.createServer((_req,res)=>{res.writeHead(204);res.end();}),port=await listen(server),adapter=proxyAdapter();let verified=false,applies=0;
  const url='http://wz-preflight.test:'+port+'/204';
  const runtime=new Runtime({root,resources,log(){},changed(){},verifyBeforeTakeover:true,connectionProbe:async(address,target,options)=>{assert.equal(target,url);const result=await probeProxy(address,target,options);verified=true;return result;},adapter:async(action,payload)=>{if(action==='apply'){assert.equal(verified,true);applies++;}return adapter(action,payload);}});
  try{
    await runtime.start(config([{name:'entry',type:'http',server:'127.0.0.1',port:proxy.port}]),{...settings,systemProxy:true,testUrl:url},{enabled:false});
    assert.equal(applies,1);assert.equal(runtime.status.network,'online');assert.equal(runtime.status.phase,'running');assert.ok(proxy.hits>0);
  }finally{await runtime.stop();await proxy.close();await close(server);await fs.rm(root,{recursive:true,force:true});}
});

test('cancelling connection verification aborts promptly and never applies the proxy',{timeout:20000},async()=>{
  const root=await temp(),adapter=proxyAdapter();let started,applies=0;const pending=new Promise(resolve=>started=resolve);
  const runtime=new Runtime({root,resources,log(){},changed(){},verifyBeforeTakeover:true,adapter:async(action,payload)=>{if(action==='apply')applies++;return adapter(action,payload);},connectionProbe:async(_address,_target,{signal})=>{started();return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}));}});
  try{
    const starting=runtime.start(config(),{...settings,systemProxy:true},{enabled:false});const rejected=assert.rejects(starting,error=>error.code==='WZ_CANCELLED');
    await pending;runtime.cancelStarting();await rejected;assert.equal(applies,0);assert.equal(runtime.status.phase,'stopped');
  }finally{await runtime.stop();await fs.rm(root,{recursive:true,force:true});}
});

test('TUN is staged disabled until preflight succeeds, with no real service or route changes',{timeout:20000},async()=>{
  const root=await temp(),adapter=proxyAdapter(),events=[];let stagedTun;
  const native={async available(){return true;},async verifyCore(){},async info(){return{corePath:'fixture.exe'};},async start(bundle){assert.equal(YAML.parse(bundle.yaml).tun.enable,false);events.push('start-without-tun');},async stage(bundle){stagedTun=YAML.parse(bundle.yaml).tun.enable;events.push('stage-tun');return{outcome:'staged',config_path:'fixture.yaml'};},async stop(){events.push('stop');},async api(route,method,body){if(route==='/version')return{version:'fixture'};if(route==='/proxies')return{proxies:{}};if(route==='/configs'&&method==='PATCH'){assert.deepEqual(body,{tun:{enable:false}});events.push('disable-tun');}return null;}};
  const runtime=new Runtime({root,resources,adapter,nativeService:native,verifyBeforeTakeover:true,log(){},changed(){},connectionProbe:async()=>{assert.equal(stagedTun,undefined);events.push('verified');return{status:204,delay:1};}});runtime.armGuardian=async()=>{};
  try{await runtime.start(config(),{...settings,tun:true,serviceMode:'service'},{enabled:false});assert.equal(stagedTun,true);await runtime.stop();assert.deepEqual(events,['start-without-tun','verified','stage-tun','disable-tun','stop']);}
  finally{await runtime.stop();await fs.rm(root,{recursive:true,force:true});}
});

test('a failed reload connection check rejects so the owner can restore its prior configuration',{timeout:20000},async()=>{
  const root=await temp(),adapter=proxyAdapter();let fail=false;
  const raw=config(undefined,{rules:['MATCH,DIRECT']});
  const runtime=new Runtime({root,resources,adapter,verifyBeforeTakeover:true,log(){},changed(){},connectionProbe:async()=>{if(fail)throw new Error('reload route is down');return{status:204,delay:1};}});
  try{
    await runtime.start(raw,{...settings,systemProxy:true},{enabled:false});fail=true;
    await assert.rejects(runtime.reload(raw,{...settings,systemProxy:true},{enabled:false}),/reload route is down/);
    assert.equal(runtime.status.network,'failed');assert.equal(runtime.reloading,false);
  }finally{await runtime.stop();await fs.rm(root,{recursive:true,force:true});}
});

test('a successful direct probe cannot approve a broken rule proxy for Windows takeover',{timeout:20000},async()=>{
  const root=await temp(),adapter=proxyAdapter();
  const origin=http.createServer((_req,res)=>{res.writeHead(204);res.end();});
  const brokenProxy=http.createServer((_req,res)=>res.destroy());
  brokenProxy.on('connect',(_req,socket)=>socket.destroy());
  const port=await listen(origin);
  const brokenPort=await listen(brokenProxy);
  const options={...settings,systemProxy:true,testUrl:`http://127.0.0.1:${port}/204`,testTimeout:1000};
  const raw=config([{name:'broken',type:'http',server:'127.0.0.1',port:brokenPort}],{rules:['IP-CIDR,127.0.0.0/8,DIRECT,no-resolve','MATCH,节点选择']});
  let directStatus;
  const runtime=new Runtime({root,resources,adapter,verifyBeforeTakeover:true,log(){},changed(){},connectionProbe:async(...args)=>{
    const result=await probeProxy(...args);directStatus=result.status;return result;
  }});
  try{
    await assert.rejects(runtime.start(raw,options,{enabled:false}),/未接管系统网络/);
    assert.equal(directStatus,204);
    assert.equal((await adapter('read')).ProxyEnable.value,0);
  }finally{await runtime.stop();await close(origin);await close(brokenProxy);await fs.rm(root,{recursive:true,force:true});}
});

test('an 80-node automatic group checks its route and forwards before acquiring the proxy', {timeout:30000}, async () => {
  const root = await temp();
  const origin = http.createServer((_req, res) => {res.writeHead(204); res.end();});
  const port = await listen(origin);
  const url = 'http://large-group.test:' + port + '/204';
  const upstream = await httpProxy({'large-group.test':'127.0.0.1'});
  const nodes = Array.from({length:80}, (_, i) => ({
    name:'node-' + i, type:'http', server:'127.0.0.1', port:i === 79 ? upstream.port : 1
  }));
  const raw = config(nodes, {'proxy-groups':[
    {name:'main', type:'select', proxies:['automatic']},
    {name:'automatic', type:'url-test', proxies:nodes.map(n => n.name), url, interval:3600}
  ], rules:['MATCH,main']});
  const adapter = proxyAdapter();
  const events = [];
  const runtime = new Runtime({
    root, resources, log(){}, changed(){}, verifyBeforeTakeover:true,
    adapter:async (action, payload) => {
      if (action === 'apply') events.push('lease');
      return adapter(action, payload);
    },
    connectionProbe:async (...args) => {
      const result = await probeProxy(...args);
      events.push('forward');
      return result;
    }
  });
  const api = runtime.api.bind(runtime);
  runtime.api = async (route, ...args) => {
    if (route.includes('/delay?')) events.push('health');
    return api(route, ...args);
  };
  try {
    await runtime.start(raw, {...settings, systemProxy:true, testUrl:url}, {enabled:false});
    assert.ok(events.includes('health'), 'large automatic group skipped its selected-route health check');
    assert.ok(events.indexOf('health') < events.indexOf('forward'));
    assert.ok(events.indexOf('forward') < events.indexOf('lease'));
    assert.equal((await runtime.api('/proxies/automatic')).now, 'node-79');
    assert.ok(upstream.hits > 0);
  } finally {
    await runtime.stop(); await upstream.close(); await close(origin);
    await fs.rm(root, {recursive:true, force:true});
  }
});
