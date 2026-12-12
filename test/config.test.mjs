import test from 'node:test';
import assert from 'node:assert/strict';
import YAML from 'yaml';
import {parseConfig,compileConfig,subscriptionInfo,subscriptionURL} from '../electron/lib/config.mjs';
import {config,settings} from './helpers.mjs';
import {Runtime} from '../electron/lib/runtime.mjs';

test('a subscription can customize GLOBAL while duplicate names and reserved outbound nodes remain invalid',async()=>{
  const node={name:'front',type:'http',server:'127.0.0.1',port:11081};
  const global={name:'GLOBAL',type:'select','default-selected':'Group',proxies:['Group','DIRECT']};
  const group={name:'Group',type:'select',proxies:['front']};
  const raw=config([node],{'proxy-groups':[global,group],rules:['MATCH,Group']});
  assert.deepEqual(parseConfig(raw)['proxy-groups'][0],global);
  assert.throws(()=>parseConfig(config([{...node,name:'GLOBAL'}])));
  assert.throws(()=>parseConfig(config([node],{'proxy-groups':[global,global]})));
  const opts={...settings,mode:'global'},ports={port:17899,controllerPort:19099,secret:'fixture'};
  const off={enabled:false},on={enabled:true,upstream:'front',landing:{type:'socks5',server:'127.0.0.1',port:11082}};
  assert.deepEqual(YAML.parse(compileConfig(raw,opts,off,ports))['proxy-groups'][0],global);
  const compiled=YAML.parse(compileConfig(raw,opts,on,ports)),explicit=compiled['proxy-groups'].find(g=>g.name==='GLOBAL');
  assert.deepEqual(explicit.proxies,[...global.proxies,'WZ 落地出口']);
  const calls=[],runtime={api:async(...args)=>calls.push(args)},policies={GLOBAL:{type:'Selector',all:explicit.proxies}};
  await Runtime.prototype.selectGlobal.call(runtime,raw,opts,off,policies,{});
  assert.equal(calls.length,0);
  await Runtime.prototype.selectGlobal.call(runtime,raw,opts,on,policies,{});
  assert.deepEqual(calls.pop(),['/proxies/GLOBAL','PUT',{name:'WZ 落地出口'}]);
  const auto=config([node],{'proxy-groups':[{name:'GLOBAL',type:'url-test',proxies:['front']}]});
  assert.deepEqual(YAML.parse(compileConfig(auto,opts,on,ports))['proxy-groups'].find(g=>g.name==='GLOBAL'),{name:'GLOBAL',type:'select',proxies:['WZ 落地出口']});
});
test('YAML rejects empty, HTML, malformed, duplicate names and missing nodes',()=>{
  for(const input of ['','<html>login</html>','proxies: [','port: 7890',config([{name:'DIRECT',type:'http',server:'test',port:80}])])assert.throws(()=>parseConfig(input));
  assert.equal(parseConfig(config()).proxies.length,1);
});
test('compiled configs confine listeners and provider cache paths',()=>{
  const raw=config(undefined,{'external-controller':'0.0.0.0:1',secret:'remote-secret','allow-lan':true,port:9090,listeners:[{type:'http',port:9999}],'rule-providers':{r:{type:'http',url:'https://example.com/rule.yaml',behavior:'domain',path:'../../outside.yaml'}}});
  const c=YAML.parse(compileConfig(raw,{...settings,allowLan:true,bindAddress:'0.0.0.0',lanUsername:'legacy',lanPassword:'fixture'},{enabled:false},{port:17899,controllerPort:19099,secret:'local-secret'}));
  assert.equal(c['bind-address'],'127.0.0.1');assert.equal(c['allow-lan'],false);assert.equal(c['external-controller'],'127.0.0.1:19099');assert.equal(c.secret,'local-secret');assert.equal(c.port,undefined);assert.equal(c.listeners,undefined);
  assert.match(c['rule-providers'].r.path,/^\.\/providers\/rule-[\da-f]+\.yaml$/);
  assert.throws(()=>compileConfig(config(undefined,{'proxy-providers':{x:{type:'file',path:'C:/secret'}}}),settings,{enabled:false},{}));
});
test('landing chain uses dialer-proxy and routes through the selected upstream',()=>{
  const chain={enabled:true,upstream:'节点选择',routeAll:true,landing:{type:'socks5',server:'proxy.example',port:1080,username:'user',password:'secret'}};
  const c=YAML.parse(compileConfig(config(),settings,chain,{port:7899,controllerPort:19099,secret:'x'}));
  assert.equal(c.proxies.at(-1)['dialer-proxy'],'节点选择');assert.equal(c.proxies.at(-1).password,'secret');assert.equal(c.rules.at(-1),'MATCH,WZ 落地出口');
  assert.throws(()=>compileConfig(config(),settings,{...chain,upstream:'missing'},{}));
  const direct=YAML.parse(compileConfig(config(),{...settings,mode:'direct'},{...chain,upstream:'missing'},{}));
  assert.equal(direct.mode,'direct');assert.equal(direct.proxies.length,1);
});
test('subscription metadata and install links preserve tokens without emitting them',()=>{
  const h=new Headers({'subscription-userinfo':'upload=2; download=3; total=100; expire=2000000000','profile-update-interval':'12','content-disposition':"attachment; filename*=UTF-8''%E6%B5%8B%E8%AF%95.yaml"});
  assert.deepEqual(subscriptionInfo(h),{usage:{upload:2,download:3,total:100,expire:2000000000},name:'测试',intervalHours:12});
  assert.equal(subscriptionURL('clash://install-config?url='+encodeURIComponent('https://example.com/sub?token=secret&flag=meta')),'https://example.com/sub?token=secret&flag=meta');
  assert.throws(()=>subscriptionURL('file:///C:/secrets'));assert.throws(()=>subscriptionURL('https://user:pass@example.com'));
});
