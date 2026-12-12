// The desktop bridge is limited to operations actually used by the three pages.
const actions=new Set([
  'connect','disconnect','connectionMode','checkConnectivity','cancelOperation',
  'importURL','refresh','selectSources','deleteProfile','loadFallbackCatalog','selectFront',
  'selectExitPool','exitDetails','saveExitSource','removeExitSource','refreshExitSource',
  'settings','setResolver','exitCatalog','tunStatus','installTunService','measureNodes','updateNodes','cancelNodeChecks'
]);

export function rendererCommand(service,action,payload={}){
  if(!actions.has(action)||!payload||typeof payload!=='object'||Array.isArray(payload)){
    throw new Error('不支持该操作');
  }
  if(JSON.stringify(payload).length>512*1024)throw new Error('输入内容过长');
  if(action==='settings'&&Object.keys(payload).some(k=>k!=='theme'&&k!=='port')){
    throw new Error('不支持该设置');
  }
  if(action==='tunStatus')return tunStatus(service);
  if(action==='installTunService')return installTun(service);
  if(action==='importURL')payload={url:payload.url};
  if(action==='checkConnectivity')payload={};
  if(action==='loadFallbackCatalog')payload={profileId:payload.profileId,keepPreview:false};
  return service.dispatch(action,payload);
}

async function tunStatus(service){
  const native=service.nativeService;
  if(!native||!await native.available())return {ready:false};
  try{
    await native.verifyCore(service.runtime.core);
    return {ready:true};
  }catch{return {ready:false,repair:true};}
}
async function installTun(service){
  if(!service.vault.data.settings.tun||service.runtime.status.phase!=='stopped'||service.runtime.status.restorePending||service.lifecycle.requested){
    throw new Error('请先断开连接并选择 TUN 模式。');
  }
  const result=await service.dispatch('installService');
  if(result?.canceled)return {ready:false,canceled:true};
  for(let i=0;i<10;i++){
    if(i)await new Promise(resolve=>setTimeout(resolve,500));
    const status=await tunStatus(service);
    if(status.ready){
      if(service.vault.data.settings.serviceMode==='direct')await service.dispatch('settings',{serviceMode:'auto'});
      return status;
    }
  }
  throw new Error('安装程序已结束，服务尚未就绪。请稍后重新检查。');
}
