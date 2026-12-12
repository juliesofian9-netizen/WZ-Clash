import fs from 'node:fs/promises';
import { restoreLeaseSafely, systemProxy } from './lib/sysproxy.mjs';
import {platform} from './lib/platform.mjs';
import {NativeServiceClient} from './lib/service-client.mjs';
let armed; let cleaning = false;
async function cleanup() {
  if (cleaning) return;
  cleaning = true;
  if (armed) {
    try { if(armed.manageProxy!==false){
      const lease = JSON.parse(await fs.readFile(armed.journal, 'utf8'));
      if(!armed.sessionId||(lease.sessionId===armed.sessionId&&lease.ownerPid===armed.ownerPid)){
        const adapter=armed.proxyTestId?(action,payload)=>systemProxy(action,payload,{testId:armed.proxyTestId}):systemProxy;
        await restoreLeaseSafely(lease,adapter);
        await fs.rm(armed.journal, { force: true });
      }
    }} catch {}
    const client=armed.service?new NativeServiceClient(armed.service.root,armed.service.resources):null;
    if(client)client.session=armed.service.session;
    if(armed.tun){
      const {port,secret}=armed.tun;
      const body={tun:{enable:false}};
      try{
        if(client)await client.api('/configs','PATCH',body,secret,2500);
        else await fetch(`http://127.0.0.1:${port}/configs`,{method:'PATCH',body:JSON.stringify(body),headers:{Authorization:`Bearer ${secret}`,'Content-Type':'application/json'},signal:AbortSignal.timeout(2500)});
      }catch{}
    }
    try { if(client)await client.stop();else if(armed.coreIdentity)await platform('kill-owned',armed.coreIdentity);else if(armed.corePid)process.kill(armed.corePid); } catch {}
    await fs.rm(armed.runtimeFile, { force: true }).catch(() => {});
  }
  process.exit(0);
}
process.on('message', async message => {
  if (message.type === 'arm') {
    if(process.versions.electron){
      if(armed||message.ownerPid!==process.ppid||message.proxyTestId)process.exit(22);
      const parent=await platform('identity',{pid:process.ppid}).catch(()=>null);
      if(!parent||parent.executable?.toLowerCase()!==process.execPath.toLowerCase())process.exit(22);
    }
    armed = message; process.send?.({ type: 'ready' });
  }
  if (message.type === 'disarm') { armed = null; process.disconnect(); process.exit(0); }
});
process.on('disconnect', cleanup);
process.on('SIGTERM', cleanup);
process.on('uncaughtException', cleanup);
