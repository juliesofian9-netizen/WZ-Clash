import {app,dialog} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {verifyRelease} from './lib/integrity.mjs';
import metadata from '../package.json' with {type:'json'};

const guardian=process.argv.includes('--wz-guardian');
const validate=process.argv.includes('--verify-installation');
if(guardian||validate){
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-background-networking');
}
if(app.isPackaged){
  for(const name of ['remote-debugging-port','remote-debugging-pipe','inspect','inspect-brk'])app.commandLine.removeSwitch(name);
  try{
    const cert=fs.readFileSync(new URL('../assets/wz-clash-signing.cer',import.meta.url));
    await verifyRelease(process.platform==='win32'?path.dirname(process.execPath):process.resourcesPath,cert,metadata.version,process.platform);
  }catch{
    if(!guardian&&!validate)dialog.showErrorBox('WZ Clash 文件校验失败','应用或内核文件缺失、被更改或不属于当前版本。请使用原安装包重新安装。已保留本地配置。');
    app.exit(21);
    process.exit(21);
  }
}
if(validate){
  // Smoke-test the signed watchdog's IPC without opening a profile, starting a core
  // or requesting a Windows proxy lease. Run from a separate, non-live directory.
  app.whenReady().then(async()=>{
    const {Runtime}=await import('./lib/runtime.mjs');
    const runtime=new Runtime({root:path.join(app.getPath('temp'),'WZ-check-'+process.pid),
      resources:path.join(process.resourcesPath,'core'),adapter:async()=>{throw Error('Read-only self check')},
      log(){},changed(){}});
    await runtime.armGuardian(null,false);
    const guardian=runtime.guardian;runtime.guardian=null;
    const ended=new Promise(resolve=>guardian.once('exit',code=>resolve(code)));
    guardian.send({type:'disarm'});
    const exitCode=await Promise.race([ended,new Promise(r=>setTimeout(()=>r(23),6000))]);
    app.exit(exitCode===0?0:23);
  }).catch(()=>app.exit(23));
}else if(guardian){
  if(!process.connected||typeof process.send!=='function')app.exit(22);
  else await import('./guardian.mjs');
}else{
  await import('./main.mjs');
}
