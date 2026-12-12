import {useEffect,useRef,useState} from 'react';
import {ArrowUpRight,Heart,Monitor,Moon,Sun,X} from 'lucide-react';
import {wzSupportSite} from '../package.json';
import type {Settings} from './types';
import type {Act} from './workbenchTypes';

// Same two marks as the Wanzhao console. The CSS picks the effective system theme.
export function BrandMark(){
  return <svg className="brand-mark" width="36" height="36" viewBox="0 0 48 48" fill="none" aria-hidden="true">
    <circle cx="24" cy="24" r="21" stroke="currentColor" strokeWidth=".9" opacity=".5"/>
    <g className="brand-sun">
      <circle cx="24" cy="22" r="9" fill="currentColor" opacity=".9"/>
      <path d="M11 30h26M15 34h18M20 38h8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/>
    </g>
    <g className="brand-moon" fill="currentColor">
      <path d="M30 11a14 14 0 1 0 8 22A12.5 12.5 0 0 1 30 11Z"/>
      <path d="m34 16 1.3 4.7L40 22l-4.7 1.3L34 28l-1.3-4.7L28 22l4.7-1.3Z"/>
    </g>
    <circle cx="24" cy="3" r="1.4" fill="currentColor"/>
  </svg>;
}

const themes=[
  {id:'light',name:'日 · 朝晖',icon:Sun},
  {id:'system',name:'跟随系统',icon:Monitor},
  {id:'dark',name:'月 · 清辉',icon:Moon},
] as const;

export function ThemePicker({theme,disabled,act}:{theme:Settings['theme'];disabled:boolean;act:Act}){
  return <div className="theme-picker" role="group" aria-label="外观">
    {themes.map(({id,name,icon:Icon})=><button type="button" key={id} title={name} aria-label={name}
      aria-pressed={id===theme} disabled={disabled} onClick={()=>{
        if(id!==theme)void act('settings',{theme:id}).catch(()=>{});
      }}><Icon size={16}/></button>)}
  </div>;
}

// Load the supplied code only on demand. No remote links or payment SDKs.
const code=Object.values(import.meta.glob<string>('../assets/reward.rgba.gz',{query:'?inline&url',import:'default'})).at(0);
const fallback=Object.values(import.meta.glob<string>('../assets/reward.{png,jpg,jpeg,webp}',{eager:true,query:'?url',import:'default'})).at(0);

function RewardCode(){
  const canvas=useRef<HTMLCanvasElement>(null);
  const [broken,setBroken]=useState(false);
  useEffect(()=>{
    const target=canvas.current;
    if(!target||!code)return;
    let mounted=true;
    void Promise.all([code(),import('fflate')]).then(([data,{gunzipSync}])=>{
      if(!mounted)return;
      const payload=Uint8Array.from(atob(data.slice(data.indexOf(',')+1)),c=>c.charCodeAt(0));
      const pixels=new Uint8ClampedArray(gunzipSync(payload));
      const size=Math.sqrt(pixels.length/4);
      if(!Number.isInteger(size)||size<1)throw new Error('Invalid code size');
      target.width=target.height=size;
      const ctx=target.getContext('2d');
      if(!ctx)throw new Error('Canvas unavailable');
      ctx.putImageData(new ImageData(pixels,size,size),0,0);
      target.dataset.ready='true';
    }).catch(()=>{if(mounted)setBroken(true);});
    return ()=>{mounted=false;};
  },[]);
  if(broken)return <p role="alert">赞赏码加载失败，请关闭后重试。</p>;
  return <div className="reward-image">{code
    ?<canvas ref={canvas} role="img" aria-label="微信赞赏码" width="516" height="516"/>
    :<img src={fallback} alt="微信赞赏码" onError={()=>setBroken(true)}/>}
  </div>;
}

export function SupportBar({version}:{version:string}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [open,setOpen]=useState(false);
  return <footer className="support-bar">
    <div className="support-inner">
      <div className="support-credit">技术支持
        <a href={wzSupportSite} target="_blank" rel="noopener noreferrer" title="打开晚照云官网">晚照云<ArrowUpRight size={14} aria-hidden="true"/></a>
      </div>
      {(code||fallback)&&<>
        <button className="reward-entry" type="button" aria-haspopup="dialog" onClick={()=>{setOpen(true);dialog.current?.showModal();}}>
          <Heart size={15} aria-hidden="true"/>赞赏
        </button>
        <dialog ref={dialog} className="reward-dialog" aria-labelledby="reward-heading" onClose={()=>setOpen(false)} onClick={e=>{if(e.target===e.currentTarget)dialog.current?.close();}}>
          <div className="reward-inner">
            <button type="button" className="icon-button" aria-label="关闭赞赏" onClick={()=>dialog.current?.close()}><X size={19}/></button>
            <h2 id="reward-heading"><Heart size={20} className="reward-heart" aria-hidden="true"/>赞赏 WZ Clash</h2>
            {open&&<RewardCode/>}
            <p>使用微信扫一扫</p>
          </div>
        </dialog>
      </>}
      <span className="version">v{version}</span>
    </div>
  </footer>;
}
