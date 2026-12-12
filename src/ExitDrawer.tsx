import {useEffect,useRef,useState} from 'react';
import {ArrowDown,ArrowLeft,ArrowUp,Check,Plus,SlidersHorizontal,X} from 'lucide-react';
import {SubscriptionExit,IspGuide} from './SubscriptionExit';
import {normalizeLandingAddress} from './landingAddress';
import type {Act,Feed,Source,Strategy,Workspace} from './workbenchTypes';

const blankFeed:Feed={url:'',method:'GET',via:'direct',scheme:'socks5',interval:0,headerName:'',headerValue:'',body:'',contentType:'application/json',username:'',password:''};
function draftFor(l?:Source){
  const g=l?.gateway;
  return {id:l?.id,name:l?.name??'',kind:l?.kind??'static',scheme:g?.scheme??(l?.tls?'https':l?.type??'socks5') as Feed['scheme'],
    server:g?.host??l?.server??'',port:String(g?.port??l?.port??''),username:g?.account??l?.username??'',password:g?.password??l?.password??'',
    sessionMode:g?.mode??'provider',region:g?.region??'US',regionState:g?.state??'',duration:g?.duration??30,feed:{...blankFeed,...l?.feed}};
}
function SourceForm({item,act,busy,onSaved,back}:{item?:Source;act:Act;busy:string;onSaved:(id:string)=>void;back:()=>void}){
  const [form,setForm]=useState(()=>draftFor(item)),[error,setError]=useState('');
  function edit<K extends keyof typeof form>(k:K,v:typeof form[K]){setForm(p=>({...p,[k]:v}));}
  function feed<K extends keyof Feed>(k:K,v:Feed[K]){setForm(p=>({...p,feed:{...p.feed,[k]:v}}));}
  const isFeed=form.kind==='traffic',residential=form.kind==='residential';
  const [paste,setPaste]=useState(false),[line,setLine]=useState('');
  const [reuse,setReuse]=useState(!!item?.protectedAuth);
  const keepAuth=reuse&&item?.kind===form.kind;
  const quick=paste&&form.kind==='static'&&!keepAuth;
  const parse=(server:string)=>{
    try{
      const a=normalizeLandingAddress({id:form.id??'',name:form.name,server,port:Number(form.port||({socks5:1080,http:80,https:443})[form.scheme]),username:quick?'':form.username,password:quick?'':form.password,type:form.scheme==='socks5'?'socks5':'http',tls:form.scheme==='https'});
      if(!a.server||/[\s/@?#]/.test(a.server)||!Number.isInteger(a.port)||a.port<1||a.port>65535)throw Error();
      return a;
    }catch{throw Error('请输入有效的代理地址和端口，或粘贴完整的代理链接。');}
  };
  const submit=async(e:React.FormEvent)=>{e.preventDefault();setError('');
    try{
      let payload:Record<string,unknown>={...form,keepAuth};
      if(!isFeed){
        const a=parse(quick?line:form.server);
        payload={...payload,name:a.name||a.server+' · '+a.port,server:a.server,port:a.port,username:a.username,password:a.password,scheme:a.tls?'https':a.type};
      }
      const id=await act<string>('saveExitSource',payload);onSaved(id);
    }catch(e){setError(e instanceof Error?e.message:'保存失败');}
  };
  return <form className="source-form" onSubmit={submit}>
    {!item&&<IspGuide/>}
    <label className="field">名称<input autoFocus required={isFeed} maxLength={80} value={form.name} onChange={e=>edit('name',e.target.value)} placeholder={isFeed?'给这个出口起个名字':'选填，默认使用地址和端口'}/></label>
    <label className="field">来源类型<select value={form.kind} onChange={e=>{setPaste(false);setLine('');setError('');edit('kind',e.target.value as typeof form.kind);}}><option value="static">固定代理</option><option value="residential">动态住宅网关</option><option value="traffic">动态流量 · API 提取</option></select></label>
    {item?.protectedAuth&&item.kind===form.kind&&<label className="retain-secret"><input type="checkbox" checked={reuse} onChange={e=>{setReuse(e.target.checked);setPaste(false);setError('');}}/><span>{isFeed?'保留已加密的 API 和认证信息':'保留原地址与已加密的账号密码'}<small>如需更换，请取消勾选并重新填写。</small></span></label>}
    {form.kind==='static'&&!keepAuth&&<div className="switch-tabs entry-method" role="group" aria-label="填写方式">
      <button type="button" aria-pressed={!paste} onClick={()=>{setPaste(false);setError('');}}>手动填写</button>
      <button type="button" aria-pressed={paste} onClick={()=>{setPaste(true);setError('');}}>粘贴地址</button>
    </div>}
    <label className="field">代理协议<select disabled={keepAuth} value={isFeed?form.feed.scheme:form.scheme} onChange={e=>isFeed?feed('scheme',e.target.value as Feed['scheme']):edit('scheme',e.target.value as Feed['scheme'])}><option value="socks5">SOCKS5</option><option value="http">HTTP</option><option value="https">HTTPS</option></select></label>
    {isFeed&&keepAuth?<><label className="field">更新间隔<select value={form.feed.interval} onChange={e=>feed('interval',+e.target.value)}>{[0,1,3,5,10,15,30,60].map(n=><option key={n} value={n}>{n?n+' 分钟':'仅手动'}</option>)}</select></label><p className="help">本次只保存名称和更新间隔，不重新提取端点。</p></>:isFeed?<><label className="field">提取 API 地址<input required type="password" autoComplete="off" spellCheck={false} value={form.feed.url} onChange={e=>feed('url',e.target.value)} placeholder="https://…"/></label>
      <div className="form-pair"><label className="field">请求方式<select value={form.feed.method} onChange={e=>feed('method',e.target.value as Feed['method'])}><option>GET</option><option>POST</option></select></label>
        <label className="field">更新间隔<select value={form.feed.interval} onChange={e=>feed('interval',+e.target.value)}>{[0,1,3,5,10,15,30,60].map(n=><option key={n} value={n}>{n?n+' 分钟':'仅手动'}</option>)}</select></label></div>
      {form.feed.method==='POST'&&<><label className="field">正文格式<select value={form.feed.contentType} onChange={e=>feed('contentType',e.target.value)}>{['application/json','application/x-www-form-urlencoded','text/plain'].map(k=><option key={k}>{k}</option>)}</select></label><label className="field">请求正文<textarea rows={3} value={form.feed.body} onChange={e=>feed('body',e.target.value)}/></label></>}
      <details><summary>认证和请求线路</summary><div className="form-pair"><label className="field">请求头名称<input value={form.feed.headerName} onChange={e=>feed('headerName',e.target.value)} placeholder="Authorization"/></label><label className="field">请求头值<input type="password" autoComplete="off" value={form.feed.headerValue} onChange={e=>feed('headerValue',e.target.value)}/></label></div>
        <div className="form-pair"><label className="field">端点默认用户名<input value={form.feed.username} onChange={e=>feed('username',e.target.value)}/></label><label className="field">端点默认密码<input type="password" autoComplete="new-password" value={form.feed.password} onChange={e=>feed('password',e.target.value)}/></label></div>
        <label className="field">提取线路<select value={form.feed.via} onChange={e=>feed('via',e.target.value as Feed['via'])}><option value="direct">直连</option><option value="wz">使用已连接的 WZ</option></select></label></details>
      <p className="help">保存时向服务商提取一次。更新失败时继续使用上次取得的端点。</p>
    </>:<>
      {quick?<><label className="field">完整代理地址<input type="password" required autoComplete="off" spellCheck={false} maxLength={4096} value={line} onChange={e=>setLine(e.target.value)} placeholder="粘贴完整链接或地址、端口和账号信息"/></label><p className="help format-help">支持 SOCKS5、HTTP、HTTPS 链接，或「地址:端口:用户名:密码」。链接自带的协议优先。</p></>:<>
      <div className="form-address"><label className="field">{residential?'网关地址':'代理地址'}<input required disabled={keepAuth} autoComplete="off" value={form.server} onChange={e=>edit('server',e.target.value)} placeholder="域名、IP 或代理链接"/></label>
        <label className="field">端口<input disabled={keepAuth} type="number" min={1} max={65535} value={form.port} onChange={e=>edit('port',e.target.value)} placeholder={form.scheme==='socks5'?'1080':form.scheme==='https'?'443':'80'}/></label></div>
      {!keepAuth&&<div className="form-pair"><label className="field">用户名<input autoComplete="off" value={form.username} onChange={e=>edit('username',e.target.value)}/></label><label className="field">密码<input type="password" autoComplete="new-password" value={form.password} onChange={e=>edit('password',e.target.value)}/></label></div>}</>}
      {residential&&<><label className="field">会话方式<select value={form.sessionMode} onChange={e=>edit('sessionMode',e.target.value as typeof form.sessionMode)}><option value="provider">按服务商提供的账号</option><option value="rotating">轮换 IP（CLiproxy）</option><option value="sticky">粘性会话（CLiproxy）</option></select></label>
        {form.sessionMode!=='provider'&&<div className="form-pair"><label className="field">国家代码<input required maxLength={2} value={form.region} onChange={e=>edit('region',e.target.value.toUpperCase())}/></label><label className="field">地区（选填）<input value={form.regionState} onChange={e=>edit('regionState',e.target.value)}/></label></div>}
        {form.sessionMode==='sticky'&&<label className="field">会话时长（分钟）<input required type="number" min={1} max={120} value={form.duration} onChange={e=>edit('duration',+e.target.value)}/></label>}</>}
    </>}
    {error&&<p className="inline-alert" role="alert">{error}</p>}
    <div className="form-actions"><button type="button" className="subtle" onClick={()=>{if(busy)void act('cancelOperation').catch(()=>{});else back();}}>{busy?'取消操作':'取消'}</button><button className="primary" disabled={!!busy}>{isFeed&&!keepAuth?'提取并保存':'保存落地'}</button></div>
  </form>;
}
export function ExitDrawer({state,act,busy,close}:{state:Workspace;act:Act;busy:string;close:()=>void}){
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const d=ref.current!;d.showModal();return()=>d.close();},[]);
  const liveIds=state.chain.hops?.length?state.chain.hops.map(x=>x.id):state.activeLandingId?[state.activeLandingId]:[];
  const [ids,setIds]=useState(liveIds),[enabled,setEnabled]=useState(state.chain.enabled),[strategy,setStrategy]=useState<Strategy>(state.chain.strategy??'priority');
  const [details,setDetails]=useState<Source>();
  const [saved,setSaved]=useState(false);
  const [source,setSource]=useState<'isp'|'subscription'>('isp');
  const [editor,setEditor]=useState<string|null>(null),[del,setDel]=useState(''),[error,setError]=useState('');
  const sources=state.landings??[],byId=new Map(sources.map(l=>[l.id,l]));
  const chosen=ids.filter(id=>byId.has(id)),ordered=[...chosen.map(id=>byId.get(id)!),...sources.filter(l=>!chosen.includes(l.id))];
  const set=(id:string)=>setIds(v=>v.includes(id)?v.filter(x=>x!==id):[...v,id]);
  const move=(i:number,d:number)=>setIds(()=>{const next=[...chosen];[next[i],next[i+d]]=[next[i+d],next[i]];return next;});
  const apply=async()=>{setError('');try{await act('selectExitPool',{ids:chosen,enabled,strategy});close();}catch(e){setError(e instanceof Error?e.message:'应用失败');}};
  const back=()=>{setDetails(undefined);setEditor(null);};
  const onSaved=(id:string)=>{
    back();setSaved(true);setError('');
    if(!ids.includes(id)&&editor==='new')setIds(v=>[...v,id]);
    if(editor==='new'&&!chosen.length)setEnabled(true);
  };
  return <dialog ref={ref} className={'drawer exit-drawer'+(editor!==null?' editing':'')} aria-labelledby="drawer-title" onCancel={e=>{e.preventDefault();if(!busy)close();}}>
    <header className="drawer-heading"><span className="drawer-mark"><SlidersHorizontal size={19}/></span><h2 id="drawer-title">{editor===null?'落地代理':editor==='new'?'添加落地代理':'编辑落地代理'}</h2>
      {editor===null&&<button className="primary add-exit" type="button" disabled={!!busy} onClick={()=>{setError('');setDel('');setSaved(false);setSource('isp');setEditor('new');}}><Plus size={17}/>添加落地代理</button>}
      <button type="button" className="icon-button" aria-label="关闭落地代理" onClick={close} disabled={!!busy}><X size={20}/></button></header>
    {editor!==null?<div key="editor" className="drawer-scroll source-scroll">
      <button type="button" className="link-button back-list" onClick={back} disabled={!!busy}><ArrowLeft size={15}/>返回落地列表</button>
      {editor==='new'&&<div className="switch-tabs source-tabs" role="group" aria-label="添加方式">
        <button type="button" aria-pressed={source==='isp'} disabled={!!busy} onClick={()=>setSource('isp')}>导入 ISP</button>
        <button type="button" aria-pressed={source==='subscription'} disabled={!!busy} onClick={()=>setSource('subscription')}>使用订阅节点</button>
      </div>}
      {source==='subscription'?<SubscriptionExit state={state} act={act} busy={busy} item={details} back={back} onSaved={onSaved}/>:
        <SourceForm key={editor} item={details} act={act} busy={busy} back={back} onSaved={onSaved}/>}
    </div>:<>
      <div key="list" className="drawer-scroll" inert={!!busy}>
        {saved&&<div role="status" className="exit-saved"><Check size={17}/>已保存，点击下方「应用」确认出口选择。</div>}
        <label className="switch-line"><span><strong>使用落地代理</strong><small>从订阅节点连接到所选出口</small></span><input className="switch" type="checkbox" role="switch" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/></label>
        <div className="drawer-section"><h3>切换方式</h3><div className="switch-tabs" aria-label="落地切换方式"><button aria-pressed={strategy==='priority'} onClick={()=>setStrategy('priority')}>按优先级</button><button aria-pressed={strategy==='auto'} onClick={()=>setStrategy('auto')}>自动选择</button></div><p className="help">{strategy==='priority'?'从上到下使用可用的落地。':'使用健康检查延迟较低的可用落地。'}</p></div>
        <div className="section-heading"><h3>落地列表</h3><small>共 {ordered.length} 个</small></div>
        {ordered.length===0&&<div className="drawer-empty">点击上方「添加落地代理」，可先保存固定代理、动态住宅网关或流量 API。</div>}
        {ordered.map(l=>{const i=chosen.indexOf(l.id),selected=i!==-1;return <section className={'exit-item '+(selected?'marked':'')} key={l.id}>
          <div className="exit-item-top"><label><input type="checkbox" checked={selected} onChange={()=>set(l.id)}/><span><strong>{l.name}</strong><small>{l.subscription?'订阅节点 · '+(state.profiles.find(p=>p.id===l.subscription?.profileId)?.name||'来源不可用')+' · '+l.subscription.name:
                (l.kind==='traffic'?'动态流量 · '+(l.endpointCount??1)+' 个端点':l.kind==='residential'?'动态住宅':l.tls?'HTTPS':l.type.toUpperCase())+' · '+l.server+':'+l.port}</small></span></label>
          {state.runtime.network==='online'&&state.runtime.activeExitId===l.id&&<small className="active-exit">使用中</small>}
          {selected&&strategy==='priority'&&<span className="ordinal" aria-label={'优先级 '+(i+1)}>{i+1}</span>}</div>
          <div className="exit-item-actions">{selected&&strategy==='priority'&&chosen.length>1&&<><button className="icon-button" aria-label={l.name+' 上移'} disabled={i===0} onClick={()=>move(i,-1)}><ArrowUp size={15}/></button><button className="icon-button" aria-label={l.name+' 下移'} disabled={i===chosen.length-1} onClick={()=>move(i,1)}><ArrowDown size={15}/></button></>}
          <button className="link-button" disabled={!!busy} onClick={()=>void act<Source>('exitDetails',{id:l.id}).then(value=>{setSource(value.kind==='subscription'?'subscription':'isp');setDetails(value);setEditor(l.id);}).catch(e=>setError(e.message))}>编辑</button>
          {(l.hasFeed||l.canRotate)&&<button className="link-button" disabled={!!busy} onClick={()=>{setError('');void act('refreshExitSource',{id:l.id}).catch(e=>{if(e.code!=='WZ_CANCELLED')setError(e.message);});}}>{l.hasFeed?'刷新端点':'更换会话'}</button>}
          <button className="link-button muted" disabled={!!busy} onClick={()=>setDel(l.id)}>移除</button></div>
          {l.error&&<p className="row-error">{l.error}</p>}
          {del===l.id&&<div className="inline-confirm"><span>移除这个落地？</span><button className="subtle" onClick={()=>setDel('')}>取消</button><button className="danger-button" disabled={!!busy} onClick={()=>void act('removeExitSource',{id:l.id}).then(()=>{setIds(v=>v.filter(x=>x!==l.id));if(chosen.length===1&&selected)setEnabled(false);setDel('');}).catch(e=>setError(e.message))}>移除</button></div>}
        </section>;})}
        {!state.chain.strategy&&liveIds.length>1&&<p className="help">当前使用旧版串联配置。应用后将按所选方式独立切换落地。</p>}
        {error&&<p className="inline-alert" role="alert">{error}</p>}
      </div><footer className="drawer-footer">{busy==='refreshExitSource'?<>
        <span role="status">正在更新落地</span><button className="subtle" onClick={()=>void act('cancelOperation').catch(()=>{})}>取消更新</button>
      </>:<><span>{enabled&&!chosen.length?'请勾选至少一个落地':'已选择 '+chosen.length+' 个落地'}</span><button className="primary" disabled={!!busy||enabled&&!chosen.length} onClick={()=>void apply()}><Check size={16}/>{busy==='selectExitPool'?'正在应用':'应用'}</button></>}</footer>
    </>}
  </dialog>;
}
