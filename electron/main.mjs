import {app,BrowserWindow,ipcMain,dialog,Menu,Tray,nativeImage,nativeTheme,shell,safeStorage,powerMonitor} from 'electron';
import {rendererCommand} from './lib/renderer-commands.mjs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {WZService} from './lib/service.mjs';
import {redact} from './lib/storage.mjs';
import {recoverProxyLeases} from './lib/sysproxy.mjs';
import {platform} from './lib/platform.mjs';
import {connectionMode} from './lib/settings.mjs';
import manifest from '../package.json' with {type:'json'};
const here=path.dirname(fileURLToPath(import.meta.url));
const project=path.dirname(here);
const testing=!app.isPackaged&&!!(process.env.WZ_SMOKE||process.env.WZ_UI_REVIEW);
const headlessSmoke=testing&&!!process.env.WZ_SMOKE;
const startHidden=headlessSmoke||process.argv.includes('--hidden');
if(testing)app.setPath('userData',path.resolve(project,'.test-data',headlessSmoke?`smoke-${process.pid}`:'ui-review'));
else app.setPath('userData',path.join(app.getPath('appData'),'WZ Clash'));
if(process.platform==='win32')app.setAppUserModelId(testing?'app.wz.clash.test':'app.wz.clash');
let win;let tray;let service;let quitting=false;let stopping=false;let updateTimer;let pendingDeepLink;
let traySignature='';
const devURL=!app.isPackaged&&process.env.WZ_DEV_URL==='http://127.0.0.1:5173'?process.env.WZ_DEV_URL:null;
const rendererURL=new URL('../dist/index.html',import.meta.url).href;
if(process.argv.includes('--recover-only')){app.whenReady().then(()=>recoverProxyLeases(app.getPath('userData'))).then(()=>app.exit(0),()=>app.exit(1));}
else if(!app.requestSingleInstanceLock())app.quit();
else {
  app.on('second-instance',(_event,argv)=>{if(win){win.show();win.focus();}const link=argv.find(x=>x.startsWith('wzclash://'));if(link)sendDeepLink(link);});
  app.on('open-url',(event,url)=>{event.preventDefault();sendDeepLink(url);});
  app.whenReady().then(launch).catch(e=>{if(headlessSmoke)console.error(redact(e.message));else dialog.showErrorBox('WZ Clash 启动失败',redact(e.message));app.exit(1);});
}
function sendDeepLink(url){if(!url.startsWith('wzclash://')||url.length>8192)return;if(win&&!win.webContents.isLoading())win.webContents.send('wz:deepLink',url);else pendingDeepLink=url;}
function validSender(event){const frame=event.senderFrame;return !!win&&event.sender===win.webContents&&frame===win.webContents.mainFrame&&(frame.url===rendererURL||(devURL&&frame.url.startsWith(devURL+'/')));}
function assertSender(event){if(!validSender(event))throw new Error('IPC 请求来源无效');}
async function launch(){
  if(!await safeStorage.isAsyncEncryptionAvailable()||process.platform==='linux'&&safeStorage.getSelectedStorageBackend()==='basic_text')throw new Error('系统本地加密不可用，请检查当前用户的登录环境');
  service=new WZService({root:app.getPath('userData'),resources:app.isPackaged?path.join(process.resourcesPath,'core'):path.join(project,'resources'),codec:{encrypt:text=>safeStorage.encryptStringAsync(text),decrypt:async data=>(await safeStorage.decryptStringAsync(data)).result},adapter:testing?(await import('../test/helpers.mjs')).proxyAdapter():undefined,recovery:app.isPackaged&&process.platform==='win32'?{register:()=>platform('recover-register',{exe:process.execPath}),unregister:()=>platform('recover-unregister')}:undefined,version:app.getVersion()});
  await service.init();
  nativeTheme.themeSource=service.vault.data.settings.theme;
  win=new BrowserWindow({width:980,height:740,minWidth:680,minHeight:540,show:false,title:'WZ Clash',icon:path.join(project,'assets','icon.png'),backgroundColor:nativeTheme.shouldUseDarkColors?'#151827':'#fffefa',titleBarStyle:process.platform==='win32'?'hidden':'default',titleBarOverlay:process.platform==='win32'?{color:nativeTheme.shouldUseDarkColors?'#151827':'#fffefa',symbolColor:nativeTheme.shouldUseDarkColors?'#f3f1fc':'#223549',height:54}:false,webPreferences:{preload:path.join(here,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true,devTools:!app.isPackaged,...(headlessSmoke?{offscreen:true,backgroundThrottling:false}:{})}});
  if(process.platform==='darwin'){
    Menu.setApplicationMenu(Menu.buildFromTemplate([{role:'appMenu'},{role:'editMenu'},{role:'windowMenu'}]));
    app.on('activate',()=>{if(!win.isDestroyed()){win.show();win.focus();}});
  }else Menu.setApplicationMenu(null);
  const syncVisibility=()=>service.lifecycle.setVisible(win.isVisible()&&!win.isMinimized());
  for(const event of ['show','hide','minimize','restore'])win.on(event,syncVisibility);
  win.webContents.setWindowOpenHandler(({url})=>{
    if(!testing&&[manifest.wzSupportSite,...Object.values(manifest.wzIspLinks)].includes(url))void shell.openExternal(url).catch(error=>service.log('warn','打开网站失败：'+error.message));
    return {action:'deny'};
  });
  win.webContents.on('will-navigate',(event,url)=>{if(url!==(devURL?devURL+'/':rendererURL))event.preventDefault();});
  win.webContents.session.setPermissionRequestHandler((_webContents,_permission,callback)=>callback(false));
  win.on('close',event=>{if(!quitting&&service.vault.data.settings.closeToTray&&tray){event.preventDefault();win.hide();}});
  win.on('unresponsive',()=>service.log('warn','界面暂时无响应，核心和代理恢复守护进程继续工作'));
  win.once('ready-to-show',()=>{if(!startHidden)win.show();if(pendingDeepLink){sendDeepLink(pendingDeepLink);pendingDeepLink=null;}});
  ipcMain.handle('wz:state',event=>{assertSender(event);return service.workspaceState();});
  ipcMain.handle('wz:command',async(event,action,payload={})=>{
    assertSender(event);
    return result(async()=>{
      const response=await rendererCommand(service,action,payload);
      if(action==='settings'&&payload.theme){
        nativeTheme.themeSource=service.vault.data.settings.theme;
        updateTitlebar();
      }
      refreshTray();return response;
    });
  });
  service.on('change',()=>{
    if(updateTimer)return;
    updateTimer=setTimeout(()=>{updateTimer=null;if(win&&!win.isDestroyed()&&(headlessSmoke||win.isVisible()&&!win.isMinimized()))win.webContents.send('wz:changed',service.workspaceState());refreshTray();},150);
  });
  const syncWindow=()=>{if(!win.isDestroyed())win.webContents.send('wz:changed',service.workspaceState());};
  win.on('show',syncWindow);
  win.on('restore',syncWindow);
  nativeTheme.on('updated',updateTitlebar);
  powerMonitor.on('suspend',()=>service.lifecycle.suspended());
  powerMonitor.on('resume',()=>void service.enqueue(()=>service.lifecycle.resumed()).catch(e=>service.log('warn',e.message)));
  if(!headlessSmoke) {
    const icon=nativeImage.createFromPath(path.join(project,'assets','icon.png')).resize({width:20,height:20});
    tray=new Tray(icon);if(process.platform==='darwin')tray.on('click',()=>{win.show();win.focus();});tray.setToolTip('WZ Clash');tray.on('double-click',()=>{win.show();win.focus();});refreshTray();
  }
  if(app.isPackaged)app.setAsDefaultProtocolClient('wzclash');
  await win.loadURL(devURL??rendererURL);
  const initialLink=process.argv.find(x=>x.startsWith('wzclash://'));if(initialLink)sendDeepLink(initialLink);
  if(!testing&&service.vault.data.settings.autoConnect)void service.enqueue(()=>service.lifecycle.autoConnect()).catch(e=>service.log('error','自动连接失败：'+e.message));
  if(headlessSmoke){const {smoke}=await import('./smoke.mjs');const report=await smoke({service,win,evidenceDir:path.join(project,'evidence',`source-ui-${service.version}`),reportName:'desktop-smoke.json'});quitting=true;if(!report.ok){await service.close();app.exit(1);}else app.quit();}
}
async function result(fn){try{return{ok:true,data:await fn()};}catch(e){return{ok:false,error:redact(e.message),code:e.code==='WZ_CANCELLED'?'WZ_CANCELLED':undefined};}}
function updateTitlebar(){if(process.platform==='win32'&&win&&!win.isDestroyed())win.setTitleBarOverlay({color:nativeTheme.shouldUseDarkColors?'#151827':'#fffefa',symbolColor:nativeTheme.shouldUseDarkColors?'#f3f1fc':'#223549'});}
function refreshTray(){
  if(!tray||!service)return;
  const running=service.runtime.status.phase==='running',settings=service.vault.data.settings,ready=['running','stopped'].includes(service.runtime.status.phase);
  const recovering=service.lifecycle.state.phase!=='idle';
  const restorePending=service.runtime.status.restorePending,mode=connectionMode(settings);
  const act=(action,payload={})=>void service.dispatch(action,payload).then(()=>{refreshTray();}).catch(e=>{if(e.code!=='WZ_CANCELLED'){service.log('error',e.message);win.show();}});
  const signature=JSON.stringify([running,ready,recovering,restorePending,service.runtime.status.network,mode,!!service.active()]);
  if(signature===traySignature)return;
  traySignature=signature;
  tray.setToolTip('WZ Clash · '+(restorePending?'等待恢复网络':recovering?'自动接续中':running?(service.runtime.status.network==='failed'?'等待网络恢复':'代理运行中'):'未连接'));
  tray.setContextMenu(Menu.buildFromTemplate([
    {label:'打开 WZ Clash',click:()=>{win.show();win.focus();}},
    {label:restorePending?'重试恢复':recovering?'取消接续':running?'断开连接':'连接',enabled:restorePending||!!service.active()&&(ready||recovering),click:()=>restorePending||running||recovering?act('disconnect'):act('connect',{connectionMode:mode})},
    {type:'separator'},
    {label:'连接方式',submenu:[['rule','规则模式'],['global','全局'],['direct','直连'],['tun','TUN']].map(([id,label])=>({label,type:'radio',checked:mode===id,enabled:ready&&!recovering&&!restorePending,click:()=>act('connectionMode',{mode:id})}))},
    {type:'separator'},
    {label:'退出并恢复代理',click:()=>{quitting=true;app.quit();}}
  ]));
}
app.on('before-quit',event=>{
  quitting=true;
  if(service&&!stopping){event.preventDefault();stopping=true;void service.close().then(async()=>{if(service.vault.data.settings.autoClean&&win&&!win.isDestroyed()){await win.webContents.session.clearCache();await win.webContents.session.clearCodeCaches({});}}).catch(e=>dialog.showErrorBox('WZ Clash 退出恢复',redact(e.message))).finally(()=>{tray?.destroy();app.quit();});}
});
app.on('window-all-closed',()=>{if(!tray)app.quit();});
process.on('uncaughtException',e=>{service?.log('error',e.message);quitting=true;app.quit();});
process.on('unhandledRejection',e=>{service?.log('error',e instanceof Error?e.message:String(e));});
