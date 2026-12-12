// Hidden acceptance window; the renderer, preload and service come from the installation.
import {app,BrowserWindow,ipcMain,nativeTheme,safeStorage} from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {smoke} from '../electron/smoke.mjs';
import {proxyAdapter} from '../test/helpers.mjs';
import {verificationTarget} from './verification-target.mjs';
const project=path.resolve(import.meta.dirname,'..');
const {kind,directory,appRoot:asar,resources,version}=await verificationTarget(project,process.argv[2]).catch(error=>{
  console.error(error.message);
  process.exit(1);
});
const evidenceDir=path.join(project,'evidence',kind+'-ui-'+version);
const base=path.join(project,'.test-data');await fs.mkdir(base,{recursive:true});
const parentOwnedRoot=process.env.WZ_VERIFY_UI_DATA_DIR;
const root=parentOwnedRoot?path.resolve(parentOwnedRoot):await fs.mkdtemp(path.join(base,'installed-ui-'));
if(!root.startsWith(base+path.sep))throw new Error('Unexpected acceptance data directory');
if(parentOwnedRoot)await fs.mkdir(root);
app.setPath('userData',root);app.disableHardwareAcceleration();app.commandLine.appendSwitch('disable-background-networking');
app.on('window-all-closed',()=>{});
const {WZService}=await import(pathToFileURL(path.join(asar,'electron','lib','service.mjs')).href);
async function run(){
console.log('Hidden acceptance runtime ready');
let service,win;let code=1;
const deadline=setTimeout(()=>{console.error('Hidden acceptance exceeded 120 seconds');service?.cancelPendingDownloads();win?.destroy();app.exit(1);},120000);
deadline.unref();
try{
  if(!await safeStorage.isAsyncEncryptionAvailable())throw new Error('DPAPI unavailable');
  service=new WZService({root,resources,version,codec:{encrypt:text=>safeStorage.encryptStringAsync(text),decrypt:async bytes=>(await safeStorage.decryptStringAsync(bytes)).result},adapter:proxyAdapter()});
  await service.init();
  win=new BrowserWindow({width:980,height:740,minWidth:680,minHeight:540,show:false,title:'WZ installed acceptance',backgroundColor:'#f6f8f8',webPreferences:{preload:path.join(asar,'electron','preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true,offscreen:true,backgroundThrottling:false}});
  const renderer=pathToFileURL(path.join(asar,'dist','index.html')).href;
  const guard=event=>{if(event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame||event.senderFrame.url!==renderer)throw new Error('Unexpected acceptance IPC sender');};
  const result=async fn=>{try{return{ok:true,data:await fn()};}catch(error){return{ok:false,error:error.message,code:error.code};}};
  const workspace=()=>service.workspaceState?.()??service.state();
  ipcMain.handle('wz:state',event=>{guard(event);return workspace();});
  const {rendererCommand}=await import(pathToFileURL(path.join(asar,'electron','lib','renderer-commands.mjs')).href);
  ipcMain.handle('wz:command',(event,action,payload={})=>{
    guard(event);
    if(typeof service.dispatch==='function')return result(async()=>{
      const data=await rendererCommand(service,action,payload);
      if(action==='settings')nativeTheme.themeSource=service.vault.data.settings.theme;
      return data;
    });
    return result(()=>service.command(action,payload));
  });
  service.on('change',()=>{if(win&&!win.isDestroyed())win.webContents.send('wz:changed',workspace());});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.session.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
  win.webContents.on('console-message',event=>{if(event.level==='error')console.error('Renderer:',event.message);});
  win.webContents.on('render-process-gone',(_event,details)=>console.error('Renderer exited:',details.reason));
  win.webContents.setFrameRate(30);win.webContents.startPainting();
  await win.loadURL(renderer);
  console.log('Loaded renderer:',kind,version,'hidden:',!win.isVisible());
  const report=await smoke({service,win,evidenceDir,reportName:'desktop-smoke.json'});
  Object.assign(report,{kind,version,directory,windowShown:win.isVisible(),loadedFromAsar:kind!=='source',sourcedFromInstalledAsar:kind==='installed'});
  await fs.writeFile(path.join(evidenceDir,'desktop-smoke.json'),JSON.stringify(report,null,2));
  code=report.ok?0:1;
}catch(error){console.error(error.stack);}
finally{
  clearTimeout(deadline);
  await service?.close().catch(error=>console.error(error.message));win?.destroy();
  if(!path.resolve(root).startsWith(base+path.sep))throw new Error('Unexpected acceptance cleanup root');
  if(!parentOwnedRoot)await fs.rm(root,{recursive:true,force:true}).catch(error=>{
    if(!['EBUSY','EPERM','ENOTEMPTY'].includes(error.code))throw error;
    console.log('The temporary profile can be removed after Electron exits');
  });
  app.exit(code);
}
}
app.whenReady().then(run).catch(error=>{console.error(error.stack);app.exit(1);});
