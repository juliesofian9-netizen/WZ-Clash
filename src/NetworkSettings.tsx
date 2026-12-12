import {useEffect,useState} from 'react';
import {Cable,Check,Globe2} from 'lucide-react';
import type {Act,Workspace} from './workbenchTypes';

export function NetworkSettings({state,act,busy}:{state:Workspace;act:Act;busy:string}){
  const source=state.resolverChoice?.mode??(state.dnsOverride?.enabled?'legacy':'subscription');
  const savedDns=(state.resolverChoice?.servers??[]).join('\n');
  const [port,setPort]=useState(''),[mode,setMode]=useState(source),[servers,setServers]=useState(savedDns);
  const [saved,setSaved]=useState<'settings'|'setResolver'|''>('');
  useEffect(()=>{
    if(!saved)return;
    const id=setTimeout(()=>setSaved(''),2500);
    return ()=>clearTimeout(id);
  },[saved]);
  const commit=(action:'settings'|'setResolver',payload:Record<string,unknown>)=>{
    setSaved('');
    void act(action,payload).then(()=>setSaved(action)).catch(()=>{});
  };
  const confirmation=<span className="save-feedback" role="status"><Check size={16}/>已保存</span>;
  useEffect(()=>setPort(state.settings.port?String(state.settings.port):''),[state.settings.port]);
  useEffect(()=>{setMode(source);setServers(savedDns);},[savedDns,source]);
  const portLocked=state.runtime.phase!=='stopped'||state.runtime.restorePending||!!state.reconnect&&state.reconnect.phase!=='idle';
  return <section className="surface"><div className="page-heading"><h1>设置</h1></div>
    <form className="settings-block" onChange={()=>setSaved('')} onSubmit={e=>{e.preventDefault();commit('settings',{port:port.trim()?Number(port):0});}}>
      <div className="settings-icon"><Cable size={20}/></div><div className="settings-content"><h2><label htmlFor="mixed-port">本机代理端口</label></h2>
      <p>{portLocked?'断开连接后可以修改端口。':'留空自动分配，端口被占用时会寻找空闲端口。'}</p>
      <div className="input-action"><input id="mixed-port" inputMode="numeric" type="number" min={1024} max={65500} step={1} placeholder="自动" value={port} disabled={!!busy||!!portLocked} onChange={e=>setPort(e.target.value)}/>
        <button className="subtle" disabled={!!busy||!!portLocked||Number(port)===state.settings.port}>保存端口</button>{saved==='settings'&&confirmation}</div></div>
    </form>
    <form className="settings-block" onChange={()=>setSaved('')} onSubmit={e=>{e.preventDefault();commit('setResolver',{mode,servers:servers.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)});}}>
      <div className="settings-icon"><Globe2 size={20}/></div><div className="settings-content"><h2><label htmlFor="dns-mode">DNS 解析</label></h2><p>用于 WZ 内核解析域名。</p>
      <div className="input-action"><select id="dns-mode" disabled={!!busy} value={mode} onChange={e=>setMode(e.target.value as typeof mode)}><option value="subscription">跟随主订阅</option><option value="system">使用系统 DNS</option><option value="custom">自定义服务器</option>{source==='legacy'&&<option value="legacy">已保存的 DNS 覆写</option>}</select>
        <button className="subtle" disabled={!!busy||mode==='legacy'||mode==='custom'&&!servers.trim()||mode===source&&(mode!=='custom'||servers===savedDns)}>保存 DNS</button>{saved==='setResolver'&&confirmation}</div>
      {mode==='custom'&&<label className="field dns-servers"><span>服务器地址，每行一个</span><textarea required rows={3} spellCheck={false} placeholder={'223.5.5.5\nhttps://dns.alidns.com/dns-query'} value={servers} onChange={e=>setServers(e.target.value)}/></label>}
      </div>
    </form>
  </section>;
}
