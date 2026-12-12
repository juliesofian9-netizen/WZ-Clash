import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {setTimeout as pause} from 'node:timers/promises';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {config,httpProxy,authSocksProxy,listen,close,proxyGet} from '../test/helpers.mjs';
import {defaults} from '../electron/lib/storage.mjs';
import {systemProxy} from '../electron/lib/sysproxy.mjs';

export async function smoke({service,win,evidenceDir,reportName='desktop-smoke.json'}){
  await fs.mkdir(evidenceDir,{recursive:true});
  const report={date:new Date().toISOString(),checks:[],screenshots:[],ok:false};
  const original=await systemProxy('read'),isolated=await service.proxyAdapter('read');
  const hosts={'wz-workspace.test':'127.0.0.1'},front=await httpProxy(hosts),first=await authSocksProxy(hosts),second=await authSocksProxy(hosts);
  let requests=0,offline=false;
  const feedback=typeof service.workspaceState==='function';
  const origin=http.createServer((req,res)=>{
    if(req.url.startsWith('/subscription/')){
      const tag=req.url.split('/').at(-1).split('?')[0],name='测试订阅 '+tag;
      res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(name+'.yaml'));
      res.setHeader('subscription-userinfo','upload=1024; download=2048; total=8388608');
      const nodes=['测试节点','线路 '+tag].map(n=>({name:n,type:'http',server:'127.0.0.1',port:front.port}));
      return res.end(config(nodes,{'proxy-groups':[{name:'GLOBAL',type:'select',proxies:['选择','DIRECT']},{name:'选择',type:'select',proxies:nodes.map(n=>n.name)}],rules:['MATCH,选择']}));
    }
    if(req.url==='/api'){requests++;return res.end('socks5://fixture-user:fixture-secret@127.0.0.1:'+second.port);}
    if(req.url==='/health'){if(offline)return req.socket.destroy();return res.writeHead(204).end();}
    res.end('WZ desk transfer');
  });
  const port=await listen(origin),q=JSON.stringify;
  const js=s=>win.webContents.executeJavaScript(s,true);
  const wait=async(fn,label='state',ms=20000)=>{const until=Date.now()+ms;while(Date.now()<until){if(await fn())return;await pause(70);}throw Error('Desktop wait expired: '+label);};
  const use=async expr=>{await wait(()=>js('!!('+expr+')&&!('+expr+').disabled'),expr);await js('('+expr+').click()');};
  const button=(text,scope='document')=>use('Array.from('+scope+'.querySelectorAll("button")).find(b=>b.textContent.trim()==='+q(text)+')');
  const nav=async name=>{await use('Array.from(document.querySelectorAll(".nav-item")).find(b=>b.querySelector("span")?.textContent==='+q(name)+')');await wait(()=>js('document.querySelector("h1")?.textContent==='+q(name)),name);};
  const set=async(expr,value)=>{await wait(()=>js('!!('+expr+')&&!('+expr+').disabled'),expr);await js('(()=>{const e='+expr+';const C=e.tagName==="TEXTAREA"?HTMLTextAreaElement:e.tagName==="SELECT"?HTMLSelectElement:HTMLInputElement;Object.getOwnPropertyDescriptor(C.prototype,"value").set.call(e,'+q(String(value))+');e.dispatchEvent(new Event(e.tagName==="SELECT"?"change":"input",{bubbles:true}));})()');};
  const field=(name,value)=>set('Array.from(document.querySelectorAll(".source-form label.field")).find(l=>l.childNodes[0]?.textContent.trim()==='+q(name)+')?.querySelector("input,select,textarea")',value);
  const shot=async name=>{await pause(170);const png=await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});await fs.writeFile(path.join(evidenceDir,name+'.png'),png.toPNG());report.screenshots.push(name+'.png');};
  const check=name=>report.checks.push(name);
  try{
    service.vault.data=defaults();await service.vault.save();await service.command('settings',{theme:'light',testUrl:'http://wz-workspace.test:'+port+'/health',testTimeout:1300});
    service.runtime.verifyBeforeTakeover=true;
    // Keep all health checks on the loopback fixture, including during outage.
    service.runtime.connectivityURLs=()=>[service.vault.data.settings.testUrl];
    if(feedback){service.lifecycle.monitor=true;service.lifecycle.setVisible(true);}
    service.emit('change');
    await wait(()=>js('!!document.querySelector(".power-control")'),'proxy page');
    if(await js('!!document.querySelector(".support-credit")')){
      const support=await js('document.querySelector(".support-credit a").href');
      assert.equal(support,JSON.parse(await fs.readFile(new URL('../package.json',import.meta.url),'utf8')).wzSupportSite);
      assert.equal(await js('document.querySelector(".support-credit a").textContent'),'晚照云');
      assert.equal(await js('document.querySelector(".support-credit a").target'),'_blank');
      await shot('welcome');
      for(const [name,id] of [['月 · 清辉','dark'],['跟随系统','system'],['日 · 朝晖','light']]){
        await use('document.querySelector('+q('[aria-label="'+name+'"]')+')');
        await wait(()=>js('document.documentElement.dataset.theme==='+q(id)),'theme '+id);
        assert.equal(service.vault.data.settings.theme,id);
      }
      check('Wanzhao technical support, daylight, moonlight and system appearance');
      const bytes=await fs.readFile(new URL('../assets/reward.rgba.gz',import.meta.url)).catch(e=>{if(e.code!=='ENOENT')throw e;});
      if(bytes||await js('!!document.querySelector(".reward-entry")')){
        const expected=bytes?createHash('sha256').update(gunzipSync(bytes)).digest('hex'):null;
        const renderReward=async name=>{
          await use('document.querySelector(".reward-entry")');
          await wait(()=>js('!!document.querySelector(".reward-dialog[open] canvas[data-ready=true]")||document.querySelector(".reward-dialog[open] img")?.naturalWidth>0'),'reward code');
          const view=await js(`(async()=>{
            const dlg=document.querySelector('.reward-dialog[open]'),el=dlg.querySelector('canvas,img');
            const box=el.getBoundingClientRect(),frame=dlg.getBoundingClientRect();
            const canvas=el.tagName==='CANVAS';
            const data=canvas?el.getContext('2d').getImageData(0,0,el.width,el.height).data:null;
            const digest=canvas?Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),n=>n.toString(16).padStart(2,'0')).join(''):null;
            return {digest,local:canvas||!/^https?:/.test(el.src),width:box.width,height:box.height,
              native:canvas?el.width:el.naturalWidth,visible:box.x>=0&&box.y>=0&&box.right<=innerWidth&&box.bottom<=innerHeight&&
              box.bottom<=frame.bottom&&box.right<=frame.right&&dlg.scrollHeight<=dlg.clientHeight+1};
          })()`);
          assert.ok(view.local&&view.visible&&view.width>=225&&Math.abs(view.width-view.height)<1,JSON.stringify(view));
          if(expected)assert.equal(view.digest,expected);
          (report.reward??={})[name]=view;
          await shot(name);
          await use('document.querySelector(".reward-dialog .icon-button")');
          await wait(()=>js('!document.querySelector("dialog[open]")'));
          if(expected)await wait(()=>js('!document.querySelector(".reward-dialog canvas")'));
        };
        await renderReward('reward-light');
        await buttonByTheme('月 · 清辉','dark');win.setSize(680,540);
        await service.command('settings',{fontSize:20});await pause(180);
        await renderReward('reward-dark-compact');
        win.setSize(980,740);await service.command('settings',{fontSize:14});
        await buttonByTheme('日 · 朝晖','light');
        check('local appreciation code verified at both sizes, exact source pixels and no clipping');
      }
    }
    assert.deepEqual(await js('Array.from(document.querySelectorAll(".nav-item span"),e=>e.textContent)'),['代理','订阅','设置']);
    assert.equal(await js('typeof window.wz.importDropped'),'undefined');check('three routes; previous file and foreign-client import interfaces absent');
    assert.equal(service.nativeService,null);
    if(process.platform==='win32'){
    await button('TUN');await wait(()=>js('!!document.querySelector(".tun-service .primary:not(:disabled)")'),'TUN status');
    await shot('tun-service');
    let approved=false,called=0;
    service.nativeService={available:async()=>approved,verifyCore:async()=>{},install:async()=>{called++;return called===1?{cancelled:true}:{ok:approved=true}}};
    try{
      await button('一键安装服务');await wait(()=>js('document.querySelector(".tun-service").textContent.includes("已取消授权")'),'simulated cancel');
      await button('一键安装服务');await wait(()=>js('document.querySelector(".tun-service").textContent.includes("已就绪")'),'simulated install');
      assert.equal(called,2);assert.equal(service.runtime.status.phase,'stopped');
    }finally{service.nativeService=null;}
    await button('规则');await wait(()=>js('!document.querySelector(".tun-service")'));
    check('TUN install button, UAC cancellation, retry and verification with a mock service only');
    }else{
      const choices=await js('Array.from(document.querySelectorAll(".mode-options button"),b=>b.textContent)');
      assert.deepEqual(choices,process.platform==='darwin'?['规则','全局','直连']:['规则','全局','直连','TUN']);
      check('desktop connection modes match the installed host');
    }
    await use('document.querySelector(".action-exits")');await button('添加落地代理');
    await wait(()=>js('document.querySelectorAll(".isp-guide a").length===3'),'ISP help');
    const links=JSON.parse(await fs.readFile(new URL('../package.json',import.meta.url),'utf8')).wzIspLinks;
    assert.deepEqual(await js('Array.from(document.querySelectorAll(".isp-guide a"),a=>a.href)'),Object.values(links));
    await shot('add-isp');await button('粘贴地址');
    await field('完整代理地址','127.0.0.1:'+first.port+':fixture-user:fixture-secret');
    await button('保存落地');await wait(()=>js('!!document.querySelector(".exit-item")'));
    const emptyId=service.vault.data.landings[0].id;
    assert.equal(service.vault.data.landings[0].password,'fixture-secret');
    await button('应用','document.querySelector("dialog[open]")');await wait(()=>js('!document.querySelector("dialog[open]")'));
    assert.ok(service.vault.data.chain.enabled&&!service.active());
    await service.dispatch('removeExitSource',{id:emptyId});
    check('empty workspace can import ISP from a masked paste, login links are exact, application persists');
    await button('选择订阅');await wait(()=>js('!!document.querySelector("#subscription-link")'));
    await set('document.querySelector("#subscription-link")','http://127.0.0.1:'+port+'/subscription/A?token=fixture');await button('导入');
    await wait(()=>service.state().profiles.length===1);await service.serial;await wait(()=>js('document.querySelectorAll(".vendor-row").length===1&&!document.querySelector(".add-sub")'));
    await button('添加订阅');await set('document.querySelector("#subscription-link")','http://127.0.0.1:'+port+'/subscription/B');await button('导入');
    await wait(()=>js('document.querySelectorAll(".vendor-row").length===2&&!document.querySelector(".add-sub")'));await use('document.querySelectorAll(".vendor-choice input")[1]');
    await wait(()=>service.state().selectedProfileIds.length===2);await shot('subscriptions');check('two independent URL imports; multi-selection merges both suppliers');
    await nav('代理');await use('document.querySelector("#front-node")');
    await wait(()=>js('document.querySelectorAll(".pick-node").length===4'),'node list');
    const priorChoice=structuredClone(service.vault.data.frontChoice);
    await button('更新节点');await wait(()=>service.nodeChecks.last?.stage==='updated','node update');
    await wait(()=>js('!!document.querySelector(".test-nodes:not(:disabled)")'));
    await button('延迟测试');await wait(()=>service.nodeChecks.last?.stage==='done','batch delay',40000);
    await wait(()=>js('document.querySelectorAll(".probe-one[data-result=ok]").length===4'),'measurements');
    await service.serial;assert.deepEqual(service.vault.data.frontChoice,priorChoice);
    assert.equal(service.runtime.status.phase,'stopped');await shot('before-select');
    await use('document.querySelector(".sort-nodes")');
    await set('document.querySelector(".node-search input")','线路 A');
    await wait(()=>js('document.querySelectorAll(".pick-node").length===1'));
    await set('document.querySelector(".node-search input")','');
    check('refresh, test, sort and filter four nodes before making a selection; no connection change');
    await use('document.querySelector("[data-mode=priority]")');
    await use('document.querySelectorAll(".pick-node")[0]');await use('document.querySelectorAll(".pick-node")[1]');
    await shot('node-order');
    await button('应用','document.querySelector("dialog[open]")');await wait(()=>service.vault.data.frontChoice?.members?.length===2);
    await wait(()=>js('!document.querySelector("dialog[open]")'));check('rank multiple front nodes in the proxy page without a fourth navigation route');
    await use('document.querySelector("#front-node")');await use('document.querySelector("[data-mode=node]")');
    await use('Array.from(document.querySelectorAll(".pick-node")).find(el=>el.querySelector("strong").textContent==="测试节点")');
    await button('应用','document.querySelector("dialog[open]")');
    await wait(()=>service.vault.data.chain.upstream==='测试节点');await wait(()=>js('!document.querySelector("dialog[open]")'));
    check('all four nodes available offline, duplicate names isolated by supplier');
    await use('document.querySelector(".action-exits")');await button('添加落地代理');await button('使用订阅节点');
    await wait(()=>js('document.querySelectorAll(".sub-exit .pick-node").length===2'),'exit candidates');
    assert.equal(await js('document.querySelectorAll(".sub-exit .pick-node:disabled").length'),1);
    await button('延迟测试');await wait(()=>js('document.querySelectorAll(".sub-exit .probe-one[data-result=ok]").length===2'),'exit measurements',30000);
    await use('document.querySelector(".sub-exit .pick-node:not(:disabled)")');await shot('subscription-exit');
    await use('document.querySelector(".save-sub-exit")');await wait(()=>js('!!document.querySelector(".exit-item")'));
    await button('应用','document.querySelector("dialog[open]")');await wait(()=>js('!document.querySelector("dialog[open]")'));
    assert.equal(service.vault.data.chain.hops[0].subscription.name,'线路 A');
    await service.dispatch('removeExitSource',{id:service.vault.data.chain.hops[0].id});
    check('subscription landing is tested before selecting, excludes the selected front and applies by reference');
    await use('document.querySelector(".action-exits")');await shot('add-entry');await button('添加落地代理');await field('名称','主落地');await field('代理地址','127.0.0.1');await field('端口',first.port);await field('用户名','fixture-user');await field('密码','fixture-secret');await button('保存落地');
    await wait(()=>js('document.querySelectorAll(".exit-item").length===1'));
    await button('添加落地代理');await field('名称','流量出口');await field('来源类型','traffic');await field('提取 API 地址','http://127.0.0.1:'+port+'/api');await shot('traffic-api');await button('提取并保存');
    await wait(()=>js('document.querySelectorAll(".exit-item").length===2'));assert.equal(requests,1);
    await button('添加落地代理');await field('来源类型','residential');await field('会话方式','sticky');await wait(()=>js('document.querySelector(".source-form").textContent.includes("会话时长")'));await shot('residential');
    await button('返回落地列表');await use('document.querySelector("button[aria-label=\\"流量出口 上移\\"]")');await shot('exit-priority');await button('应用');
    await wait(()=>!win.isDestroyed()&&js('!document.querySelector("dialog[open]")'));assert.equal(service.vault.data.chain.hops[0].name,'流量出口');assert.equal(service.vault.data.chain.strategy,'priority');
    check('top-right exit drawer supports metered API, residential sessions, independent ordered choices and reordering');
    await shot('proxy-disconnected');await use('document.querySelector(".power-control")');await wait(()=>service.runtime.status.network==='online'&&service.runtime.status.phase==='running');await wait(()=>js('document.querySelector(".status-top h2").textContent==="已连接"'));
    assert.equal((await proxyGet(service.runtime.status.port,'http://wz-workspace.test:'+port+'/body')).body,'WZ desk transfer');
    assert.equal((await service.proxyAdapter('read')).ProxyServer.value,'127.0.0.1:'+service.runtime.status.port);
    await wait(()=>service.runtime.status.activeExitId!=null,'actual active exit');
    if(feedback){
      await use('document.querySelector("#front-node")');await use('document.querySelector("[data-mode=auto]")');
      await button('应用','document.querySelector("dialog[open]")');
      await wait(()=>service.vault.data.frontChoice?.mode==='auto'&&!!service.runtime.status.activeFront,'automatic front reported');
      await service.serial;
      await wait(()=>js('!!document.querySelector(".current-front")'),'current front shown');
      const picked=service.runtime.status.activeFront;
      assert.ok(service.workspaceState().fallbackCatalog.nodes.some(n=>n.name===picked));
      assert.ok((await js('document.querySelector(".current-front").textContent')).includes(picked));
      const previous=service.runtime.status.networkCheckedAt;
      await use('document.querySelector(".last-delay")');
      await wait(()=>service.runtime.status.networkCheckedAt>previous&&service.runtime.status.network==='online','manual health');
      await service.serial;
      check('actual selected front is shown, manual verification updates its timestamp');
      const core=service.runtime.child.pid;
      const started=Date.now();service.lifecycle.connected();offline=true;
      await wait(()=>js('document.querySelector(".status-top h2").textContent==="出口暂不可用"'),'foreground failure',24000);
      const warningMs=Date.now()-started;await shot('unreachable');
      const restoredAt=Date.now();offline=false;
      await wait(()=>js('document.querySelector(".status-top h2").textContent==="已连接"'),'foreground recovery',17000);
      const recoveryMs=Date.now()-restoredAt;
      assert.equal(service.runtime.child.pid,core);assert.equal(service.runtime.status.systemProxy,true);
      assert.equal((await proxyGet(service.runtime.status.port,'http://wz-workspace.test:'+port+'/body')).body,'WZ desk transfer');
      report.health={warningMs,recoveryMs,sameCore:true,checkScope:'local fixture only'};
      check('failed and recovered probes update the actual renderer without restarting the core');
    }
    await shot('proxy-connected');
    if(await js('!!document.querySelector(".theme-picker")')){
      await buttonByTheme('月 · 清辉','dark');await shot('proxy-night');
      if(feedback)await wait(()=>service.runtime.status.activeExitId!=null,'exit after front switch');
      await use('document.querySelector(".action-exits")');await shot('exit-night');
      if(feedback)assert.equal(await js('document.querySelectorAll(".active-exit").length'),1);
      await use('document.querySelector(".drawer-heading .icon-button")');
      await buttonByTheme('日 · 朝晖','light');
    }
    async function buttonByTheme(label,id){
      await use('document.querySelector('+q('[aria-label="'+label+'"]')+')');
      await wait(()=>js('document.documentElement.dataset.theme==='+q(id)));
    }
    await button('落地代理','document.querySelector(".page-heading")');await button('自动选择','document.querySelector(".switch-tabs")');await button('应用');
    await wait(()=>service.vault.data.chain.strategy==='auto'&&service.runtime.status.phase==='running');await service.serial;await wait(()=>js('!document.querySelector("dialog[open]")'));
    assert.equal((await service.runtime.api('/proxies/'+encodeURIComponent('WZ 落地出口'))).type,'URLTest');check('real core forwards the UI connection and hot-applies automatic exit selection');
    await use('document.querySelector(".power-control")');await wait(()=>service.runtime.status.phase==='stopped');await service.serial;assert.deepEqual(await service.proxyAdapter('read'),isolated);
    await nav('设置');assert.deepEqual(await js('Array.from(document.querySelectorAll(".settings-block h2"),e=>e.textContent)'),['本机代理端口','DNS 解析']);
    await set('document.querySelector("#mixed-port")','');await button('保存端口');await wait(()=>service.vault.data.settings.port===0);
    await set('document.querySelector("#dns-mode")','custom');await set('document.querySelector(".dns-servers textarea")','1.1.1.1\n9.9.9.9');await button('保存 DNS');await wait(()=>service.vault.data.resolverChoice?.servers?.length===2);
    if(feedback)await wait(()=>js('!!document.querySelector(".save-feedback")'),'DNS saved confirmation');
    await shot('settings');check('settings only contain port and DNS; automatic port and custom resolver persist');
    await nav('订阅');await use('document.querySelectorAll(".vendor-choice input")[0]');await wait(()=>service.state().selectedProfileIds.length===1);assert.equal(service.active().name,'测试订阅 B');
    if(await js('!!document.querySelector(".support-credit")')){
      const saved=service.active().id;
      service.lifecycle.retryIntervals=[60000];
      service.lifecycle.waitForUplink();
      if(feedback){
        await nav('代理');await wait(()=>js('document.querySelector(".status-copy p")?.textContent.includes("秒后重试")'),'countdown');
        await shot('retry-countdown');await nav('订阅');
      }
      await wait(()=>js('!!document.querySelector(".pending-banner")'));
      const locked=await js('(()=>{const c=document.querySelector(".vendor-choice input:checked");return c.disabled&&c.closest(".vendor-row").querySelector("[title=移除订阅]").disabled})()');
      assert.equal(locked,true);await shot('pending-retry');
      await button('取消接续');
      await wait(()=>js('!document.querySelector(".pending-banner")&&!document.querySelector(".vendor-choice input:checked").disabled'));
      assert.equal(service.active().id,saved);assert.equal(service.lifecycle.state.phase,'idle');
      check('last selected subscription cannot be unchecked or removed from the UI during recovery');
      await button('添加订阅');await set('document.querySelector("#subscription-link")','https://example.invalid/demo');
      await use('document.querySelector("[aria-label=显示链接]")');
      await use('document.querySelector("[aria-label=收起添加订阅]")');await button('添加订阅');
      assert.equal(await js('document.querySelector("#subscription-link").type'),'password');
      if(feedback){
        await use('document.querySelector("[aria-label=显示链接]")');
        const incoming='wzclash://install-config?url='+encodeURIComponent('https://example.invalid/other');
        win.webContents.send('wz:deepLink',incoming);
        await wait(()=>js('document.querySelector("#subscription-link")?.value==='+q(incoming)),'incoming draft');
        assert.equal(await js('document.querySelector("#subscription-link").type'),'password');
        assert.equal(service.state().profiles.length,2);
        check('an incoming deep link replaces a revealed draft in masked form without automatic import');
      }
      await use('document.querySelector("[aria-label=收起添加订阅]")');
      check('subscription draft is masked after closing and reopening');
    }
    await nav('代理');await service.command('settings',{theme:'dark',fontSize:18});win.setSize(700,570);await wait(()=>js('document.documentElement.dataset.theme==="dark"'));await shot('compact-dark');
    for(const name of ['代理','订阅','设置']){await nav(name);assert.equal(await js('document.documentElement.scrollWidth>innerWidth||document.querySelector("main").scrollWidth>document.querySelector("main").clientWidth+1'),false);}
    if(await js('!!document.querySelector(".theme-picker")')){
      await service.command('settings',{fontSize:20});win.setSize(680,540);
      for(const [index,name] of ['代理','订阅','设置'].entries()){
        await nav(name);await shot('compact-'+index);
        assert.equal(await js('[".topbar","main",".support-bar"].some(s=>{let el=document.querySelector(s);return el.scrollWidth>el.clientWidth+1})'),false);
        assert.equal(await js('document.querySelector(".theme-picker").getBoundingClientRect().right<=innerWidth-'+(process.platform==='win32'?138:0)),true);
      }
      check('three pages fit the minimum width, 20px text, native controls remain clear');
      if(feedback){
        await set('document.querySelector(".dns-servers textarea")','invalid address');
        await button('保存 DNS');
        await wait(()=>js('!!document.querySelector(".error-banner")'),'invalid DNS message');
        await js('window.dispatchEvent(new KeyboardEvent("keydown",{key:"1",ctrlKey:true,bubbles:true}))');
        await wait(()=>js('document.querySelector("h1")?.textContent==="代理"&&!document.querySelector(".error-banner")'),'clear stale DNS alert');
        check('keyboard navigation clears unrelated error banners');
      }
    }
    check('keyboard-accessible navigation and compact dark layout have no horizontal overflow');
    assert.deepEqual(await systemProxy('read'),original);report.liveProxyUnchanged=true;report.ok=true;
  }catch(e){report.error=String(e.stack??e);await shot('failure').catch(()=>{});}
  finally{await service.command('disconnect').catch(()=>{});await first.close();await second.close();await front.close();await close(origin);await fs.writeFile(path.join(evidenceDir,reportName),JSON.stringify(report,null,2));}
  return report;
}
