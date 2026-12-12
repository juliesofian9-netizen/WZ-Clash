export function updateSource(value){
  if(!value)return '';
  const url=new URL(value);
  if(url.protocol!=='https:'||url.username||url.password)throw new Error('更新源须为 HTTPS 地址');
  return url.href;
}
export function parseAppUpdate(text,current){
  const value=JSON.parse(text);
  if(!/^\d+\.\d+\.\d+$/.test(value.version??''))throw new Error('更新源缺少有效版本号');
  const url=updateSource(value.url);if(!url)throw new Error('更新源缺少下载页面');
  const next=value.version.split('.').map(Number),old=current.split('.').map(Number);
  let available=false;for(let i=0;i<3;i++){if(next[i]!==old[i]){available=next[i]>old[i];break;}}
  return {version:value.version,url,notes:String(value.notes??'').slice(0,4000),available,checkedAt:Date.now()};
}
