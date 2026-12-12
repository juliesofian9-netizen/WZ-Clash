import {useState} from 'react';
import {Check,Eye,EyeOff,Link2,LoaderCircle,Plus,RefreshCw,Trash2,X} from 'lucide-react';
import {fmtBytes,type Act,type Workspace} from './workbenchTypes';

export function SubscriptionPage({state,act,busy,showForm,setShowForm,url,setUrl}:{state:Workspace;act:Act;busy:string;showForm:boolean;setShowForm:(v:boolean)=>void;url:string;setUrl:(v:string)=>void}){
  const [reveal,setReveal]=useState(false),[deleting,setDeleting]=useState('');
  const ids=state.selectedProfileIds,items=state.profiles.filter(p=>p.source!=='isp'||ids.includes(p.id));
  const retrying=!!state.reconnect&&state.reconnect.phase!=='idle';
  return <section className="surface">
    <div className="page-heading"><h1>订阅</h1><button className="primary" onClick={()=>setShowForm(true)} disabled={showForm||!!busy}><Plus size={16}/>添加订阅</button></div>
    {showForm&&<form className="form-panel add-sub" onSubmit={e=>{e.preventDefault();void act('importURL',{url:url.trim()}).then(()=>{setUrl('');setReveal(false);setShowForm(false);}).catch(()=>{});}}>
      <div className="small-heading"><label htmlFor="subscription-link">Clash / Mihomo 订阅链接</label><button type="button" className="icon-button" aria-label="收起添加订阅" onClick={()=>{setReveal(false);setShowForm(false);}}><X size={17}/></button></div>
      <div className="add-link-row"><div className="secret-input"><Link2 size={16}/><input autoFocus required id="subscription-link" type={reveal?'text':'password'} inputMode="url" autoComplete="off" spellCheck={false} maxLength={8192} readOnly={busy==='importURL'} value={url} onChange={e=>setUrl(e.target.value)} placeholder="https://…"/>
        <button type="button" className="icon-button" aria-label={reveal?'隐藏链接':'显示链接'} onClick={()=>setReveal(!reveal)}>{reveal?<EyeOff size={15}/>:<Eye size={15}/>}</button></div>
        <button className="primary" disabled={!!busy||!url.trim()}>{busy==='importURL'?<LoaderCircle size={15} className="spin"/>:<Plus size={15}/>}导入</button>
      </div>
    </form>}
    {retrying&&<div className="pending-banner" role="status"><LoaderCircle size={16} className="spin"/><span>正在接续，取消后可以移除最后一个已选订阅。</span><button className="link-button" disabled={!!busy} onClick={()=>void act('disconnect').catch(()=>{})}>取消接续</button></div>}
    <div className="section-heading"><h2>订阅厂家</h2><small>已选 {ids.length} / {items.length}</small></div>
    {items.length?<div className="vendor-list">{items.map(p=>{
      const checked=ids.includes(p.id),total=p.usage?.total??0,used=(p.usage?.upload??0)+(p.usage?.download??0);
      const expires=p.usage?.expire?new Date(p.usage.expire*1000):null;
      const expired=expires&&expires.getTime()<=Date.now();
      const locked=!!busy||retrying&&checked&&ids.length===1;
      return <div key={p.id} className={'vendor-row '+(checked?'chosen':'')}>
        <label className="vendor-choice"><input type="checkbox" checked={checked} disabled={locked} onChange={()=>void act('selectSources',{ids:checked?ids.filter(v=>v!==p.id):[...ids,p.id]}).catch(()=>{})}/>
          <span className="vendor-copy">
            <strong>{p.name}{ids.length>1&&state.activeId===p.id&&<span className="primary-badge">主订阅</span>}</strong>
            <span className="vendor-details">
              <span>{p.nodes} 个节点{p.urlHost?' · '+p.urlHost:''}</span>
              {p.updatedAt>0&&<time title={new Date(p.updatedAt).toLocaleString('zh-CN')}>更新于 {new Date(p.updatedAt).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})}</time>}
              {expires&&Number.isFinite(expires.getTime())&&<time className={expired?'expired':''}>{expires.toLocaleDateString('zh-CN')} {expired?'已到期':'到期'}</time>}
            </span>
            {total>0&&<span className="quota"><progress value={Math.min(total,used)} max={total} aria-label="已用流量"/>{fmtBytes(used)} / {fmtBytes(total)}</span>}
          </span>
        </label>
        <div className="row-tools">{p.urlHost&&<button className="icon-button" disabled={!!busy} title="更新订阅" aria-label={'更新 '+p.name} onClick={()=>void act('refresh',{id:p.id}).catch(()=>{})}><RefreshCw size={16}/></button>}<button className="icon-button" title="移除订阅" aria-label={'移除 '+p.name} disabled={locked} onClick={()=>setDeleting(p.id)}><Trash2 size={16}/></button></div>
        {p.error&&<small className="row-error">更新失败，继续使用已保存的节点。</small>}
        {deleting===p.id&&<div className="inline-confirm"><span>移除这份订阅？</span><button className="subtle" onClick={()=>setDeleting('')}>取消</button><button className="danger-button" disabled={locked} onClick={()=>void act('deleteProfile',{id:p.id}).then(()=>setDeleting('')).catch(()=>{})}>移除</button></div>}
      </div>;
    })}</div>:<div className="empty-panel"><Link2 size={23}/><strong>还没有订阅</strong><p>添加订阅链接后，在这里选择要使用的厂家。</p></div>}
    {items.length>0&&<p className="field-note"><Check size={14}/>可多选。节点会一起载入，分流规则随主订阅。</p>}
  </section>;
}
