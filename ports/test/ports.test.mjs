import assert from 'node:assert/strict';
import test from 'node:test';
import {MobileService,mobileConfig} from '../mobile/service.mjs';
import {makeUnixProxy} from '../../electron/lib/unix.mjs';
import {createHash} from '../mobile/compat.mjs';
import {createHash as nodeHash} from 'node:crypto';

const yaml=JSON.stringify({
  proxies:[{name:'节点 A',type:'http',server:'127.0.0.1',port:19009,password:'sample-only'},{name:'节点 B',type:'socks5',server:'127.0.0.1',port:1088}],
  'proxy-groups':[{name:'GLOBAL',type:'select',proxies:['DIRECT','节点 A']}],rules:['MATCH,GLOBAL']});
const create=async()=>{
  let store='',body=yaml,deny=false;
  const trace=[];
  let live=false,config;
  const call=async(action,args={})=>{
    trace.push([action,args.preview]);
    if(action==='load')return store;
    if(action==='ports')return {port:args.port||18977,controllerPort:28534};
    if(action==='save'){store=args.text;return true}
    if(action==='validate'){if(deny)throw Error('bad profile');return true}
    if(action==='start'){
      config=JSON.parse(args.config);
      if(!args.preview)live=true;
      return true;
    }
    if(action==='stop'){if(!args.preview)live=false;return true}
    if(action==='status')return live;
    if(action==='http'&&args.local){
      const text=args.url.endsWith('/configs')?{'mixed-port':config['mixed-port'],tun:{enable:live}}:{delay:9};
      return {status:200,text:JSON.stringify(text)};
    }
    if(action==='http')return {status:200,text:body,headers:{'subscription-userinfo':'download=2048; total=4096'}};
    throw Error('unsupported');
  };
  const svc=new MobileService(call,'android');await svc.init();
  return {svc,call,trace,setBody:b=>body=b,deny:()=>deny=true};
};
const add=(svc,name='a')=>svc.dispatch('importURL',{url:'https://'+name+'.example.com/path?token=private-value'});
test('two suppliers, rebase a chosen node when switching primary, encrypted transport projection',async()=>{
  const {svc,call}=await create();await add(svc);await add(svc,'b');
  const [a,b]=svc.state().profiles;
  await svc.dispatch('selectSources',{ids:[a.id,b.id]});
  const nodes=svc.state().fallbackCatalog.nodes;assert.equal(nodes.length,4);
  await svc.dispatch('selectFront',{mode:'priority',members:[nodes[0],nodes[3]]});
  await svc.dispatch('selectSources',{ids:[b.id]});
  assert.equal(svc.state().frontChoice.members[0].name,'节点 B');
  assert.equal(svc.state().profiles[0].usage.download,2048);
  const other=new MobileService(call,'ios');await other.init();
  assert.equal(other.state().activeId,b.id);
  assert.doesNotMatch(JSON.stringify(other.state()),/private-value|sample-only/);
});
test('mobile global selects subscription exit and excludes it from automatic fronts',async()=>{
  const {svc}=await create();await add(svc);
  const id=await svc.dispatch('saveExitSource',{kind:'subscription',subscription:{profileId:svc.state().activeId,name:'节点 B'},name:'落地'});
  await svc.dispatch('selectExitPool',{strategy:'priority',ids:[id],enabled:true});
  await svc.dispatch('connectionMode',{mode:'global'});
  const d=svc.vault.data,c=JSON.parse(mobileConfig(d,svc.session(d)).config);
  assert.deepEqual(c['proxy-groups'].find(g=>g.name==='GLOBAL').proxies,['WZ 落地出口']);
  assert.deepEqual(c['proxy-groups'].find(g=>g.name==='WZ 订阅自动选择').proxies,['节点 A']);
  assert.equal(c.proxies.at(-1)['dialer-proxy'],'WZ 订阅自动选择');
  await assert.rejects(svc.dispatch('selectFront',{mode:'node',name:'节点 B'}));
  await assert.rejects(svc.dispatch('deleteProfile',{id:d.activeId}));
});
test('rollback rejects HTML, malformed YAML and a core rejection without changing a valid subscription',async()=>{
  const t=await create();await add(t.svc);
  const id=t.svc.state().activeId;
  for(const value of ['<html>','proxies: [']){
    t.setBody(value);await assert.rejects(t.svc.dispatch('refresh',{id}));
    assert.equal(t.svc.vault.data.profiles[0].raw,yaml);
  }
  t.setBody(yaml.replace('节点 B','节点 C'));t.deny();
  await assert.rejects(t.svc.dispatch('refresh',{id}));
  assert.equal(t.svc.vault.data.profiles[0].raw,yaml);
});
test('preview before activation, node tests leave live VPN intact, disconnect removes active session',async()=>{
  const {svc,trace}=await create();await add(svc);
  await svc.dispatch('connect');
  assert.equal(svc.state().runtime.network,'online');
  assert.deepEqual(trace.filter(([action])=>action==='start'||action==='stop'),[['start',true],['stop',true],['start',false]]);
  await svc.dispatch('measureNodes');
  assert.equal(svc.state().nodeChecks.completed,2);
  assert.equal(svc.state().runtime.phase,'running');
  await svc.dispatch('disconnect');
  assert.equal(svc.vault.data.session,undefined);
});
test('custom DNS, loopback-only port, fixed and rotating exits, no credential echo',async()=>{
  const {svc}=await create();await add(svc);
  await svc.dispatch('settings',{port:8912});
  await svc.dispatch('setResolver',{mode:'custom',servers:['1.1.1.1']});
  const ids=await Promise.all(['static','residential'].map(kind=>svc.dispatch('saveExitSource',{kind,name:kind,scheme:'http',server:'example.org',port:9988,username:'QA',password:'sample-secret',region:'US',sessionMode:'sticky'})));
  await svc.dispatch('selectExitPool',{ids,enabled:true,strategy:'auto'});
  const d=svc.vault.data,c=JSON.parse(mobileConfig(d,svc.session(d)).config);
  assert.deepEqual(c.dns.nameserver,['1.1.1.1']);assert.equal(c['mixed-port'],8912);
  assert.equal(c['bind-address'],'127.0.0.1');assert.equal(c['allow-lan'],false);
  assert.equal(c['proxy-groups'][0].type,'url-test');
  assert.doesNotMatch(JSON.stringify(svc.state()),/sample-secret/);
  await assert.rejects(svc.dispatch('settings',{port:22}));
});
test('web and node digests agree on unicode provider names',()=>{
  const value='节点 · test-123';
  assert.equal(createHash('sha256').update(value).digest('hex'),nodeHash('sha256').update(value).digest('hex'));
});
test('failed preflight schedules a cancellable retry without requesting VPN access',async()=>{
  const {svc,call,trace}=await create();await add(svc);
  svc.call=async(name,args)=>{
    if(name==='http'&&args.url.includes('/delay?'))throw Error('offline');
    return call(name,args);
  };
  await svc.dispatch('connect');
  assert.equal(svc.state().reconnect.phase,'waiting');
  assert.ok(svc.state().reconnect.retryAt>Date.now());
  assert.ok(!trace.some(([action,preview])=>action==='start'&&!preview));
  await assert.rejects(svc.dispatch('selectSources',{ids:[]}));
  await svc.dispatch('disconnect');
  assert.equal(svc.state().reconnect.phase,'idle');
});
test('declining VPN access never causes a second authorization attempt',async()=>{
  const {svc,call}=await create();await add(svc);
  svc.call=async(name,args)=>{
    if(name==='start'&&!args.preview)throw Error('denied');
    return call(name,args);
  };
  await assert.rejects(svc.dispatch('connect'),/denied/);
  assert.equal(svc.state().reconnect.phase,'idle');
  assert.equal(svc.state().runtime.phase,'stopped');
});
test('GNOME adapter restores its endpoints but preserves another owner and unrelated keys',async()=>{
  const keys={mode:"'none'",'.httpuse-authentication':'false'};
  for(const kind of ['.http','.https','.socks'])Object.assign(keys,{[kind+'host']:"''",[kind+'port']:'0'});
  const adapter=makeUnixProxy('linux',async(_g,method,schema,k,v)=>{
    const key=schema.slice('org.gnome.system.proxy'.length)+k;
    if(method==='get')return keys[key];
    keys[key]=key==='mode'?"'"+v+"'":v;
  });
  const orig=structuredClone(keys),lease={before:await adapter('read'),endpoint:'127.0.0.1:7811',sessionId:'t'};
  await adapter('apply',lease);
  assert.equal((await adapter('read')).WZClashLease.value,'t');
  await adapter('restore',lease);assert.deepEqual(keys,orig);
  await adapter('apply',lease);keys['.httpsport']='8888';
  await adapter('restore',lease);assert.equal(keys['.httpsport'],'8888');assert.equal(keys.mode,"'manual'");
});
test('macOS adapter restores the original network service, declines authenticated proxies',async()=>{
  const db={};let auth=false;
  for(const k of ['webproxy','securewebproxy','socksfirewallproxy'])db[k]={host:'previous.test',port:9911,on:true};
  const adapter=makeUnixProxy('darwin',async(cmd,op,service,host,port)=>{
    if(cmd.endsWith('/route'))return 'interface: en0';
    if(op==='-listnetworkserviceorder')return '(1) Wi-Fi\n(Hardware Port: Wi-Fi, Device: en0)';
    assert.equal(service,'Wi-Fi');
    if(op==='-getautoproxyurl'||op==='-getproxyautodiscovery')return 'Enabled: No';
    const item=db[op.slice(4).replace(/state$/,'')];
    if(op.startsWith('-get'))return 'Enabled: '+(item.on?'Yes':'No')+'\nServer: '+item.host+'\nPort: '+item.port+'\nAuthenticated Proxy Enabled: '+(+auth);
    if(op.endsWith('state'))item.on=host==='on';else Object.assign(item,{on:true,host,port:+port});
  });
  const orig=structuredClone(db),lease={before:await adapter('read'),endpoint:'127.0.0.1:8900',sessionId:'m'};
  await adapter('apply',lease);
  assert.equal((await adapter('read')).ProxyServer.value,lease.endpoint);
  await adapter('restore',lease);assert.deepEqual(db,orig);
  auth=true;await assert.rejects(adapter('apply',{...lease,before:await adapter('read')}));
  assert.deepEqual(db,orig);
});
