"""Exercise the actual mobile renderer with a deterministic native test transport."""
import os,json
from pathlib import Path
from playwright.sync_api import sync_playwright
base=Path(__file__).resolve().parents[2]
out=base/'evidence/ports-2.4.0'
out.mkdir(exist_ok=True,parents=True)
origin='https://wz.test/'
def serve(route):
    file=base/'ports/mobile/www'/route.request.url.split('/')[-1]
    if file.is_file() and file.suffix in ['.html','.js','.css']:route.fulfill(path=file)
    else:route.abort()
bridge="""
window.WZNative={platform:()=> 'android',post(raw){
 const {id,action,args}=JSON.parse(raw);
 const data=action==='load'?'':action==='http'?{
   text:JSON.stringify({proxies:[{name:'北京 · 主节点',type:'http',server:'example.org',port:8888},{name:'平板·这是一条用于检查超长名称显示的备用节点',type:'socks5',server:'test.invalid',port:2345}]}),
   headers:{'content-disposition':'attachment; filename="Long-Vendor-Name-For-Layout-Checks.yaml"','subscription-userinfo':'total=1250000; download=12300'},status:200
 }:true;
 setTimeout(()=>window.wzReply({id,data}),5);
}};
"""
result=[]
with sync_playwright() as pw:
    browser=pw.chromium.launch(headless=True,executable_path=os.environ.get("WZ_CHROMIUM"))
    for width,height in [(320,568),(390,844),(844,390),(768,1024),(1024,768),(1366,900)]:
        ctx=browser.new_context(viewport={'width':width,'height':height},has_touch=True,is_mobile=True)
        page=ctx.new_page(); page.set_default_timeout(5500)
        errors=[];page.on("pageerror",lambda e:errors.append(str(e)))
        page.route('**/*',serve);page.add_init_script(bridge);page.goto(origin+'index.html')
        def tap(s):page.locator(s).first.tap()
        def snap(label):
            page.wait_for_timeout(230)
            overflow=page.evaluate("""()=>[...document.querySelectorAll('html,body,main,.app,.topbar,.page-heading,.route-panel,.status-panel,.drawer[open],.drawer-scroll,.picker-content,.node-tools,.node-browser,.node-result,.vendor-list,.source-form,.input-action,.settings-block,.mode-options,.switch-tabs,.source-scroll,.drawer-heading,.drawer-footer,.support-inner')].filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.className||e.tagName,e.clientWidth,e.scrollWidth])""")
            result.append(dict(width=width,height=height,screen=label,overflow=overflow,errors=errors[:]))
            if overflow or (width==390 and label in ['front','add','dark','settings','vendors']) or (width==1024 and label=='dark'):
                page.screenshot(path=str(out/f'web-{width}-{label}.png'))
            if overflow:print('overflow',width,label,overflow,flush=True)
        page.wait_for_selector('.power-control')
        snap('welcome');tap('.power-control');page.fill('#subscription-link','https://example.org/sub')
        tap('.add-sub .primary');page.wait_for_selector('.vendor-row');snap('vendors')
        tap('nav button:nth-child(1)');tap('#front-node');snap('front')
        tap('[data-mode=priority]');tap('.pick-node');snap('order');tap('.drawer-footer .primary')
        tap('.theme-picker button:last-child');page.wait_for_selector('html[data-theme=dark]');snap('dark')
        tap('.action-exits');snap('exits');tap('.add-exit');snap('add')
        tap('.source-tabs button:last-child');snap('subexit');tap('.drawer-heading .icon-button')
        tap('nav button:last-child');snap('settings')
        if page.locator('.reward-entry').count():
            tap('.reward-entry');page.wait_for_selector('canvas[data-ready=true]');snap('reward')
        else:
            assert page.locator('.support-credit a').get_attribute('href')=='https://sub.wanzhao.top/'
            tap('.theme-picker button:first-child');snap('setting-light')
        assert not errors,errors
        ctx.close()
    browser.close()
(out/'layout.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
print('view checks',len(result),'overflow',sum(bool(x['overflow']) for x in result))
assert not any(x['overflow'] for x in result)

