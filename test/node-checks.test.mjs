import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {WZService} from '../electron/lib/service.mjs';
import {rendererCommand} from '../electron/lib/renderer-commands.mjs';
import {config,temp,resources,codec,listen,close,httpProxy,proxyGet} from './helpers.mjs';

async function fixture(t){
 const root=await temp(),app=new WZService({root,resources,codec,adapter:async a=>{if(a==='read')return{};throw Error('Unexpected host operation')}});
 const target=http.createServer((q,r)=>r.writeHead(204).end()),port=await listen(target);
 const up=await httpProxy({'wz-speed.test':'127.0.0.1'}),node=name=>({name,type:'http',server:'127.0.0.1',port:up.port});
 const url='http://wz-speed.test:'+port+'/health';
 await app.init();clearInterval(app.scheduler);
 await app.command('settings',{testUrl:url,testTimeout:1200,port:0,systemProxy:false});
 t.after(async()=>{await app.close();await up.close();await close(target);await fs.rm(root,{recursive:true,force:true,maxRetries:5});});
 return {s:app,node,up,url};
}
test('independent batch measures before selection, distinguishes timeout and updates without changing a running core', {timeout:35000},async t=>{
 const {s,node,url}=await fixture(t);
 const stuck=http.createServer(),sockets=new Set();stuck.on('connect',()=>{});stuck.on('connection',c=>{sockets.add(c);c.on('error',()=>{});});
 const slowPort=await listen(stuck);t.after(async()=>{for(const c of sockets)c.destroy();await close(stuck)});
 const items=[node('直通'),{...node('超时'),port:slowPort},{...node('失败'),port:1}];
 const id=await s.addRaw(config(items),{name:'A'});
 const raw=s.active().raw;
 const pre=await rendererCommand(s,'measureNodes');
 assert.equal(pre.completed,3);assert.equal(s.runtime.status.phase,'stopped');
 const rows=s.workspaceState().nodeChecks.rows;
 assert.ok(rows['["","直通"]'].delay>0);assert.equal(rows['["","超时"]'].state,'timeout');assert.equal(rows['["","失败"]'].state,'failed');
 assert.equal(s.active().raw,raw);assert.equal(s.active().id,id);assert.equal(s.vault.data.frontChoice,undefined);
 await s.dispatch('selectFront',{mode:'node',name:'直通'});await s.dispatch('connect');
 const pid=s.runtime.child.pid;
 await rendererCommand(s,'measureNodes',{only:'["","直通"]'});
 assert.equal(s.runtime.child.pid,pid);assert.equal((await proxyGet(s.runtime.status.port,url)).status,204);
 assert.equal(s.vault.data.frontChoice.name,'直通');assert.equal(s.nodeChecks.runtime,null);
 assert.deepEqual((await fs.readdir(path.join(s.root,'temp'))).filter(n=>n.startsWith('node-check-')),[]);
});
test('provider-only nodes can be measured from an unchecked supplier without a live lease', {timeout:30000},async t=>{
 const {s,node}=await fixture(t);
 const a=await s.addRaw(config([node('primary')]),{name:'A'});
 const feed=http.createServer((req,res)=>res.end(JSON.stringify({proxies:[node('remote')]}))),p=await listen(feed);
 t.after(()=>close(feed));
 const b=await s.addRaw(JSON.stringify({'proxy-providers':{P:{type:'http',url:'http://127.0.0.1:'+p+'/nodes'}},'proxy-groups':[{name:'all',type:'select',use:['P']}],rules:['MATCH,all']}),{name:'B'});
 await rendererCommand(s,'measureNodes',{profileId:b});
 assert.equal(s.workspaceState().nodeChecks.rows['["P","remote"]'].state,'ok');
 assert.equal((await rendererCommand(s,'exitCatalog',{profileId:b})).nodes[0].name,'remote');
 assert.deepEqual(s.workspaceState().selectedProfileIds,[a]);assert.equal(s.runtime.status.phase,'stopped');
});
test('cancel stops a slow batch promptly and prevents late results', {timeout:20000},async t=>{
 const {s,node}=await fixture(t);
 const items=Array.from({length:12},(_,i)=>node('node-'+i));
 await s.addRaw(config(items));
 const work=rendererCommand(s,'measureNodes');
 const stopped=assert.rejects(work,e=>e.code==='WZ_CANCELLED');
 while(!s.nodeChecks.controller)await sleep(10);
 await rendererCommand(s,'cancelNodeChecks');await stopped;
 assert.equal(s.nodeChecks.last.stage,'cancelled');assert.equal(s.nodeChecks.runtime,null);assert.equal(s.runtime.status.phase,'stopped');
});
test('updating selected subscriptions picks up new nodes and preserves the previous list on errors',async t=>{
 const {s,node}=await fixture(t);let bad=false;
 const origin=http.createServer((_q,r)=>bad?r.writeHead(503).end():r.end(config([node('new')]))),port=await listen(origin);
 t.after(()=>close(origin));
 await s.addRaw(config([node('old')]),{url:'http://127.0.0.1:'+port+'/list'});
 assert.equal((await rendererCommand(s,'updateNodes')).updated,1);
 assert.equal(s.workspaceState().fallbackCatalog.nodes[0].name,'new');bad=true;
 assert.equal((await rendererCommand(s,'updateNodes')).failures,1);
 assert.equal(s.workspaceState().fallbackCatalog.nodes[0].name,'new');
});
