import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import YAML from 'yaml';
import {WZService} from '../electron/lib/service.mjs';
import {compileConfig,providerAssets} from '../electron/lib/config.mjs';
import {temp,resources,codec,config,settings,proxyAdapter,httpProxy,listen,close,proxyGet} from './helpers.mjs';

test('DNS choices from an existing subscription survive compilation',()=>{
  const dns={'enhanced-mode':'redir-host','fake-ip-range':'198.19.0.1/16','default-nameserver':['119.29.29.29'],nameserver:['https://dns.alidns.com/dns-query']};
  const result=YAML.parse(compileConfig(config(undefined,{dns}),settings,{enabled:false},{port:7899,controllerPort:19099,secret:'x'}));
  for(const [key,value]of Object.entries(dns))assert.deepEqual(result.dns[key],value);
  assert.equal(result.dns.listen,'127.0.0.1:0');
});
test('cold startup fetches DNS-dependent rules through a bootstrap core and keeps referenced cache',{timeout:45000},async()=>{
  const root=await temp();const upstream=await httpProxy({'wz-provider.test':'127.0.0.1','wz-content.test':'127.0.0.1'});
  let assetHits=0;
  const assetServer=http.createServer((_req,res)=>{assetHits++;res.end('payload:\n  - +.wz-content.test\n');});const assetPort=await listen(assetServer);
  const content=http.createServer((_req,res)=>res.end('COLD_RULES_READY'));const contentPort=await listen(content);
  const service=new WZService({root,resources,codec,adapter:proxyAdapter()});
  const raw=config([{name:'入口',type:'http',server:'127.0.0.1',port:upstream.port}],{'rule-providers':{domains:{type:'http',url:`http://wz-provider.test:${assetPort}/rules`,path:'./old/rules.yaml',behavior:'domain',interval:86400}},dns:{enable:true,'fake-ip-filter':['rule-set:domains'],'nameserver-policy':{'rule-set:domains':'223.5.5.5'}},rules:['RULE-SET,domains,节点选择','MATCH,节点选择']});
  try{
    await service.init();await service.addRaw(raw,{name:'cold'});await service.command('settings',{systemProxy:false});await service.command('connect');
    assert.equal(service.runtime.status.phase,'running');assert.ok(assetHits>0);
    assert.equal((await proxyGet(service.runtime.status.port,`http://wz-content.test:${contentPort}/`)).body,'COLD_RULES_READY');
    await service.command('disconnect');const asset=providerAssets(raw)[0],cache=path.resolve(service.runtime.dir,asset.relativePath);await fs.access(cache);
    const old=new Date(Date.now()-10*86400000);await fs.utimes(cache,old,old);const abandoned=path.join(path.dirname(cache),'abandoned.yaml');await fs.writeFile(abandoned,'old');await fs.utimes(abandoned,old,old);
    await service.clean();await fs.access(cache);await assert.rejects(fs.access(abandoned));
    await close(assetServer);await service.command('connect');
    assert.equal((await proxyGet(service.runtime.status.port,`http://wz-content.test:${contentPort}/offline`)).body,'COLD_RULES_READY');
  }catch(e){console.error('Cold-start core diagnostics:',service.logs.slice(-20).map(l=>l.text));throw e;}
  finally{await service.close();await upstream.close();await close(assetServer);await close(content);await fs.rm(root,{recursive:true,force:true});}
});
test('cancelling rule bootstrap stops startup and leaves system proxy unchanged',{timeout:15000},async()=>{
  const root=await temp();let received;const ready=new Promise(r=>received=r);
  const server=http.createServer((_req,res)=>{res.writeHead(200);res.write('partial');received();});const port=await listen(server);
  const adapter=proxyAdapter(),before=await adapter('read'),service=new WZService({root,resources,codec,adapter});
  try{
    await service.init();await service.addRaw(config(undefined,{'rule-providers':{slow:{type:'http',url:`http://127.0.0.1:${port}/rules`,behavior:'domain'}},rules:['RULE-SET,slow,节点选择','MATCH,节点选择']}));
    const starting=service.enqueue(()=>service.command('connect'));const rejected=assert.rejects(starting,e=>e.code==='WZ_CANCELLED');await ready;assert.equal(service.runtime.status.phase,'starting');
    service.cancelPendingDownloads();service.runtime.cancelStarting();await rejected;assert.equal(service.runtime.status.phase,'stopped');assert.deepEqual(await adapter('read'),before);
  }finally{await service.close();await close(server);await fs.rm(root,{recursive:true,force:true});}
});
