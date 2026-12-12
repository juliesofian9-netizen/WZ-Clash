const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('wz',Object.freeze({
  state:()=>ipcRenderer.invoke('wz:state'),
  command:(action,payload={})=>{
    if(action==='installTunService'&&!navigator.userActivation.isActive)return Promise.resolve({ok:false,error:'请点击按钮授权安装服务。'});
    return ipcRenderer.invoke('wz:command',action,payload);
  },
  subscribe:callback=>{const listener=(_event,state)=>callback(state);ipcRenderer.on('wz:changed',listener);return()=>ipcRenderer.removeListener('wz:changed',listener);},
  onDeepLink:callback=>{const listener=(_event,url)=>callback(url);ipcRenderer.on('wz:deepLink',listener);return()=>ipcRenderer.removeListener('wz:deepLink',listener);}
}));
