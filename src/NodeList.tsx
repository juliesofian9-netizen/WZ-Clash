import {useMemo,useState} from 'react';
import {ArrowDownNarrowWide,Check,LoaderCircle,RefreshCw,Search,Timer,Wifi,X} from 'lucide-react';
import {frontKey,type Workspace,type NodeItem,type Act} from './workbenchTypes';

export const nodeKey=(node:NodeItem)=>frontKey(node.name,node.provider);
export type NodeProps={state:Workspace;busy:string;act:Act};
export function NodeList({state,busy,act,nodes,scope='',chosen,onPick,multiple=false,onLoaded,pending=0}:NodeProps&{
  nodes:NodeItem[];scope?:string;chosen:string[];onPick:(node:NodeItem)=>void;multiple?:boolean;onLoaded?:()=>void;pending?:number;
}){
  const [query,setQuery]=useState(''),[filter,setFilter]=useState('all'),[sort,setSort]=useState(false),[error,setError]=useState('');
  const report=state.nodeChecks?.scope===scope?state.nodeChecks:null;
  const labels=useMemo(()=>{
    const suppliers=state.profiles.filter(p=>scope?p.id===scope:state.selectedProfileIds.includes(p.id));
    return (node:NodeItem)=>{
      const owner=scope?suppliers[0]:suppliers.find(p=>p.id!==state.activeId&&(node.provider||node.name).startsWith(p.name+' · '+p.id.slice(0,6)+' · '))??suppliers.find(p=>p.id===state.activeId);
      const prefix=owner&&!scope&&owner.id!==state.activeId?owner.name+' · '+owner.id.slice(0,6)+' · ':'';
      const clean=(v:string)=>prefix&&v.startsWith(prefix)?v.slice(prefix.length):v;
      return {name:clean(node.name),info:[!scope&&owner?.name,node.provider&&clean(node.provider),node.type?.toUpperCase(),node.front?'已用作前置':''].filter(Boolean).join(' · ')};
    };
  },[scope,state.profiles,state.activeId,state.selectedProfileIds]);
  const rows=report?.rows;
  const running=['measureNodes','updateNodes'].includes(busy);
  const nodeRows=useMemo(()=>{
    const term=query.trim().toLowerCase();
    const items=nodes.filter(n=>{
      const value=rows?.[nodeKey(n)]?.state;
      const hit=filter==='all'||filter==='ok'&&value==='ok'||filter==='bad'&&(value==='failed'||value==='timeout');
      return hit&&(!term||[n.name,labels(n).info].join(' ').toLowerCase().includes(term));
    });
    if(sort&&!running)items.sort((a,b)=>(rows?.[nodeKey(a)]?.delay??Infinity)-(rows?.[nodeKey(b)]?.delay??Infinity));
    return items;
  },[nodes,rows,filter,query,sort,running,labels]);
  async function run(action:'measureNodes'|'updateNodes',only?:string){
    setError('');if(!only)setFilter('all');
    try{
      await act(action,{profileId:scope||undefined,only});
      onLoaded?.();
    }catch(e){if((e as {code?:string}).code!=='WZ_CANCELLED')setError(e instanceof Error?e.message:'操作未完成');}
  }
  const passed=Object.values(rows??{}).filter(r=>r.state==='ok').length;
  const bad=Object.values(rows??{}).filter(r=>['failed','timeout'].includes(r.state)).length;
  const progress=report?.stage==='testing'?'已测试 '+report.completed+' / '+report.total:busy==='updateNodes'?'正在更新订阅和节点':'正在准备独立测速';
  const summary=report?.stage==='updated'?(report.failures?'有 '+report.failures+' 份更新失败，已保留原节点':'节点已更新'):
    report?.stage==='cancelled'?'已取消，保留已测结果':passed+bad?'可用 '+passed+' · 异常 '+bad:pending?'点击更新或测速载入提供者节点':'可先测试，再选择节点';
  return <div className="node-browser">
    <div className="node-toolbar">
      <button type="button" className="subtle update-nodes" disabled={!!busy} onClick={()=>void run('updateNodes')}><RefreshCw size={15} className={busy==='updateNodes'?'spin':''}/>更新节点</button>
      {running?<button type="button" className="subtle cancel-probes" onClick={()=>void act('cancelNodeChecks').catch(()=>{})}><X size={16}/>取消{busy==='measureNodes'?'测试':'更新'}</button>:
        <button type="button" className="primary test-nodes" disabled={!!busy||(!nodes.length&&!pending)} onClick={()=>void run('measureNodes')}><Timer size={16}/>延迟测试</button>}
    </div>
    <div className="node-tools">
      <label className="secret-input node-search"><Search size={15}/><input aria-label="搜索节点" placeholder="搜索节点、厂家或协议" value={query} onChange={e=>setQuery(e.target.value)}/></label>
      <button type="button" className="subtle sort-nodes" aria-pressed={sort} title="按延迟从低到高排列" disabled={running} onClick={()=>setSort(v=>!v)}><ArrowDownNarrowWide size={16}/>延迟</button>
    </div>
    <div className="node-info">
      <div className="node-filter" role="group" aria-label="测试结果筛选">{[['all','全部'],['ok','可用'],['bad','异常']].map(([id,label])=><button type="button" key={id} aria-pressed={filter===id} onClick={()=>setFilter(id)}>{label}</button>)}</div>
      <small role="status">{running?progress:summary}</small>
    </div>
    {running&&<progress className="node-progress" aria-label="节点检测进度" max={report?.total||1} value={report?.total?report.completed:undefined}/>}
    {error&&<p className="inline-alert" role="alert">{error}</p>}
    <div className="node-catalog" aria-label="节点列表">
      {nodeRows.map(node=>{
        const k=nodeKey(node),selected=chosen.includes(k),r=rows?.[k],result=r?.state,label=labels(node);
        const text=result==='ok'?r?.delay+' ms':result==='timeout'?'超时':result==='failed'?'不可达':result==='testing'?'测试中':result==='queued'?'等待中':'未测试';
        return <div className={'node-result'+(selected?' selected':'')} key={k}>
          <button type="button" className="pick-node" aria-pressed={selected} onClick={()=>onPick(node)} disabled={!!busy||node.front}>
            <span className={multiple?'pick-mark square':'pick-mark'}>{selected&&<Check size={13}/>}</span>
            <span title={label.name+' · '+label.info}><strong>{label.name}</strong><small>{label.info}</small></span>
          </button>
          <button type="button" className="probe-one" data-result={result||'none'} disabled={!!busy} aria-label={'检测 '+node.name+'，'+text} title={r?.at?'上次测试 '+new Date(r.at).toLocaleTimeString('zh-CN')+'，点击重测':'单独测试这个节点'} onClick={()=>void run('measureNodes',k)}>
            {result==='testing'?<LoaderCircle className="spin" size={14}/>:result==='ok'?<Wifi size={14}/>:<Timer size={14}/>}{text}
          </button>
        </div>;
      })}
      {!nodeRows.length&&<p className="node-empty">{running?'正在载入节点…':query||filter!=='all'?'没有符合筛选条件的节点':pending?'点击「更新节点」载入订阅中的节点。':'这份订阅暂时没有可用节点。'}</p>}
    </div>
  </div>;
}
