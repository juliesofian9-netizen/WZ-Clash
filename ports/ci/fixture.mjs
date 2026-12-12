// Isolated simulator fixture. No arbitrary destinations or saved credentials.
import http from 'node:http';
import net from 'node:net';
const server=http.createServer((req,res)=>{
  if(req.url==='/subscription'){
    console.log('subscription');
    res.setHeader('content-disposition','attachment; filename="WZ-Lab.yaml"');
    res.setHeader('subscription-userinfo','total=1073741824; download=12582912');
    res.end(JSON.stringify({
      proxies:['Test A','Test B'].map(name=>({name,type:'http',server:'127.0.0.1',port:29187})),
      rules:['MATCH,Test A']
    }));
  }else if(req.url==='/health'){res.end('ready')}
  else if(req.url==='http://wz.test/accepted'||req.url==='http://203.0.113.77:8080/'){console.log('loopback-http');res.end('WZ-OK')}
  else {res.writeHead(404);res.end()}
});
server.on('connect',(req,client,head)=>{
  const host=req.url.split(':')[0];
  if(req.url==='203.0.113.77:8080'){
    client.write('HTTP/1.1 200 OK\r\n\r\n');
    client.once('data',()=>{console.log('tunnel-verified');client.end('HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nWZ-OK')});
    client.on('error',()=>{});return;
  }
  if(!['www.gstatic.com:443','cp.cloudflare.com:443','www.google.com:443'].includes(req.url)){client.destroy();return}
  const peer=net.connect(443,host,()=>{
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if(head.length)peer.write(head);
    client.pipe(peer).pipe(client);
  });
  peer.on('error',()=>client.destroy());client.on('error',()=>peer.destroy());
  peer.setTimeout(10000,()=>peer.destroy());
});
server.listen(29187,'127.0.0.1');
