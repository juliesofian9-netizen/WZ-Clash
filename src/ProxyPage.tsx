import {useEffect,useState} from 'react';
import {Activity,ArrowDown,ArrowUp,ChevronRight,Clock3,Globe2,Layers,LoaderCircle,MapPin,Power,RefreshCw,SlidersHorizontal,Unplug} from 'lucide-react';
import {fmtBytes,type Workspace,type Act} from './workbenchTypes';
import {FrontOrder} from './FrontOrder';
import {TunService} from './TunService';

const modes=[['rule','规则'],['global','全局'],['direct','直连'],['tun','TUN']] as const;
export function ProxyPage({state,act,busy,openExits,subscriptions}:{state:Workspace;act:Act;busy:string;openExits:()=>void;subscriptions:()=>void}){
  const rt=state.runtime,working=rt.phase==='running',starting=rt.phase==='starting',stopping=rt.phase==='stopping',retry=!!state.reconnect&&state.reconnect.phase!=='idle';
  const isDirect=state.settings.mode==='direct'&&!state.settings.tun;
  const verified=working&&rt.network==='online',failed=working&&rt.network==='failed';
  const checking=busy==='checkConnectivity';
  const localOnly=state.host==='ios-lite'||state.host==='harmony-lite';
  const [copied,setCopied]=useState(false);
  useEffect(()=>{setCopied(false)},[rt.port]);
  useEffect(()=>{if(copied){const timer=setTimeout(()=>setCopied(false),2200);return()=>clearTimeout(timer)}},[copied]);
  const external=verified&&!rt.systemProxy&&!isDirect&&!state.settings.tun&&!!rt.proxyWarning;
  const title=rt.restorePending?'需要恢复网络':stopping?'正在断开':starting?'正在检查线路':retry?'正在接续':failed?'出口暂不可用':external?'仅本机端口':verified?'已连接':working?'正在检测出口':'未连接';
  const selected=state.profiles.filter(p=>state.selectedProfileIds.includes(p.id));
  const mode=state.settings.tun?'tun':state.settings.mode;
  const [time,setTime]=useState(Date.now());
  const [frontOrder,setFrontOrder]=useState(false);
  useEffect(()=>{if(!working&&!retry)return;setTime(Date.now());const timer=setInterval(()=>setTime(Date.now()),1000);return()=>clearInterval(timer);},[working,retry]);
  const secondsLeft=Math.max(0,Math.ceil(((state.reconnect?.retryAt??0)-time)/1000));
  const retryStatus=state.reconnect?.phase==='blocked'?'其他代理正在使用，等待重试':secondsLeft?'将在 '+secondsLeft+' 秒后重试':'正在重新检查线路';
  const seconds=Math.max(0,Math.floor((time-rt.startedAt)/1000)),elapsed=[Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(n=>String(n).padStart(2,'0')).join(':');
  const hasRoute=state.chain.enabled&&!isDirect,selectedExits=state.chain.hops?.length?state.chain.hops.map(h=>h.id):state.activeLandingId?[state.activeLandingId]:[];
  const currently=working&&rt.activeExitId?state.landings.find(l=>l.id===rt.activeExitId):undefined;
  const first=state.landings.find(l=>l.id===selectedExits[0]);
  const legacy=selectedExits.length>1&&!state.chain.strategy;
  const exitLabel=failed?'出口暂不可用':currently?.name??(!hasRoute?'':selectedExits.length===1?first?.name:legacy?'串联落地':working?'正在检测':state.chain.strategy==='auto'?'自动选择':first?.name);
  const stored=!state.frontChoice&&!state.chain.enabled?'':state.chain.upstream;
  const caption=state.frontChoice?.mode==='auto'?'自动选择可用节点':state.frontChoice?.mode==='priority'
    ?'按优先级 · '+(state.frontChoice.members?.length??0)+' 个节点'
    :stored?(stored+(state.selections?.[stored]?' · 固定 '+state.selections[stored]:'')):'选择节点';
  const blocked=!!busy||starting||stopping||retry;
  const vpn=['android','ios','harmony'].includes(state.host??'');
  const status=rt.restorePending?'点击重试恢复原有网络':external?'系统代理已由其他程序更改':verified?(vpn?'系统 VPN 已接入':rt.systemProxy?'已接入系统代理':mode==='tun'?'TUN 已接入':'本机端口已就绪'):failed?'保留连接，自动重新检测':retry?retryStatus:starting?'正在验证所选线路':working?'内核已就绪':selected.length?'当前使用原有网络':'选择订阅后即可连接';
  const actual=verified&&!isDirect&&rt.activeFront&&rt.activeFront!==stored?rt.activeFront:'';
  const vendors=selected.map(p=>p.name).join('、');
  const exitSummary=hasRoute?(exitLabel||'等待选择'):(isDirect?'直连':'不使用落地');
  const exitStrategy=legacy?'串联':state.chain.strategy==='auto'?'自动':'按优先级';
  const exitDetail=hasRoute&&selectedExits.length>1
    ?(legacy?selectedExits.length+' 跳':!working&&state.chain.strategy==='auto'?selectedExits.length+' 个候选':exitStrategy+' · '+selectedExits.length+' 个')
    :'';
  const lastCheck=rt.networkCheckedAt?new Date(rt.networkCheckedAt).toLocaleTimeString('zh-CN',{hour12:false}):'';
  const control=rt.restorePending?'恢复网络':stopping?'正在断开':starting?'取消连接':retry?'取消接续':working?'断开连接':!selected.length?'选择订阅':'连接';
  const click=()=>{if(rt.restorePending||starting||retry||working){void act('disconnect').catch(()=>{});return;}if(!selected.length){subscriptions();return;}void act('connect',{connectionMode:mode}).catch(()=>{});};
  return <section className="surface proxy-surface">
    <div className="page-heading">
      <h1>代理</h1>
      <div className="proxy-foot">
        <span><Unplug size={15}/>本机端口 <strong>{working?rt.port:state.settings.port||'自动'}</strong></span>
        {working&&<button className="last-delay" type="button" disabled={blocked} aria-label="重新检测线路"
          title={lastCheck?'上次检测 '+lastCheck+'，点击重新检测线路':'重新检测线路'}
          onClick={()=>void act('checkConnectivity').catch(()=>{})}>
          <RefreshCw size={14} className={checking?'spin':undefined}/>
          {checking?'检测中':verified&&rt.networkDelay!=null?rt.networkDelay+' ms':'检测线路'}
        </button>}
      </div>
      <button className="subtle action-exits" onClick={openExits}><SlidersHorizontal size={16}/>落地代理</button>
    </div>
    <section className={'status-panel '+(external||failed||rt.restorePending?'is-warning':verified?'is-online':'')} aria-label="连接">
      <div className="status-top">
        <div className="status-copy"><h2 aria-live="polite">{title}</h2><p><span className="state-dot"/>{status}</p></div>
        <button className={'power-control '+(working?'on':'')} onClick={click} disabled={stopping||(!starting&&!retry&&!working&&!rt.restorePending&&!!busy)}>{starting||stopping?<LoaderCircle size={19} className="spin"/>:<Power size={19}/>}<span>{control}</span></button>
      </div>
      <div className="status-metrics">
        <span><ArrowDown size={17}/><small>下载</small><strong>{working?fmtBytes(rt.downSpeed)+'/s':'—'}</strong></span>
        <span><ArrowUp size={17}/><small>上传</small><strong>{working?fmtBytes(rt.upSpeed)+'/s':'—'}</strong></span>
        <span><Clock3 size={17}/><small>时长</small><strong>{working?elapsed:'—'}</strong></span>
      </div>
    </section>
    {mode==='tun'&&!working&&(!state.host?<TunService act={act} busy={busy} locked={starting||stopping||retry||!!rt.restorePending}/>:
      <div className="tun-service" role="status">{vpn?'通过系统 VPN 按订阅规则接管流量。首次连接需允许 VPN。':state.host==='linux'?'TUN 需要系统授予内核网络管理权限。':'此测试版尚未提供 macOS TUN，请使用规则或全局模式。'}</div>)}
    {localOnly&&<div className="tun-service local-service"><div>
      <strong>{working?'127.0.0.1:'+rt.port:'本机代理版'}</strong>
      <p>{working?'在支持 HTTP 或 SOCKS5 的应用内填写此地址。切到后台后服务可能暂停。':'仅提供本机 HTTP 和 SOCKS5 端口，不接管系统流量。'}</p>
    </div>{working&&<button className="subtle" disabled={blocked} onClick={()=>void act('copyPort').then(()=>setCopied(true)).catch(()=>{})}>{copied?'已复制':'复制地址'}</button>}</div>}
    {rt.proxyWarning&&<p className="inline-alert" role="status">{rt.proxyWarning}</p>}
    <section className="route-panel" aria-label="连接线路">
      <button className="route-row route-button" onClick={subscriptions} title={vendors}><span className="row-symbol"><Layers size={19}/></span><span className="row-label">订阅厂家</span><span className="row-value">{vendors||'选择订阅'}</span><ChevronRight size={16}/></button>
      <div className="route-row"><span className="row-symbol"><Globe2 size={19}/></span><div className="front-label"><label className="row-label" htmlFor="front-node">前置节点</label>
        {actual&&<small className="current-front" title={actual}>当前选中 {actual}</small>}</div>
        <div className="row-picker"><button id="front-node" className="front-trigger" aria-haspopup="dialog" disabled={blocked||!selected.length}
          onClick={()=>setFrontOrder(true)} title={caption+'，打开后可更新节点或测试延迟'}>
          <span>{selected.length?caption:'先选择订阅'}</span><ChevronRight size={16}/>
        </button></div>
      </div>
      <button className="route-row route-button" onClick={openExits}><span className="row-symbol"><MapPin size={19}/></span><span className="row-label">落地出口</span><span className="row-value" title={exitSummary}>{exitSummary}{exitDetail&&<small>{exitDetail}</small>}</span><ChevronRight size={16}/></button>
      <div className="route-row mode-line"><span className="row-symbol"><Activity size={19}/></span><span className="row-label">连接模式</span><div className="mode-options" role="group" aria-label="连接模式">{modes.filter(([id])=>id!=='tun'||(!localOnly&&state.host!=='darwin')).map(([id,name])=><button type="button" key={id} aria-pressed={mode===id} disabled={blocked} onClick={()=>void act('connectionMode',{mode:id}).catch(()=>{})}>{name}</button>)}</div></div>
    </section>
    {frontOrder&&<FrontOrder state={state} act={act} busy={busy} close={()=>setFrontOrder(false)}/>}
  </section>;
}
