import {useEffect,useState} from 'react';
import {CheckCircle2,LoaderCircle,RefreshCw,ShieldCheck} from 'lucide-react';
import type {Act} from './workbenchTypes';

type ServiceState={ready:boolean;repair?:boolean;canceled?:boolean};
export function TunService({act,busy,locked}:{act:Act;busy:string;locked:boolean}){
  const [status,setStatus]=useState<ServiceState|null>(null);
  const [refresh,setRefresh]=useState(0);
  const installing=busy==='installTunService';
  useEffect(()=>{
    let active=true;
    void window.wz?.command<ServiceState>('tunStatus').then(r=>{
      if(active)setStatus(r.ok&&r.data?r.data:{ready:false});
    }).catch(()=>{if(active)setStatus({ready:false});});
    return()=>{active=false;};
  },[refresh]);
  const install=async()=>{
    try{setStatus(await act<ServiceState>('installTunService'));}
    catch{setStatus({ready:false,repair:true});}
  };
  const hint=installing?'请在 Windows 授权窗口中确认，完成后会自动检查服务。':
    status?.ready?'服务和内核已就绪。点击连接后才会接入 TUN。':
    status?.canceled?'已取消授权，可以重新安装。':
    status?.repair?'服务与当前内核不匹配，请修复后再连接。':
    status?'安装需要 Windows 管理员授权，安装后无需每次提权。':'正在检查本机服务…';
  return <section className="tun-service" aria-label="TUN 系统服务">
    {status?.ready?<CheckCircle2 size={21}/>:<ShieldCheck size={21}/>}
    <div role="status"><strong>TUN 系统服务</strong><p>{hint}</p></div>
    <button className="icon-button" aria-label="重新检查服务" title="重新检查服务" disabled={!status||!!busy} onClick={()=>{setStatus(null);setRefresh(r=>r+1);}}><RefreshCw size={16}/></button>
    {!status?.ready&&<button className="primary" disabled={!status||!!busy||locked} onClick={()=>void install()}>
      {installing&&<LoaderCircle size={16} className="spin"/>}{installing?'正在安装':status?.repair?'一键修复服务':'一键安装服务'}
    </button>}
  </section>;
}
