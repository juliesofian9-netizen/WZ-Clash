import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {checkExternal} from './integrity.mjs';
import path from 'node:path';
import {unixIdentity} from './unix.mjs';
const script=fileURLToPath(new URL('../platform.ps1',import.meta.url)).replace(/app\.asar([\\/])/,'app.asar.unpacked$1');
export function platform(action,payload={},timeout=15000){
  if(process.platform!=='win32')return unixIdentity(action,payload);
  checkExternal(script);
  return new Promise((resolve,reject)=>{
    const child=spawn(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,action],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    let text='';const timer=setTimeout(()=>{child.kill();reject(new Error('Windows 操作超时'));},timeout);
    child.stdout.on('data',d=>text+=d.toString('utf8'));child.stderr.on('data',()=>{});
    child.once('error',e=>{clearTimeout(timer);reject(e);});
    child.once('close',code=>{clearTimeout(timer);if(code)return reject(new Error('Windows 操作未能完成，请检查权限或系统状态'));try{resolve(JSON.parse(text.trim()));}catch{reject(new Error('Windows 返回无效结果'));}});
    child.stdin.end(JSON.stringify(payload));
  });
}
let identityPromise;
export const identity=()=>identityPromise??=platform('identity',{pid:process.pid});
