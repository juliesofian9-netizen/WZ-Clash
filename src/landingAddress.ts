import type {Landing} from './types';

export function normalizeLandingAddress(value:Landing):Landing{
  const next={...value,server:value.server.trim(),name:value.name.trim()};
  const combined=next.server.match(/^(\[[^\]]+\]|[^:\s/]+):(\d+):([^:\s]+):(.+)$/);
  if(combined){
    next.server=combined[1].replace(/^\[|\]$/g,'');next.port=Number(combined[2]);
    next.username=combined[3];next.password=combined[4];
    return next;
  }
  if(/^(https?|socks5):\/\//i.test(next.server)){
    const url=new URL(next.server);
    if(url.search||url.hash||(url.pathname&&url.pathname!=='/'))throw new Error('代理链接不能包含路径或查询参数');
    next.type=url.protocol==='socks5:'?'socks5':'http';
    next.server=url.hostname.replace(/^\[|\]$/g,'');
    next.port=+url.port||(url.protocol==='https:'?443:url.protocol==='http:'?80:1080);
    next.tls=url.protocol==='https:';
    if(url.username)next.username=decodeURIComponent(url.username);
    if(url.password)next.password=decodeURIComponent(url.password);
  }else{
    const match=next.server.match(/^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/);
    if(match){next.server=match[1]||match[2];next.port=+match[3];}
  }
  return next;
}
