import {useEffect,useState} from 'react';
import {Check,ExternalLink} from 'lucide-react';
import {NodeList,nodeKey,type NodeProps} from './NodeList';
import type {NodeItem,Source} from './workbenchTypes';
import {wzIspLinks} from '../package.json';

export function IspGuide(){
  return <aside className="isp-guide">
    <strong>如何获取 ISP 代理？</strong>
    <p>已有代理可以直接填写。以 CLiproxy 为例，登录后在「静态长效 ISP」提取地址、端口和代理账号密码。</p>
    <div>{([['login','登录 CLiproxy'],['get','获取 ISP'],['guide','提取教程']] as const).map(([key,label])=>
      <a key={key} href={wzIspLinks[key]} target="_blank" rel="noopener noreferrer">{label}<ExternalLink size={13}/></a>
    )}</div>
    <small>官网在浏览器中打开。下方只填代理凭据，请勿填写网站登录密码。</small>
  </aside>;
}
export function SubscriptionExit({state,act,busy,item,back,onSaved}:NodeProps&{item?:Source;back:()=>void;onSaved:(id:string)=>void}){
  const profiles=state.profiles.filter(p=>p.source!=='isp');
  const [profileId,setProfileId]=useState(item?.subscription?.profileId||state.activeId||profiles[0]?.id||'');
  const [catalog,setCatalog]=useState<{nodes:NodeItem[];pending:number}>({nodes:[],pending:0});
  const [choice,setChoice]=useState<NodeItem|undefined>(item?.subscription);
  const [name,setName]=useState(item?.name??''),[error,setError]=useState('');
  const [refresh,setRefresh]=useState(0);
  useEffect(()=>{
    let live=true;
    if(profileId)void window.wz?.command<typeof catalog>('exitCatalog',{profileId}).then(r=>{
      if(!live)return;
      if(r.ok&&r.data){setCatalog(r.data);setError('');}else setError(r.error||'无法读取节点');
    }).catch(()=>{if(live)setError('无法载入订阅节点');});
    return()=>{live=false;};
  },[profileId,refresh]);
  const picked=choice&&catalog.nodes.find(n=>nodeKey(n)===nodeKey(choice)&&!n.front);
  async function save(){
    if(!picked)return;
    const subscription={profileId,name:picked.name,provider:picked.provider};
    try{onSaved(await act<string>('saveExitSource',{id:item?.id,kind:'subscription',name:name.trim()||picked.name.slice(0,80),subscription}));}
    catch(e){setError((e as Error).message);}
  }
  if(!profiles.length)return <div className="drawer-empty">还没有订阅。请在订阅页添加链接后再选择节点，或切到「导入 ISP」直接填写代理。</div>;
  return <div className="sub-exit">
    <label className="field">来源订阅<select className="exit-vendor" value={profileId} disabled={!!busy} onChange={e=>{setProfileId(e.target.value);setCatalog({nodes:[],pending:0});setChoice(undefined);}}>
      {profiles.map(p=><option key={p.id} value={p.id}>{p.name} · {p.nodes} 个节点</option>)}
    </select></label>
    <label className="field">落地名称<input value={name} maxLength={80} onChange={e=>setName(e.target.value)} placeholder={picked?.name||'选填，默认使用节点名称'}/></label>
    <p className="help">先经过前置，再连接此节点。列表显示节点单独测速的结果。</p>
    <NodeList state={state} act={act} busy={busy} nodes={catalog.nodes} scope={profileId} chosen={choice?[nodeKey(choice)]:[]}
      onPick={n=>{setChoice(n);setError('');}} pending={catalog.pending} onLoaded={()=>setRefresh(r=>r+1)}/>
    {error&&<p role="alert" className="inline-alert">{error}</p>}
    <div className="form-actions"><button className="subtle" onClick={back} disabled={!!busy}>取消</button>
      <button className="primary save-sub-exit" onClick={()=>void save()} disabled={!picked||!!busy}><Check size={16}/>保存落地</button></div>
  </div>;
}
