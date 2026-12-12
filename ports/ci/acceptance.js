// Compiled only into the isolated simulator test bundle by the CI harness.
const results = [];
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const until=async(test,label,limit=30000)=>{
  const end=Date.now()+limit;
  while(Date.now()<end){
    if(await test()){results.push(label);return}
    if(document.querySelector('.error-banner'))throw Error(label);
    await sleep(120);
  }
  throw Error(label);
};
const q=s=>document.querySelector(s);
const click=s=>{const node=q(s);if(!node||node.disabled)throw Error('cannot press '+s);node.click()};
const check=async(name)=>{
  await sleep(300);
  for(const selector of ['main','.app','.drawer[open]','.node-browser','.route-panel','.mode-options','.settings-block']){
    const node=q(selector);
    if(node&&node.clientWidth&&node.scrollWidth>node.clientWidth+2)throw Error('overflow '+selector);
  }
  results.push(name);
};
let phase='boot';
try{
  await until(()=>q('.power-control'),'loaded');
  const local=document.documentElement.dataset.native==='ios-lite';
  if(q('.mode-options').children.length!==(local?3:4))throw Error('mode count');
  await check('home');
  phase='import';
  click('.power-control');
  await until(()=>q('#subscription-link'),'add');
  const input=q('#subscription-link');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'http://127.0.0.1:29187/subscription');
  input.dispatchEvent(new Event('input',{bubbles:true}));
  await until(()=>q('.add-sub .primary:enabled'),'form');
  click('.add-sub .primary');
  await until(()=>q('.vendor-row'),'imported',40000);
  await check('subscriptions');
  click('nav button:last-child');
  await until(()=>q('#mixed-port'),'port');
  await check('settings');
  click('nav button:first-child');
  await until(()=>q('#front-node:enabled'),'nodes');
  click('#front-node');await until(()=>q('.pick-node'),'picker');
  click('.pick-node');await sleep(200);
  await check('front');
  click('.node-picker .drawer-footer .primary');
  await until(()=>!q('dialog[open]'),'front applied');
  click('.action-exits');await until(()=>q('.add-exit'),'exits');
  click('.add-exit');await until(()=>q('.source-tabs'),'editor');
  await check('exit editor');click('.drawer-heading .icon-button');
  await until(()=>!q('dialog[open]'),'editor closed');
  click('.theme-picker button:last-child');await until(()=>document.documentElement.dataset.theme==='dark','dark');
  phase='connect';
  if(local){
    click('.power-control');
    await until(async()=> (await window.wz.state()).runtime.network==='online','local proxy online',45000);
    const port=(await window.wz.state()).runtime.port;
    await check('connected');
    return JSON.stringify({ok:true,local,port,results});
  }
  return JSON.stringify({ok:true,local,results});
}catch(e){
  return JSON.stringify({ok:false,phase,step:e.message,results,alert:document.querySelector('[role=alert]')?.innerText?.slice(0,100)});
}
