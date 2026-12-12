import {productRequest,productConfig,proxyNodes} from '../electron/lib/proxy-products.mjs';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import YAML from 'yaml';
export const resources=path.resolve(import.meta.dirname,'..','resources');
export async function temp(){return fs.mkdtemp(path.join(os.tmpdir(),'wz-clash-test-'));}
export const codec={encrypt:s=>Buffer.from(s),decrypt:b=>b.toString()};
export async function listen(server){await new Promise(r=>server.listen(0,'127.0.0.1',r));return server.address().port;}
export async function close(server){server.closeAllConnections?.();await new Promise(r=>server.close(r));}
export const settings={port:17899,mode:'rule',tun:false,systemProxy:false};
export function config(nodes=[{name:'入口',type:'http',server:'127.0.0.1',port:12345}],extras={}){return YAML.stringify({proxies:nodes,'proxy-groups':[{name:'节点选择',type:'select',proxies:nodes.map(p=>p.name)}],rules:['MATCH,节点选择'],...extras});}
export function proxyAdapter(){let snapshot={ProxyEnable:{exists:true,value:0,kind:'DWord'},ProxyServer:{exists:false,value:null,kind:null},ProxyOverride:{exists:false,value:null,kind:null},AutoConfigURL:{exists:false,value:null,kind:null}};return async(action,payload)=>{if(action==='read')return structuredClone(snapshot);if(action==='apply'){snapshot={ProxyEnable:{exists:true,value:1,kind:'DWord'},ProxyServer:{exists:true,value:payload.endpoint,kind:'String'},ProxyOverride:{exists:true,value:'<local>;localhost;127.*;[::1]',kind:'String'},AutoConfigURL:{exists:false,value:null,kind:null}};return{changed:true};}if(action==='restore'){const owned=snapshot.ProxyServer.value===payload.endpoint;if(owned)snapshot=structuredClone(payload.before);return{changed:owned};}if(action==='admin')return{admin:false};};}
export async function httpProxy(targetMap={}){
  let hits=0;const sockets=new Set();
  const server=http.createServer((req,res)=>{res.writeHead(405);res.end();});
  server.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));});
  server.on('connect',(req,client,head)=>{
    hits++;const parsed=new URL(`http://${req.url}`);const host=targetMap[parsed.hostname]??parsed.hostname;
    const dest=net.connect(Number(parsed.port)||80,host,()=>{client.write('HTTP/1.1 200 Connection established\r\n\r\n');if(head.length)dest.write(head);client.pipe(dest);dest.pipe(client);});
    sockets.add(dest);dest.on('close',()=>sockets.delete(dest));dest.on('error',()=>client.destroy());client.on('error',()=>dest.destroy());client.on('close',()=>dest.destroy());
  });
  const port=await listen(server);
  return{port,get hits(){return hits;},async close(){for(const s of sockets)s.destroy();await close(server);}};
}
export function proxyGet(port,url){return new Promise((resolve,reject)=>{const req=http.get({host:'127.0.0.1',port,path:url,headers:{Host:new URL(url).host}},res=>{let body='';res.on('data',d=>body+=d);res.on('end',()=>resolve({status:res.statusCode,body}));});req.setTimeout(10000,()=>req.destroy(new Error('proxy timeout')));req.on('error',reject);});}
export async function authSocksProxy(targetMap={}){
  const sockets=new Set();let hits=0,rejected=0;
  const server=net.createServer(client=>{
    sockets.add(client);client.on('close',()=>sockets.delete(client));client.on('error',()=>{});
    let buffer=Buffer.alloc(0),stage='greeting';
    const receive=data=>{
      buffer=Buffer.concat([buffer,data]);
      if(stage==='greeting'){
        if(buffer.length<2||buffer.length<2+buffer[1])return;
        if(buffer[0]!==5){client.destroy();return;}
        buffer=buffer.subarray(2+buffer[1]);client.write(Buffer.from([5,2]));stage='auth';
      }
      if(stage==='auth'){
        if(buffer.length<2||buffer.length<3+buffer[1])return;
        const usernameLength=buffer[1],passwordLength=buffer[2+usernameLength];
        if(buffer.length<3+usernameLength+passwordLength)return;
        const username=buffer.subarray(2,2+usernameLength).toString(),password=buffer.subarray(3+usernameLength,3+usernameLength+passwordLength).toString();
        buffer=buffer.subarray(3+usernameLength+passwordLength);
        if(username!=='fixture-user'||password!=='fixture-secret'){rejected++;client.end(Buffer.from([1,1]));return;}
        client.write(Buffer.from([1,0]));stage='connect';
      }
      if(stage==='connect'){
        if(buffer.length<5)return;
        let host,offset;
        if(buffer[3]===3){if(buffer.length<7+buffer[4])return;host=buffer.subarray(5,5+buffer[4]).toString();offset=5+buffer[4];}
        else if(buffer[3]===1){if(buffer.length<10)return;host=[...buffer.subarray(4,8)].join('.');offset=8;}
        else{client.destroy();return;}
        const port=buffer.readUInt16BE(offset),head=buffer.subarray(offset+2);hits++;stage='relay';
        client.pause();client.removeListener('data',receive);
        const outgoing=net.connect(port,targetMap[host]??host,()=>{
          client.write(Buffer.from([5,0,0,1,127,0,0,1,0,0]));if(head.length)outgoing.write(head);client.pipe(outgoing);outgoing.pipe(client);client.resume();
        });
        sockets.add(outgoing);outgoing.on('close',()=>sockets.delete(outgoing));outgoing.on('error',()=>client.destroy());client.on('close',()=>outgoing.destroy());
      }
    };
    client.on('data',receive);
  });
  const port=await listen(server);
  return {port,get hits(){return hits;},get rejected(){return rejected;},async close(){for(const socket of sockets)socket.destroy();await close(server);}};
}

export function seedProfile(service,{raw,name}){
  return service.addRaw(raw,{name});
}

export async function seedProduct(service,payload){
  const feed=payload.entry==='api'?productRequest(payload,{extract:true}):undefined;
  const nodes=feed?await service.proxyProducts.extract(feed):proxyNodes(payload.text,payload.scheme);
  return service.addRaw(productConfig(nodes),{name:payload.name,source:'isp',proxyProduct:{kind:payload.kind,portNode:nodes[0].name,feed}});
}
