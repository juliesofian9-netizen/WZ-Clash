import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {ProxyLease,systemProxy,restoreLeaseSafely} from '../electron/lib/sysproxy.mjs';
import net from 'node:net';
import {randomUUID} from 'node:crypto';
import {temp,proxyAdapter} from './helpers.mjs';

test('Windows recovery restores a partial WZ application and preserves a later proxy owner',{skip:process.platform!=='win32',timeout:40000},async()=>{
  const live=await systemProxy('read'),testId=randomUUID();
  const adapter=(action,payload)=>systemProxy(action,payload,{testId});
  const key='HKCU\\Software\\WZ Clash\\TestProxy\\'+testId;
  const put=(name,type,value)=>promisify(execFile)('reg.exe',['add',key,'/v',name,'/t',type,'/d',value,'/f'],{windowsHide:true});
  const root=await temp(),lease=new ProxyLease(path.join(root,'lease.json'),adapter);
  try{
    await adapter('read');
    await put('ProxyEnable','REG_DWORD','1');
    await put('ProxyServer','REG_SZ','original.example:8080');
    await put('AutoConfigURL','REG_SZ','https://original.example/config.pac');
    await put('ProxyOverride','REG_SZ','<local>;original.example');
    const before=await adapter('read');
    const partial={before,sessionId:randomUUID(),endpoint:'127.0.0.1:17899'};
    await put('WZClashLease','REG_SZ',partial.sessionId);
    await put('ProxyServer','REG_SZ',partial.endpoint);
    assert.equal((await restoreLeaseSafely(partial,adapter)).changed,true);
    assert.deepEqual(await adapter('read'),before);
    await lease.acquire(17899);
    await lease.release();
    assert.deepEqual(await adapter('read'),before);
    await lease.acquire(17899);
    await put('ProxyServer','REG_SZ','next-owner.example:9090');
    await put('ProxyOverride','REG_SZ','next-owner.example');
    await lease.release();
    const now=await adapter('read');
    assert.equal(now.ProxyEnable.value,1);
    assert.equal(now.ProxyServer.value,'next-owner.example:9090');
    assert.equal(now.ProxyOverride.value,'next-owner.example');
    assert.equal(now.WZClashLease.exists,false);
    assert.deepEqual(await systemProxy('read'),live);
  }finally{await lease.release();await adapter('clear-test');await fs.rm(root,{recursive:true,force:true});}
});

test('a transient restore error is retried before declaring the proxy restored',async()=>{
  let attempts=0;
  const result=await restoreLeaseSafely({endpoint:'127.0.0.1:17899',before:{}},async()=>{
    if(++attempts===1)throw new Error('temporary error');
    return {changed:true};
  });
  assert.equal(attempts,2);
  assert.equal(result.changed,true);
});
test('restoring a closed previous loopback proxy disables it instead of leaving a dead route',async()=>{
  const server=net.createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;await new Promise(r=>server.close(r));
  let restored;
  const lease={endpoint:'127.0.0.1:7899',before:{ProxyEnable:{exists:true,value:1,kind:'DWord'},ProxyServer:{exists:true,value:`127.0.0.1:${port}`,kind:'String'},AutoConfigURL:{exists:false}}};
  const result=await restoreLeaseSafely(lease,async(_action,payload)=>{restored=payload;return{changed:true};});assert.equal(restored.before.ProxyEnable.value,0);assert.equal(result.disabledDeadProxy,true);
  assert.equal((await restoreLeaseSafely(lease,async()=>({changed:false}))).disabledDeadProxy,false);
});
test('an original stale endpoint equal to the new core is not restored to that dying core',async()=>{
  const server=net.createServer(socket=>socket.destroy());await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
  try{
    let restored;const lease={endpoint:`127.0.0.1:${port}`,ownsEndpoint:true,before:{ProxyEnable:{exists:true,value:1,kind:'DWord'},ProxyServer:{exists:true,value:`127.0.0.1:${port}`,kind:'String'},AutoConfigURL:{exists:false}}};
    await restoreLeaseSafely(lease,async(_action,payload)=>{restored=payload;return{changed:true};});assert.equal(restored.before.ProxyEnable.value,0);
    lease.ownsEndpoint=false;await restoreLeaseSafely(lease,async(_action,payload)=>{restored=payload;return{changed:true};});assert.equal(restored.before.ProxyEnable.value,1);
  }finally{await new Promise(r=>server.close(r));}
});
test('proxy lease journal restores original settings and supports startup recovery',async()=>{
  const root=await temp(),adapter=proxyAdapter(),journal=path.join(root,'lease.json');
  try{const before=await adapter('read');const lease=new ProxyLease(journal,adapter);await lease.acquire(7899);assert.equal((await adapter('read')).ProxyServer.value,'127.0.0.1:7899');const fresh=new ProxyLease(journal,adapter);assert.equal(await fresh.recover(),true);assert.deepEqual(await adapter('read'),before);await assert.rejects(fs.access(journal));}finally{await fs.rm(root,{recursive:true,force:true});}
});
test('Windows proxy script applies and restores an isolated registry key without changing live networking',{skip:process.platform!=='win32',timeout:40000},async()=>{
  const liveBefore=await systemProxy('read'),testId=randomUUID(),adapter=(action,payload)=>systemProxy(action,payload,{testId});
  const before=await adapter('read'),root=await temp(),lease=new ProxyLease(path.join(root,'lease.json'),adapter);
  try{
    await lease.acquire(17899);assert.equal((await adapter('read')).ProxyServer.value,'127.0.0.1:17899');
    await lease.release();assert.deepEqual(await adapter('read'),before);
    assert.deepEqual(await systemProxy('read'),liveBefore);
  }finally{await lease.release();await adapter('clear-test');await fs.rm(root,{recursive:true,force:true});}
});
test('guardian restores isolated Windows proxy and terminates its owned child after parent crash',{skip:process.platform!=='win32',timeout:40000},async()=>{
  const liveBefore=await systemProxy('read'),testId=randomUUID(),adapter=(action,payload)=>systemProxy(action,payload,{testId}),before=await adapter('read');
  const root=await temp();let child;let receipt;
  try{
    child=spawn(process.execPath,[fileURLToPath(new URL('./crash-child.mjs',import.meta.url)),root,'17899',testId],{windowsHide:true,stdio:['ignore','pipe','pipe']});
    receipt=await new Promise((resolve,reject)=>{let out='';const timer=setTimeout(()=>reject(new Error('crash fixture timeout')),12000);child.stdout.on('data',d=>{out+=d.toString();if(out.includes('\n')){clearTimeout(timer);resolve(JSON.parse(out.trim()));}});child.on('error',reject);});
    child.kill();await new Promise(resolve=>child.once('exit',resolve));
    const deadline=Date.now()+18000;let journalExists=true;
    while(Date.now()<deadline){journalExists=await fs.access(path.join(root,'lease.json')).then(()=>true,()=>false);if(!journalExists)break;await new Promise(r=>setTimeout(r,200));}
    assert.equal(journalExists,false,'guardian must remove completed recovery journal');
    assert.deepEqual(await adapter('read'),before);
    assert.deepEqual(await systemProxy('read'),liveBefore);
    assert.throws(()=>process.kill(receipt.corePid,0));await assert.rejects(fs.access(path.join(root,'runtime.yaml')));
  }finally{
    child?.kill();if(receipt){for(const pid of [receipt.corePid,receipt.guardianPid])try{process.kill(pid);}catch{}}
    await new ProxyLease(path.join(root,'lease.json'),adapter).recover().catch(()=>{});await adapter('clear-test');await fs.rm(root,{recursive:true,force:true});
  }
});
test('PAC apply and restore use only a disposable registry key',{skip:process.platform!=='win32',timeout:40000},async()=>{
  const live=await systemProxy('read'),testId=randomUUID(),adapter=(action,payload)=>systemProxy(action,payload,{testId});
  const root=await temp(),before=await adapter('read'),lease=new ProxyLease(path.join(root,'lease.json'),adapter);
  try{
    await lease.acquire(17899,{pacURL:'http://127.0.0.1:17898/pac/fixture.pac'});
    const current=await adapter('read');assert.equal(current.ProxyEnable.value,0);assert.equal(current.AutoConfigURL.value,'http://127.0.0.1:17898/pac/fixture.pac');
    await lease.release();assert.deepEqual(await adapter('read'),before);assert.deepEqual(await systemProxy('read'),live);
  }finally{await lease.release();await adapter('clear-test');await fs.rm(root,{recursive:true,force:true});}
});
