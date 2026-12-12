import http from 'node:http';
import {randomBytes} from 'node:crypto';
export function pacScript(port,bypass=''){
  if(!Number.isInteger(port)||port<1||port>65535)throw new Error('PAC 代理端口无效');
  const patterns=bypass.split(/[;,\n]/).map(s=>s.trim()).filter(s=>s&&s!=='<local>');
  if(patterns.length>200||patterns.some(s=>s.length>255))throw new Error('PAC 绕过列表过长');
  return `function FindProxyForURL(url, host) {\n  if (isPlainHostName(host) || host === "localhost" || host === "::1") return "DIRECT";\n  var bypass = ${JSON.stringify(patterns)};\n  for (var i = 0; i < bypass.length; i++) if (shExpMatch(host, bypass[i])) return "DIRECT";\n  return "PROXY 127.0.0.1:${port}; SOCKS5 127.0.0.1:${port}";\n}\n`;
}
export class PacServer{
  async start(port,bypass){
    const body=pacScript(port,bypass),key=`/pac/${randomBytes(24).toString('hex')}.pac`;
    this.server=http.createServer((req,res)=>{if(req.method!=='GET'||req.url!==key){res.writeHead(404);res.end();return;}res.writeHead(200,{'Content-Type':'application/x-ns-proxy-autoconfig','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(body);});
    await new Promise((resolve,reject)=>{this.server.once('error',reject);this.server.listen(0,'127.0.0.1',resolve);});
    this.url=`http://127.0.0.1:${this.server.address().port}${key}`;return this.url;
  }
  async close(){if(!this.server)return;this.server.closeAllConnections?.();await new Promise(resolve=>this.server.close(resolve));this.server=null;}
}
