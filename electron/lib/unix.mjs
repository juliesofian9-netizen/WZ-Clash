import {execFile} from 'node:child_process';
import {promisify,isDeepStrictEqual} from 'node:util';
import {readlink,readFile} from 'node:fs/promises';
const invoke=promisify(execFile);
const run=async(file,...args)=>(await invoke(file,args,{timeout:12000,env:{...process.env,LANG:'C',LC_ALL:'C'}})).stdout.trim();
export const coreFile=process.platform==='win32'?'mihomo.exe':'mihomo';
export async function unixIdentity(action,{pid,startedAt}){
  if(!Number.isSafeInteger(pid)||pid<=1)throw Error('无效的进程标识');
  const linux=process.platform==='linux';
  const executable=linux?await readlink('/proc/'+pid+'/exe'):await run('/bin/ps','-ww','-p',String(pid),'-o','comm=');
  const birth=linux?(await readFile('/proc/'+pid+'/stat','utf8')).split(') ').at(-1).split(' ')[19]:
    await run('/bin/ps','-p',String(pid),'-o','lstart=');
  if(!birth||!executable)throw Error('进程已退出');
  if(action==='identity')return {executable,startedAt:birth,pid};
  if(action==='kill-owned'&&startedAt===birth&&executable.endsWith('/'+coreFile)){
    process.kill(pid,'SIGTERM');return {ok:true};
  }
  throw Error('内核进程已变化');
}
const unquote=s=>s.replace(/^['"]|['"]$/g,'');
const snapshot=raw=>{
  const {rows}=raw;
  const active=rows.filter(r=>r.on);
  const endpoints=new Set(active.map(r=>r.host+':'+r.port));
  return {raw,ProxyEnable:{value:active.length?1:0},ProxyServer:{value:endpoints.size===1?[...endpoints][0]:''},AutoConfigURL:{exists:raw.auto,value:raw.auto?'auto':''}};
};
function gnome(exec){
  const base='org.gnome.system.proxy';
  const g=(verb,sub,key,...rest)=>exec('/usr/bin/gsettings',verb,base+sub,key,...rest);
  return {
    async read(){
      const mode=unquote(await g('get','','mode'));
      if(!['auto','manual','none'].includes(mode))throw Error('未知的系统代理类型');
      const auth=(await g('get','.http','use-authentication'))==='true';
      const rows=await Promise.all(['.http','.https','.socks'].map(async kind=>{
        const host=await g('get',kind,'host'),port=await g('get',kind,'port');
        return {kind,host:unquote(host),port:Number(port),saved:host,on:mode==='manual'&&!!unquote(host)};
      }));
      return {mode,auth,auto:mode==='auto',rows};
    },
    async write(row){
      await g('set',row.kind,'host',row.saved);
      await g('set',row.kind,'port',String(row.port));
    },
    mode:value=>g('set','','mode',value)
  };
}
function mac(exec){
  const n=(...args)=>exec('/usr/sbin/networksetup',...args);
  async function current(){
    const iface=(await exec('/sbin/route','-n','get','default')).match(/interface:\s*(\S+)/)?.[1];
    const services=await n('-listnetworkserviceorder');
    const matches=[...services.matchAll(/^\(\d+\)\s+(.+)\n\(Hardware Port:.*?, Device: ([^)]+)\)/gm)];
    const name=matches.find(m=>m[2]===iface)?.[1].trim();
    if(!name||name.startsWith('-'))throw Error('找不到当前网络服务，请检查 Wi-Fi 或以太网');
    return name;
  }
  return {
    async read(service){
      service??=await current();
      if(typeof service!=='string'||!service||/^[-*]|\r|\n/.test(service))throw Error('本机网络服务名称无效');
      const [pac,discovery,...rows]=await Promise.all([
        n('-getautoproxyurl',service),n('-getproxyautodiscovery',service),
        ...['webproxy','securewebproxy','socksfirewallproxy'].map(async kind=>{
          const text=await n('-get'+kind,service);
          if(!/^Enabled:\s*(Yes|No)$/im.test(text))throw Error('无法读取当前系统代理');
          return {kind,service,on:/^Enabled:\s*Yes/im.test(text),host:text.match(/^Server:[ \t]*(.*)$/im)?.[1]??'',
            port:Number(text.match(/^Port:\s*(\d+)/im)?.[1]??0),auth:/Authenticated Proxy Enabled:\s*(1|Yes)/i.test(text)};
        })
      ]);
      return {service,auth:rows.some(r=>r.auth),rows,auto:/Enabled:\s*Yes/i.test(pac)||/:\s*On/i.test(discovery)};
    },
    async write(row){
      if(row.host&&row.port)await n('-set'+row.kind,row.service,row.host,String(row.port),'off');
      if(!row.on)await n('-set'+row.kind+'state',row.service,'off');
    }
  };
}
export function makeUnixProxy(os=process.platform,exec=run){
  const driver=os==='darwin'?mac(exec):gnome(exec);
  let owner;
  const restore=async lease=>{
    const before=lease.before.raw;
    const actual=await driver.read(before.service);
    let changed=false;
    if(actual.auth||actual.auto)return {changed};
    const owned=row=>row.host+':'+row.port===lease.endpoint;
    const full=actual.rows.every(owned);
    if(full&&driver.mode&&actual.mode==='manual'&&before.mode==='none')await driver.mode('none');
    for(const [i,row] of actual.rows.entries()){
      if(!owned(row))continue;
      await driver.write(before.rows[i]);changed=true;
    }
    owner=null;
    return {changed};
  };
  return async(action,lease)=>{
    if(action==='admin')return {admin:os==='linux'};
    if(action==='restore')return restore(lease);
    let raw;
    try{raw=await driver.read()}catch{throw Error(os==='darwin'?'无法读取 macOS 网络服务，请确认网络已连接':'需要 GNOME 设置服务和可用的桌面会话')}
    const state=snapshot(raw);
    if(action==='read'){
      if(owner&&state.ProxyServer.value===owner.endpoint&&raw.rows.every(r=>r.on))state.WZClashLease={value:owner.sessionId};
      return state;
    }
    if(action!=='apply'||lease.pacURL||!/^127\.0\.0\.1:\d+$/.test(lease.endpoint))throw Error('不支持的系统代理操作');
    if(!isDeepStrictEqual(lease.before.raw,raw))throw Error('系统代理在连接期间已变化');
    if(raw.auth||raw.auto)throw Error('当前网络使用认证或自动代理。为保留该配置，未接管系统代理。');
    const updated=[];
    try{
      for(const row of raw.rows){
        updated.push(row);
        await driver.write({...row,saved:"'127.0.0.1'",host:'127.0.0.1',port:Number(lease.endpoint.split(':')[1]),on:true});
      }
      if(driver.mode)await driver.mode('manual');
      const check=await driver.read();
      if(!check.rows.every(r=>r.on&&r.host+':'+r.port===lease.endpoint)||raw.service!==check.service)throw Error();
      owner=lease;
      return {changed:true};
    }catch{
      // Undo incomplete writes even if the port write failed after the host.
      const snapshot=await driver.read(raw.service);
      for(const row of updated){
        const current=snapshot.rows.find(r=>r.kind===row.kind);
        if(current?.host==='127.0.0.1'&&(current.port===row.port||current.host+':'+current.port===lease.endpoint))await driver.write(row);
      }
      if(driver.mode&&snapshot.mode==='manual')await driver.mode(raw.mode);
      throw Error('没有完成系统代理设置，请检查系统授权');
    }
  };
}
export const unixProxy=makeUnixProxy();
