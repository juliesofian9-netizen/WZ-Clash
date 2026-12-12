import {isIP} from 'node:net';
const booleans=new Set(['tun','systemProxy','autoUpdate','autoClean','startAtLogin','autoConnect','autoRecover','reconnectOnResume','closeToTray','allowLan','tcpConcurrent','unifiedDelay','tunStrictRoute']);
const enums={mode:['rule','global','direct'],theme:['system','light','dark'],proxyMode:['system','pac'],tunStack:['mixed','system','gvisor'],density:['comfortable','compact'],logLevel:['silent','error','warning','info','debug'],serviceMode:['auto','direct','service']};

export const connectionMode=settings=>settings.tun?'tun':settings.mode;

export function connectionSettings(mode){
  if(mode!=='tun'&&!enums.mode.includes(mode))throw new Error('连接方式无效');
  return {mode:mode==='tun'?'rule':mode,tun:mode==='tun',systemProxy:mode==='rule'||mode==='global',proxyMode:'system',allowLan:false};
}

export function updatedSettings(current,patch){
  const next={...current};
  for(const [key,value]of Object.entries(patch)){
    if(booleans.has(key)){if(typeof value!=='boolean')throw new Error(`${key} 必须是开关值`);}
    else if(enums[key]){if(!enums[key].includes(value))throw new Error(`${key} 选项无效`);}
    else if(key==='ipv6'||key==='sniffer'){if(value!==null&&typeof value!=='boolean')throw new Error('请选择继承、开启或关闭');}
    else if(key==='port'){if(value!==0&&(!Number.isInteger(value)||value<1024||value>65500))throw new Error('端口须为 1024–65500 的整数，留空表示自动选择');}
    else if(key==='tunMtu'){if(!Number.isInteger(value)||value<1280||value>9000)throw new Error('MTU 须为 1280–9000 的整数');}
    else if(key==='fontSize'){if(!Number.isInteger(value)||value<12||value>20)throw new Error('字号须为 12–20');}
    else if(key==='testTimeout'){if(!Number.isInteger(value)||value<1000||value>30000)throw new Error('测速超时须为 1000–30000 毫秒');}
    else if(['lanUsername','lanPassword','bypass'].includes(key)){if(typeof value!=='string'||/[\r\n]/.test(value)||value.length>(key==='bypass'?4096:256))throw new Error('认证或绕过列表格式无效');if(key==='lanUsername'&&value.includes(':'))throw new Error('用户名不能包含冒号');}
    else if(key==='bindAddress'){if(typeof value!=='string'||(value!==''&&value!=='*'&&!isIP(value)))throw new Error('绑定地址必须是 IP 地址或 *');}
    else if(key==='testUrl'){const url=new URL(value);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('测速 URL 必须是 HTTP / HTTPS');}
    else throw new Error('未知设置');
    next[key]=value;
  }
  if(next.allowLan&&(!next.lanUsername?.trim()||!next.lanPassword))throw new Error('开启局域网共享前，请设置访问用户名和密码');
  return next;
}
export const runtimeSettings=new Set(['port','mode','tun','systemProxy','proxyMode','bypass','allowLan','bindAddress','lanUsername','lanPassword','ipv6','sniffer','tcpConcurrent','unifiedDelay','logLevel','tunStack','tunMtu','tunStrictRoute','serviceMode']);
