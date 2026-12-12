import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import { atomicWrite } from './storage.mjs';
import net from 'node:net';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {setTimeout as pause} from 'node:timers/promises';
import {platform} from './platform.mjs';
import {checkExternal} from './integrity.mjs';
import path from 'node:path';
import {unixProxy} from './unix.mjs';

const script = fileURLToPath(new URL('../sysproxy.ps1', import.meta.url)).replace(/app\.asar([\\/])/,'app.asar.unpacked$1');
export function systemProxy(action, payload, {testId} = {}) {
  if(process.platform==='linux'||process.platform==='darwin')return unixProxy(action,payload);
  checkExternal(script);
  if (process.platform !== 'win32') return Promise.reject(new Error('此版本仅支持 Windows'));
  if(testId!==undefined&&!/^[a-f0-9-]{36}$/i.test(testId))return Promise.reject(new Error('代理测试隔离标识无效'));
  if(action==='clear-test'&&!testId)return Promise.reject(new Error('清理测试代理必须指定隔离标识'));
  return new Promise((resolve, reject) => {
    const args=['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,action];
    if(testId)args.push('-TestId',testId);
    const child = spawn(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'), args, { windowsHide: true, stdio: ['pipe','pipe','pipe'] });
    let out = ''; let error = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('Windows 代理设置响应超时')); }, 15000);
    child.stdout.setEncoding('utf8').on('data', d => out += d);
    child.stderr.on('data', d => error += d);
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code) return reject(new Error('Windows 代理设置失败，请稍后重试或检查系统权限'));
      try { resolve(JSON.parse(out.replace(/^\uFEFF/, '').trim())); } catch { reject(new Error('Windows 代理设置返回无效结果')); }
    });
    child.stdin.end(payload ? JSON.stringify(payload) : '');
  });
}

async function liveLoopback(host,port){
  return new Promise(resolve=>{
    const socket=net.connect({host,port});let done=false;
    const finish=value=>{if(done)return;done=true;clearTimeout(timer);socket.destroy();resolve(value);};
    const timer=setTimeout(()=>finish(false),400);
    socket.once('connect',()=>finish(true));socket.once('error',()=>finish(false));
  });
}

export async function restoreLeaseSafely(lease,adapter=systemProxy){
  const before=structuredClone(lease.before);let disabledDeadProxy=false;
  if(before.ProxyEnable?.value===1&&!String(before.AutoConfigURL?.value??'').trim()&&typeof before.ProxyServer?.value==='string'){
    const parts=before.ProxyServer.value.split(';').map(part=>part.includes('=')?part.slice(part.indexOf('=')+1):part).filter(Boolean);
    const endpoints=parts.map(value=>{
      const match=value.trim().match(/^(localhost|127(?:\.\d{1,3}){3}|\[::1\]):(\d+)$/i);
      if(!match||+match[2]<1||+match[2]>65535)return null;
      return {host:match[1].replace(/[\[\]]/g,'').toLowerCase(),port:+match[2]};
    });
    if(endpoints.length&&endpoints.every(Boolean)){
      const targets=endpoints.flatMap(p=>p.host==='localhost'?[{host:'127.0.0.1',port:p.port},{host:'::1',port:p.port}]:[p]);
      const live=await Promise.all(targets.map(p=>lease.ownsEndpoint&&`${p.host}:${p.port}`===lease.endpoint?false:liveLoopback(p.host,p.port)));
      if(!live.some(Boolean)){before.ProxyEnable={exists:true,value:0,kind:'DWord'};disabledDeadProxy=true;}
    }
  }
  for(let attempt=0;;attempt++){
    try{
      const result=await adapter('restore',{...lease,before,original:lease.before});
      return {...result,disabledDeadProxy:disabledDeadProxy&&!!result.changed};
    }catch(error){
      if(attempt===1)throw error;
      await pause(150);
    }
  }
}

export class ProxyLease {
  constructor(journal, adapter = systemProxy) { this.journal = journal; this.adapter = adapter; this.lease = null;this.sessionId=randomUUID(); }
  async recover() {
    let lease;
    try { lease = JSON.parse(await fs.readFile(this.journal, 'utf8')); } catch(e) { if(e.code === 'ENOENT') return false; throw e; }
    if(lease.ownerPid&&lease.ownerStartedAt){const live=await platform('identity',{pid:lease.ownerPid}).then(p=>p.startedAt===lease.ownerStartedAt,()=>false);if(live)return false;}
    if (lease.endpoint && lease.before) {
      const result = await restoreLeaseSafely(lease,this.adapter);
      await fs.rm(this.journal, { force: true });
      return result.changed;
    }
    throw new Error('系统代理恢复记录损坏，请在设置中检查系统代理');
  }
  async acquire(port,{ownsEndpoint=false,pacURL,bypass,ownerStartedAt,expectedProxy}={}) {
    const before = await this.adapter('read');
    if(expectedProxy&&!isDeepStrictEqual(expectedProxy,before))throw new Error('系统代理已由其他程序更改');
    const lease = { before, endpoint: `127.0.0.1:${port}`, ownerPid: process.pid,ownerStartedAt, created: Date.now(),sessionId:this.sessionId,ownsEndpoint,pacURL,bypass };
    await atomicWrite(this.journal, JSON.stringify(lease));
    this.lease = lease;
    try { await this.adapter('apply', lease); }
    catch(e) { await this.release(); throw e; }
  }
  async release() {
    if (!this.lease) return;
    const result=await restoreLeaseSafely(this.lease,this.adapter);
    await fs.rm(this.journal, { force: true });
    this.lease = null;
    return result;
  }
}

export async function recoverProxyLeases(root,adapter=systemProxy){
  let recovered=false;
  const files=[pathForLegacy(root),...(await fs.readdir(root+'/recovery').catch(()=>[])).filter(name=>/^[a-f\d-]+\.json$/.test(name)).map(name=>root+'/recovery/'+name)];
  for(const file of files)recovered=await new ProxyLease(file,adapter).recover()||recovered;
  return recovered;
}
const pathForLegacy=root=>root+'/proxy-lease.json';
