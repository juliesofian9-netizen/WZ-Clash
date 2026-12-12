import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {gzipSync} from 'node:zlib';
import {downloadText} from '../electron/lib/net.mjs';
import {parseConfig} from '../electron/lib/config.mjs';
import {listen,close} from './helpers.mjs';

test('exhausted-subscription placeholder nodes cannot replace usable configuration',()=>{
  assert.throws(()=>parseConfig(JSON.stringify({proxies:[{name:'流量已用尽',type:'http',server:'127.0.0.1',port:1},{name:'请续费',type:'http',server:'127.0.0.1',port:1}]})),/没有可连接节点/);
  assert.throws(()=>parseConfig(JSON.stringify({proxies:Array.from({length:10},(_,i)=>({name:i?'订阅通知 '+i:'⚠️ 流量已用尽',type:'http',server:'127.0.0.1',port:i+1}))})),/没有可连接节点/);
  assert.equal(parseConfig(JSON.stringify({proxies:[{name:'本机代理',type:'socks5',server:'127.0.0.1',port:1080}]})).proxies.length,1);
});
test('invalid redirect returns a recoverable error instead of crashing the process',async()=>{
  const server=http.createServer((_req,res)=>{res.writeHead(302,{location:'http://[invalid'});res.end();});const port=await listen(server);
  try{await assert.rejects(downloadText(`http://127.0.0.1:${port}/`),/无效的重定向/);}finally{await close(server);}
});
test('server compression is decoded and inflated size is limited',async()=>{
  const server=http.createServer((_req,res)=>{res.setHeader('content-encoding','gzip');res.end(gzipSync('a'.repeat(1000)));});const port=await listen(server);
  try{assert.equal((await downloadText(`http://127.0.0.1:${port}/`)).text.length,1000);await assert.rejects(downloadText(`http://127.0.0.1:${port}/`,{maxBytes:200}),/超过大小限制/);}finally{await close(server);}
});
test('aborting a stalled response terminates it immediately with cancellation status',async()=>{
  let received;const ready=new Promise(r=>received=r);
  const server=http.createServer((_req,res)=>{res.writeHead(200);res.write('partial');received();});const port=await listen(server);
  try{
    const controller=new AbortController();const pending=downloadText(`http://127.0.0.1:${port}/`,{signal:controller.signal});
    const rejection=assert.rejects(pending,e=>e.code==='WZ_CANCELLED');await ready;const now=Date.now();controller.abort();await rejection;assert.ok(Date.now()-now<1500);
  }finally{await close(server);}
});
test('redirects share one total download deadline',async()=>{
  const server=http.createServer((req,res)=>{setTimeout(()=>{if(res.destroyed)return;if(req.url==='/final')res.end('ok');else{res.writeHead(302,{location:req.url==='/'?'/second':'/final'});res.end();}},60);});const port=await listen(server);
  try{const now=Date.now();await assert.rejects(downloadText(`http://127.0.0.1:${port}/`,{timeout:100}),/超时/);assert.ok(Date.now()-now<400);}finally{await close(server);}
});
