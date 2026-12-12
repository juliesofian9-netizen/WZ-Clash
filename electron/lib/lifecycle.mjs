import {isDeepStrictEqual} from 'node:util';

const retryDelays=[1500,3500,8000,15000,30000,60000];
const proxyIsActive=proxy=>proxy.ProxyEnable?.value===1||!!proxy.AutoConfigURL?.value;

export class ConnectionLifecycle {
  constructor(service,{checkInterval=25000,retryIntervals=retryDelays,monitor=true}={}) {
    this.service=service;
    this.checkInterval=checkInterval;
    this.retryIntervals=retryIntervals;
    this.monitor=monitor;
    this.revision=0;
    this.state={phase:'idle',attempt:0,retryAt:0};
  }
  update(phase,attempt=0,retryAt=0) {
    this.state={phase,attempt,retryAt};
    this.service.emit?.('change');
  }
  schedule(fn,delay) {
    clearTimeout(this.timer);
    const revision=this.revision;
    this.timer=setTimeout(()=>{if(revision===this.revision&&!this.service.closing)void fn(revision);},delay);
    this.timer.unref?.();
  }
  nextDelay(){
    const network=this.service.runtime.status.network;
    // An unverified restart should never wait for the previous session's timer.
    if(network==='unknown')return Math.min(this.checkInterval,350);
    if(network==='failed')return Math.min(this.checkInterval,this.visible?3500:8000);
    return this.visible?Math.min(this.checkInterval,10000):this.checkInterval;
  }
  setVisible(visible){
    if(this.visible===visible)return;
    this.visible=visible;
    const {runtime}=this.service;
    if(!this.monitor||!this.requested||this.suspendedNow||runtime.status.phase!=='running'||runtime.healthAbort||runtime.reloading)return;
    const age=Date.now()-(runtime.status.networkCheckedAt||0);
    this.schedule(revision=>this.check(revision),Math.max(250,this.nextDelay()-age));
  }
  connected() {
    const recovering=this.state.attempt>0;
    this.requested=true;
    this.revision++;
    this.update('idle');
    if(recovering)this.service.log('info','代理已自动接续');
    if(this.monitor)this.schedule(revision=>this.check(revision),this.nextDelay());
  }
  cancel() {
    this.requested=false;
    this.resumeRequested=false;
    this.recovery=undefined;
    this.revision++;
    clearTimeout(this.timer);
    this.update('idle');
  }
  settingsChanged() {
    if(this.service.vault.data.settings.autoRecover===false&&this.state.phase!=='idle')this.cancel();
  }
  async check(revision) {
    const {runtime}=this.service;
    if(revision!==this.revision||!this.requested||this.suspendedNow||this.service.closing)return;
    if(runtime.status.phase!=='running'){
      this.schedule(value=>this.check(value),this.checkInterval);
      return;
    }
    let retrySoon=false;
    try {
      if(runtime.reloading||runtime.healthAbort)retrySoon=true;
      else await runtime.checkConnectivity({background:true,timeout:3500});
    } catch {
      // The existing core keeps serving local traffic while the uplink is unavailable.
    }
    if(revision===this.revision&&this.requested&&!this.suspendedNow&&runtime.status.phase==='running'){
      const delay=retrySoon?Math.min(1200,this.checkInterval):this.nextDelay();
      this.schedule(value=>this.check(value),delay);
    }
  }
  fault(context) {
    if(!this.requested||this.service.closing||this.service.vault.data.settings.autoRecover===false)return;
    this.revision++;
    this.recovery=context;
    if(!this.suspendedNow)this.retry(1);
  }
  waitForUplink(port){
    this.requested=true;
    this.fault({port});
  }
  retry(attempt,blocked=false) {
    const delay=blocked?this.retryIntervals.at(-1):this.retryIntervals[Math.min(attempt-1,this.retryIntervals.length-1)];
    this.update(blocked?'blocked':'waiting',attempt,Date.now()+delay);
    this.schedule(revision=>this.tryRecovery(revision,attempt),delay);
  }
  async tryRecovery(revision,attempt) {
    const service=this.service;
    if(revision!==this.revision||!this.requested||this.suspendedNow||service.vault.data.settings.autoRecover===false)return;
    if(!service.active()){this.cancel();return;}
    let started=false;
    try {
      await service.enqueue(async signal=>{
        if(revision!==this.revision||!this.requested||this.suspendedNow||service.runtime.status.phase!=='stopped')return;
        if(!service.active()){this.cancel();return;}
        this.update('recovering',attempt);
        started=await this.autoConnect({...this.recovery,signal,quiet:true});
      },'connect');
    } catch (error) {
      if(revision!==this.revision||error.code==='WZ_CANCELLED')return;
      if(attempt===1||attempt===4)service.log('warn','自动接续正在等待网络或内核恢复：'+error.message);
      if(this.requested&&service.active())this.retry(attempt+1);
      return;
    }
    if(revision!==this.revision)return;
    if(!started&&this.requested&&service.active()&&service.runtime.status.phase==='stopped')this.retry(attempt+1,true);
  }
  suspended() {
    this.suspendedNow=true;
    this.resumeRequested=this.requested||this.service.runtime.status.phase==='running';
    clearTimeout(this.timer);
    this.service.runtime.cancelConnectivity();
  }
  async autoConnect({allowProxySnapshot,port,signal,quiet=false}={}) {
    const service=this.service;
    if(service.closing||!service.active()||service.runtime.status.phase!=='stopped')return false;
    const settings=service.vault.data.settings;
    let expectedProxy;
    if(settings.systemProxy||settings.tun) {
      expectedProxy=await service.proxyAdapter('read');
      if(proxyIsActive(expectedProxy)&&!isDeepStrictEqual(allowProxySnapshot,expectedProxy)) {
        if(!quiet)service.log('warn','检测到正在使用的其他代理，等待手动连接');
        return false;
      }
    }
    signal?.throwIfAborted();
    await service.command('connect',{},signal,{port,expectedProxy});
    return true;
  }
  async resumed() {
    const service=this.service;
    if(service.closing)return;
    this.suspendedNow=false;
    const requested=this.resumeRequested;
    this.resumeRequested=false;
    const resume=service.vault.data.settings.reconnectOnResume!==false;
    if(service.runtime.status.phase==='running') {
      try{await service.runtime.api('/version','GET',undefined,3000);}
      catch {
        if(!requested||!resume)return;
        const lease=service.runtime.lease?.lease,proxy=await service.proxyAdapter('read');
        const stillOwned=lease&&proxy.WZClashLease?.value===lease.sessionId&&(lease.pacURL?proxy.AutoConfigURL?.value===lease.pacURL:proxy.ProxyEnable?.value===1&&proxy.ProxyServer?.value===lease.endpoint);
        const port=service.runtime.status.port;
        await service.runtime.stop();
        const context={port,allowProxySnapshot:stillOwned?lease.before:undefined};
        try {if(await this.autoConnect(context))return;}
        catch(error){service.log('warn','唤醒后尚未恢复连接：'+error.message);}
        this.fault(context);
        return;
      }
      Object.assign(service.runtime.status,{network:'unknown',networkCheckedAt:0});
      await service.runtime.poll();
      service.emit?.('change');
      if(this.monitor&&this.requested)this.schedule(revision=>this.check(revision),1200);
    } else if(requested&&resume) {
      try {if(await this.autoConnect(this.recovery))return;}
      catch(error){service.log('warn','唤醒后尚未恢复连接：'+error.message);}
      this.fault(this.recovery??{});
    }
  }
}
