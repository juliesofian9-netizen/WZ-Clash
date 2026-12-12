import {useCallback,useEffect,useRef,useState} from 'react';
import {Activity,AlertCircle,Layers,LoaderCircle,Settings2,X} from 'lucide-react';
import {BrandMark,ThemePicker,SupportBar} from './Wanzhao';
import {version} from '../package.json';
import {ProxyPage} from './ProxyPage';
import {SubscriptionPage} from './SubscriptionPage';
import {NetworkSettings} from './NetworkSettings';
import {ExitDrawer} from './ExitDrawer';
import type {Workspace} from './workbenchTypes';
import './workbench.css';
import './node-picker.css';
import './adaptive.css';

const pages=[{id:'proxy',name:'代理',icon:Activity},{id:'subscriptions',name:'订阅',icon:Layers},{id:'settings',name:'设置',icon:Settings2}] as const;
type Page=typeof pages[number]['id'];
export function Workbench(){
  const [state,setState]=useState<Workspace|null>(null),[page,setPage]=useState<Page>('proxy'),[drawer,setDrawer]=useState(false);
  const [showForm,setShowForm]=useState(false),[url,setUrl]=useState(''),[busy,setBusy]=useState(''),[error,setError]=useState('');
  const pending=useRef(''),generation=useRef(0);
  const [incoming,setIncoming]=useState<string|null>(null);
  const [linkRevision,setLinkRevision]=useState(0);
  // A second install link must not inherit the previous form's reveal state, nor
  // be cleared by the completion of an import still in flight.
  useEffect(()=>{
    if(incoming===null||busy)return;
    setLinkRevision(n=>n+1);setUrl(incoming);setShowForm(true);
    setDrawer(false);setError('');setPage('subscriptions');setIncoming(null);
  },[incoming,busy]);
  useEffect(()=>{
    const api=window.wz;if(!api){setError('请在 WZ Clash 桌面应用中打开');return;}
    let live=true,changed=false;
    const push=(next:Workspace)=>{if(live)setState(next);};
    const unsub=api.subscribe(v=>{changed=true;push(v);}),deep=api.onDeepLink(link=>{if(live)setIncoming(link);});
    void api.state().then(v=>{if(!changed)push(v);}).catch(()=>{if(live)setError('暂时无法读取配置');});
    return()=>{live=false;unsub();deep();};
  },[]);
  useEffect(()=>{
    const media=window.matchMedia('(prefers-color-scheme: dark)');
    const sync=()=>document.documentElement.classList.toggle('system-dark',media.matches);
    sync();media.addEventListener('change',sync);
    return ()=>media.removeEventListener('change',sync);
  },[]);
  useEffect(()=>{document.documentElement.dataset.theme=state?.settings.theme??'system';document.documentElement.style.setProperty('--size',String(state?.settings.fontSize??14)+'px');},[state?.settings.theme,state?.settings.fontSize]);
  const act=useCallback(async<T,>(name:string,payload:Record<string,unknown>={}):Promise<T>=>{
    const api=window.wz;if(!api)throw new Error('桌面服务不可用');
    if(pending.current&&!['disconnect','cancelOperation','cancelNodeChecks'].includes(name))throw new Error('请等待当前操作完成');
    const key=++generation.current;pending.current=name;setBusy(name);setError('');
    try{
      const r=await api.command<T>(name,payload);
      if(!r.ok)throw Object.assign(new Error(r.error??'操作失败'),{code:r.code});
      const next=await api.state();if(key===generation.current)setState(next);return r.data as T;
    }catch(e){if(key===generation.current&&(e as {code?:string}).code!=='WZ_CANCELLED')setError(e instanceof Error?e.message:'操作失败');throw e;}
    finally{if(key===generation.current){pending.current='';setBusy('');}}
  },[]);
  const goto=useCallback((p:Page)=>{setPage(p);setError('');},[]);
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{if(drawer||document.querySelector('dialog[open]')||!(e.ctrlKey||e.metaKey)||e.altKey||e.shiftKey)return;const i=['1','2','3'].indexOf(e.key);if(i>=0){e.preventDefault();goto(pages[i].id);}};
    window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);
  },[drawer,goto]);
  return <div className="app" data-host={state?.host} onDragOver={e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault();}} onDrop={e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault();}}>
    <header className="topbar">
      <div className="brand"><BrandMark/><strong>WZ Clash</strong></div>
      <nav aria-label="主导航">{pages.map((p,i)=><button key={p.id} className="nav-item" title={p.name+'  Ctrl+'+(i+1)} aria-current={page===p.id?'page':undefined} onClick={()=>goto(p.id)}><p.icon size={17}/><span>{p.name}</span></button>)}</nav>
      <ThemePicker theme={state?.settings.theme??'system'} disabled={!!busy||!state} act={act}/>
    </header>
    <main key={page}>
      {error&&<div className="error-banner" role="alert"><AlertCircle size={17}/><span>{error}</span><button className="icon-button" onClick={()=>setError('')} aria-label="关闭错误提示"><X size={15}/></button></div>}
      {['importURL','refresh','loadFallbackCatalog','saveExitSource','refreshExitSource'].includes(busy)&&<div className="pending-banner" role="status"><LoaderCircle size={15} className="spin"/><span>{busy==='importURL'?'正在下载并校验订阅':busy==='refresh'?'正在更新订阅':busy==='loadFallbackCatalog'?'正在载入节点':'正在处理落地来源'}</span><button className="link-button" onClick={()=>void act('cancelOperation').catch(()=>{})}>取消</button></div>}
      {!state?(error?<div className="loading"><button className="subtle" onClick={()=>location.reload()}>重新载入</button></div>:<div className="loading" role="status"><LoaderCircle size={20} className="spin"/>正在读取配置</div>):page==='proxy'?<ProxyPage state={state} act={act} busy={busy} openExits={()=>setDrawer(true)} subscriptions={()=>{if(!state.profiles.length)setShowForm(true);goto('subscriptions');}}/>:page==='subscriptions'?<SubscriptionPage key={linkRevision} state={state} act={act} busy={busy} showForm={showForm} setShowForm={setShowForm} url={url} setUrl={setUrl}/>:<NetworkSettings state={state} act={act} busy={busy}/>}
    </main>
    <SupportBar version={state?.version??version}/>
    {state&&drawer&&<ExitDrawer state={state} act={act} busy={busy} close={()=>setDrawer(false)}/>}
  </div>;
}
