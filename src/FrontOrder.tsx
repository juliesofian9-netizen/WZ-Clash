import {useEffect,useRef,useState} from 'react';
import {ArrowDown,ArrowUp,Check,X} from 'lucide-react';
import {NodeList,nodeKey,type NodeProps} from './NodeList';
import {frontAuto,type NodeItem} from './workbenchTypes';

const choices=[['node','指定节点'],['priority','按优先级'],['auto','自动选择'],['group','策略组']] as const;
type Mode=typeof choices[number][0];
const identity=(n:NodeItem)=>({name:n.name,...(n.provider?{provider:n.provider}:{})});
export function FrontOrder({state,act,busy,close}:NodeProps&{close:()=>void}){
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const el=ref.current!;el.showModal();return()=>el.close();},[]);
  const nodes=state.fallbackCatalog?.nodes??[];
  const groups=state.upstreams.filter(g=>g.group&&![frontAuto,'WZ 订阅指定节点','WZ 订阅优先顺序','GLOBAL'].includes(g.name));
  const selected=nodes.find(n=>n.name===state.chain.upstream&&n.provider===state.chain.upstreamProvider);
  const [one,setOne]=useState<NodeItem|undefined>(selected);
  const [members,setMembers]=useState<NodeItem[]>(()=>state.frontChoice?.members??(selected?[selected]:[]));
  const [group,setGroup]=useState(()=>groups.find(g=>g.name===state.chain.upstream)?.name??'');
  const [mode,setMode]=useState<Mode>(state.frontChoice?.mode==='priority'?'priority':'node');
  const [error,setError]=useState('');
  const valid=new Set(nodes.map(nodeKey));
  const ordered=mode==='priority';
  const allow=mode==='auto'||(ordered?members.length>0&&members.every(n=>valid.has(nodeKey(n))):mode==='group'?groups.some(g=>g.name===group):one&&valid.has(nodeKey(one)));
  const swap=(i:number,d:number)=>setMembers(list=>{const next=[...list];[next[i],next[i+d]]=[next[i+d],next[i]];return next;});
  const toggle=(n:NodeItem)=>{
    setError('');
    if(ordered)setMembers(list=>list.some(m=>nodeKey(m)===nodeKey(n))?list.filter(m=>nodeKey(m)!==nodeKey(n)):[...list,n]);
    else{setOne(n);setMode('node');}
  };
  const submit=async()=>{
    if(!allow||busy)return;
    const payload=ordered?{mode,members:members.map(identity)}:mode==='auto'?{mode}:{mode:'node',...identity(mode==='group'?{name:group}:one!)};
    try{await act('selectFront',payload);close();}catch(e){setError((e as Error).message);}
  };
  return <dialog className="drawer node-picker" ref={ref} aria-labelledby="front-title" onCancel={e=>{e.preventDefault();if(!busy)close();}}>
    <header className="drawer-heading"><h2 id="front-title">选择前置节点</h2><button className="icon-button" aria-label="关闭节点选择" onClick={close} disabled={!!busy}><X size={19}/></button></header>
    <div className="picker-content">
      <div className="switch-tabs node-mode" role="group" aria-label="节点选择方式">{choices.map(([key,label])=>
        <button type="button" key={key} data-mode={key} disabled={!!busy||key==='group'&&!groups.length} aria-pressed={mode===key} onClick={()=>{setError('');setMode(key);}}>{label}</button>
      )}</div>
      {ordered&&<div className="ranked-fronts">
        {members.map((n,i)=><div className="ranked-front" key={nodeKey(n)}>
          <span className="ordinal">{i+1}</span><span className="rank-name">{n.name}{n.provider&&<small>{n.provider}</small>}{!valid.has(nodeKey(n))&&<small>当前不可用，请更新节点或移除</small>}</span>
          <button className="icon-button" aria-label={n.name+' 上移'} disabled={!i||!!busy} onClick={()=>swap(i,-1)}><ArrowUp size={14}/></button>
          <button className="icon-button" aria-label={n.name+' 下移'} disabled={!!busy||i===members.length-1} onClick={()=>swap(i,1)}><ArrowDown size={14}/></button>
          <button className="icon-button" aria-label={'取消 '+n.name} disabled={!!busy} onClick={()=>toggle(n)}><X size={14}/></button>
        </div>)}
      </div>}
      {mode==='group'?<div className="policy-list">{groups.map(g=>
        <button key={g.name} onClick={()=>setGroup(g.name)} aria-pressed={group===g.name}>{g.name}<small>{state.selections?.[g.name]?'固定 '+state.selections[g.name]:g.type}</small></button>
      )}</div>:<NodeList state={state} act={act} busy={busy} nodes={nodes} pending={state.fallbackCatalog?.pendingProviders?.length}
        chosen={ordered?members.map(nodeKey):mode==='node'&&one?[nodeKey(one)]:[]} multiple={ordered} onPick={toggle}/>}
      {error&&<p role="alert" className="inline-alert">{error}</p>}
    </div>
    <footer className="drawer-footer"><span>{ordered?'已选 '+members.length+' 个，按顺序尝试':mode==='auto'?'由内核自动选择可用节点':mode==='group'?group||'请选择策略组':one?.name||'选择后点「应用」切换'}</span>
      <button className="primary" disabled={!!busy||!allow} onClick={()=>void submit()}><Check size={16}/>{busy==='selectFront'?'正在应用':'应用'}</button>
    </footer>
  </dialog>;
}
