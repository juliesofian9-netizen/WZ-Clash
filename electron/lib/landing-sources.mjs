import {randomUUID} from 'node:crypto';
import {proxyNodes,productRequest,residentialNode,sendProductRequest} from './proxy-products.mjs';
import {autoFront,poolMode} from './route-options.mjs';
import {exitCatalog} from './subscription-exits.mjs';

export function routeEntry(l){
  if(l.subscription)return {id:l.id,name:l.name,kind:'subscription',type:l.type,subscription:{...l.subscription}};
  const {id,name,type,server,port,username,password,tls,endpoints}=l;
  return {id,name,type,server,port,username,password,tls,...(endpoints?.length?{endpoints}: {})};
}
export function sourceSummary(l){
  return {id:l.id,name:l.name,type:l.type,server:l.server,port:l.port,tls:l.tls,kind:l.kind??'static',subscription:l.subscription?{...l.subscription}:undefined,
    endpointCount:l.endpoints?.length??1,hasFeed:!!l.feed,canRotate:l.gateway?.mode==='sticky',lastRefresh:l.lastRefresh,error:l.error};
}
function address(d){
  const server=String(d.server??'').trim().replace(/^\[|\]$/g,''),port=Number(d.port),scheme=d.scheme??d.type;
  if(!['http','https','socks5'].includes(scheme)||!server||/[\s/\\@?#]/.test(server)||!Number.isInteger(port)||port<1||port>65535)throw new Error('请填写有效的代理协议、地址和端口');
  return {type:scheme==='socks5'?'socks5':'http',server,port,username:String(d.username??''),password:String(d.password??''),tls:scheme==='https'||!!d.tls};
}
function install(data,landing){
  const index=data.landings.findIndex(p=>p.id===landing.id);
  if(index<0)data.landings.push(landing);else data.landings[index]=landing;
  if(data.chain.landing?.id===landing.id)data.chain.landing=routeEntry(landing);
  data.chain.hops=(data.chain.hops??[]).map(p=>p.id===landing.id?routeEntry(landing):p);
}
export class LandingSources {
  constructor(service){this.service=service;}
  details(id){
    const l=this.service.vault.data.landings.find(item=>item.id===id);
    if(!l)throw new Error('此落地已删除');
    const result={...sourceSummary(l),protectedAuth:!!(l.username||l.password||l.gateway?.account||l.gateway?.password||l.feed)};
    if(l.feed){
      const {method,via,scheme,interval,contentType}=l.feed;
      result.feed={method,via,scheme,interval,contentType};
    }
    if(l.gateway){
      const {host,port,scheme,mode,region,state,duration}=l.gateway;
      result.gateway={host,port,scheme,mode,region,state,duration};
    }
    return result;
  }
  async fetchFeed(feed,signal){
    const req=productRequest(feed,{extract:true});
    const response=await sendProductRequest(req,this.service.runtime,signal,256*1024);
    if(response.status<200||response.status>=300)throw new Error('提取 API 返回 HTTP '+response.status);
    return proxyNodes(response.text,req.scheme).map(n=>address({...n,scheme:n.tls?'https':n.type,username:n.username||feed.username,password:n.password||feed.password}));
  }
  async save(payload,signal){
    const s=this.service,data=s.vault.data,existing=payload.id?data.landings.find(p=>p.id===payload.id):null;
    if(payload.id&&!existing)throw new Error('此落地已删除');
    const name=String(payload.name??'').trim(),kind=payload.kind??'static';
    if(!name||name.length>80||!['static','residential','traffic','subscription'].includes(kind))throw new Error('请填写落地名称并选择一种来源');
    if(kind==='subscription'){
      const {profileId,name:nodeName,provider}=payload.subscription??{};
      const entry=exitCatalog(s,profileId).nodes.find(n=>n.name===nodeName&&n.provider===provider);
      if(!entry)throw new Error('未找到该节点，请重新载入订阅。');
      if(entry.front)throw new Error('前置与落地不能使用同一节点。');
      const subscription={profileId,name:nodeName,...(provider?{provider}:{})};
      if(data.landings.some(l=>l.id!==existing?.id&&l.subscription?.profileId===profileId&&l.subscription.name===nodeName&&l.subscription.provider===provider)){
        throw new Error('该订阅节点已在落地列表中。');
      }
      const landing={id:existing?.id??randomUUID(),name,type:entry.type,kind,subscription};
      const used=!!existing&&data.chain.enabled&&data.chain.hops?.some(h=>h.id===landing.id);
      await s.transaction(d=>install(d,landing),{apply:!!used,signal});return landing.id;
    }
    if(payload.keepAuth){
      if(!existing||(existing.kind??'static')!==kind)throw new Error('已保存的来源已变化，请重新编辑');
      if(kind==='traffic'){
        // Metadata changes should not reveal the URL or consume a paid extraction.
        const interval=Number(payload.feed?.interval);
        if(!existing.feed||![0,1,3,5,10,15,30,60].includes(interval))throw new Error('更新间隔无效');
        const updated={...existing,name,feed:{...existing.feed,interval}};
        await s.transaction(d=>install(d,updated),{apply:false,signal});
        return existing.id;
      }
      const old=existing.gateway;
      const scheme=old?.scheme??(existing.tls?'https':existing.type);
      if(payload.scheme!==scheme||payload.server!==(old?.host??existing.server)||+payload.port!==+(old?.port??existing.port)){
        throw new Error('更换协议或地址时，请重新填写账号密码');
      }
      payload={...payload,username:old?.account??existing.username,password:old?.password??existing.password};
    }
    let fields,extra={};
    if(kind==='traffic'){
      const source=payload.feed;
      if(!source||typeof source!=='object')throw new Error('请填写提取 API');
      const validated=productRequest(source,{extract:true});
      const feed={url:validated.url,method:validated.method,via:validated.via,scheme:validated.scheme,interval:validated.interval,
        headerName:String(source.headerName??''),headerValue:String(source.headerValue??''),body:validated.body??'',contentType:source.contentType??'application/json',
        username:String(source.username??''),password:String(source.password??'')};
      const endpoints=await this.fetchFeed(feed,signal);fields=endpoints[0];extra={feed,endpoints,lastAttempt:Date.now(),lastRefresh:Date.now()};
    }else if(kind==='residential'){
      const gateway={host:String(payload.server??'').trim(),port:+payload.port,scheme:payload.scheme??'socks5',account:String(payload.username??''),password:String(payload.password??''),
        mode:payload.sessionMode??'provider',region:String(payload.region??'').toUpperCase(),state:String(payload.regionState??''),duration:+payload.duration||30};
      if(!['provider','rotating','sticky'].includes(gateway.mode))throw new Error('请选择会话方式');
      if(gateway.mode==='provider')fields=address(payload);
      else if(existing?.gateway&&JSON.stringify(existing.gateway)===JSON.stringify(gateway))fields=address({...existing,scheme:existing.tls?'https':existing.type});
      else fields=residentialNode(gateway).nodes[0];
      extra={gateway};
    }else fields=address(payload);
    const landing={...fields,...extra,id:existing?.id??randomUUID(),name,kind,tls:!!fields.tls};
    const inUse=!!existing&&data.chain.enabled&&[data.chain.landing,...(data.chain.hops??[])].some(p=>p?.id===existing.id);
    signal?.throwIfAborted();
    await s.transaction(state=>install(state,landing),{apply:inUse,signal});return landing.id;
  }
  async refresh(id,signal){
    const s=this.service,l=s.vault.data.landings.find(p=>p.id===id);if(!l)throw new Error('此落地已删除');
    const used=s.vault.data.chain.enabled&&[s.vault.data.chain.landing,...(s.vault.data.chain.hops??[])].some(p=>p?.id===id);
    if(l.gateway?.mode==='sticky'){
      const n=residentialNode(l.gateway).nodes[0];return s.transaction(data=>install(data,{...l,username:n.username,lastRefresh:Date.now()}),{apply:used,signal});
    }
    if(!l.feed)throw new Error('此落地没有可刷新的提取 API');
    try{
      const endpoints=await this.fetchFeed(l.feed,signal);signal?.throwIfAborted();
      return await s.transaction(data=>install(data,{...l,...endpoints[0],endpoints,lastRefresh:Date.now(),lastAttempt:Date.now(),error:''}),{apply:used,signal});
    }catch(e){
      if(signal?.aborted)throw e;
      const current=s.vault.data.landings.find(p=>p.id===id);if(current){current.lastAttempt=Date.now();current.error='提取失败，继续使用上次端点';await s.vault.save();s.emit('change');}throw e;
    }
  }
  async refreshDue(signal){
    for(const l of this.service.vault.data.landings){
      if(signal.aborted)return;
      if(l.feed?.interval>0&&Date.now()-(l.lastAttempt??0)>=l.feed.interval*60000)await this.refresh(l.id,signal).catch(()=>{});
    }
  }
  select(payload,signal){
    const s=this.service,data=s.vault.data,ids=payload.ids;
    if(!['priority','auto'].includes(payload.strategy)||!Array.isArray(ids)||ids.length!==new Set(ids).size)throw new Error('落地选择或顺序无效');
    const hops=ids.map(id=>data.landings.find(l=>l.id===id));
    if(hops.some(l=>!l)||(payload.enabled&&!hops.length))throw new Error('请选择至少一个可用落地');
    return s.transaction(d=>{
      let front=d.chain.upstream;
      if(!front){front=autoFront;d.frontChoice={mode:'auto'};}
      else if(!d.frontChoice){d.frontChoice=front===autoFront?{mode:'auto'}:{mode:'node',name:front,...(d.chain.upstreamProvider?{provider:d.chain.upstreamProvider}:{})};}
      d.chain={...d.chain,enabled:!!payload.enabled,upstream:front,routeAll:true,routeGroup:'',strategy:payload.strategy,hops:hops.map(routeEntry),landing:hops[0]?routeEntry(hops[0]):d.chain.landing};
      d.activeLandingId=hops[0]?.id??null;delete d.selections['WZ 落地出口'];
    },{signal});
  }
  remove(id,signal){
    const s=this.service,data=s.vault.data;
    if(!data.landings.some(l=>l.id===id))throw new Error('此落地已删除');
    const used=(data.chain.hops??[]).some(l=>l.id===id)||data.activeLandingId===id||data.chain.landing?.id===id;
    return s.transaction(d=>{
      d.landings=d.landings.filter(l=>l.id!==id);
      if(!used)return;
      d.chain.hops=(d.chain.hops??[]).filter(l=>l.id!==id);
      const next=poolMode(d.chain)?d.chain.hops[0]:d.chain.hops.at(-1);
      d.activeLandingId=next?.id??null;d.chain.landing=next??{type:'socks5',server:'',port:1080,username:'',password:'',tls:false};
      if(!next||!poolMode(d.chain))d.chain.enabled=false;
    },{apply:used,signal});
  }
}
