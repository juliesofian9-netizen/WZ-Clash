import {webview} from '@kit.ArkWeb'
import {common,Want} from '@kit.AbilityKit'
import {fileIo as fs} from '@kit.CoreFileKit'
import {vpnExtension} from '@kit.NetworkKit'
import native from 'libwzbridge.so'
import {save,read,remove,prepare} from '../Storage'

class Args {
  text:string=''
  preview:boolean=false
  config:string=''
  url:string=''
}
class Message {
  id:string=''
  action:string=''
  args:Args=new Args()
}
const want:Want={bundleName:'app.wz.clash',abilityName:'Vpn'}
class Host {
  controller:webview.WebviewController
  ctx:common.UIAbilityContext
  constructor(controller:webview.WebviewController,ctx:common.UIAbilityContext){
    this.controller=controller
    this.ctx=ctx
  }
  platform():string{return 'harmony'}
  post(raw:string):void{
    const msg:Message=JSON.parse(raw) as Message
    const id=JSON.stringify(msg.id)
    this.handle(msg.action,msg.args).then((value:string)=>{
      this.controller.runJavaScript('window.wzReply({id:'+id+',data:'+value+'})')
    }).catch(()=>{
      this.controller.runJavaScript('window.wzReply({id:'+id+',error:"操作失败，请检查网络、订阅和 VPN 授权"})')
    })
  }
  private active():boolean{
    const path=this.ctx.filesDir+'/active'
    try{return fs.accessSync(path)&&Date.now()-Number(fs.readTextSync(path))<5500}catch{return false}
  }
  private async handle(action:string,args:Args):Promise<string>{
    const dir=this.ctx.filesDir
    switch(action){
      case 'load':return JSON.stringify(await read(dir+'/settings.wz'))
      case 'save':await save(dir+'/settings.wz',args.text);break
      case 'http':return native.call('http',JSON.stringify(args),'',0)
      case 'validate':await native.call(action,args.config,await prepare(dir,'preview',this.ctx.resourceManager),0);break
      case 'start':
        if(args.preview){
          await native.call('start',args.config,await prepare(dir,'preview',this.ctx.resourceManager),0)
        }else{
          remove(dir+'/active')
          await save(dir+'/start.wz',args.config)
          try{
            await vpnExtension.startVpnExtensionAbility(want)
            for(let i=0;i<120;i++){
              if(this.active())return 'true'
              await new Promise<void>(resolve=>setTimeout(resolve,200))
            }
            throw new Error('VPN timeout')
          }finally{remove(dir+'/start.wz')}
        }
        break
      case 'status':return this.active()?'true':'false'
      case 'cancel':
      case 'stop':
        if(args.preview||action==='cancel')await native.call('stop','','',0)
        if(!args.preview){
          remove(dir+'/start.wz')
          await vpnExtension.stopVpnExtensionAbility(want).catch(()=>{})
          if(this.active())throw new Error('VPN still active')
        }
        break
      case 'ready':return JSON.stringify(AppStorage.get<string>('wzLink')??'')
      case 'open':
        if(!['https://sub.wanzhao.top/','https://cliproxy.com/zh/sign-in/','https://cliproxy.com/zh/pricing/static-isp/','https://help.cliproxy.com/zh/static/used'].includes(args.url))throw new Error('Invalid URL')
        await this.ctx.startAbility({action:'ohos.want.action.viewData',uri:args.url})
        break
      default:throw new Error('Unknown operation')
    }
    return 'true'
  }
}
@Entry
@Component
struct Index {
  private controller:webview.WebviewController=new webview.WebviewController()
  private bridge:Host=new Host(this.controller,getContext(this) as common.UIAbilityContext)
  @StorageLink('wzLink') @Watch('incoming') link:string=''
  incoming():void{this.controller.runJavaScript('window.wzLink?.('+JSON.stringify(this.link)+')')}
  onBackPress():boolean{
    this.controller.runJavaScript('window.wzBack()').then((handled:string)=>{
      if(handled!=='true')this.bridge.ctx.moveAbilityToBackground()
    })
    return true
  }
  build(){
    Stack() {
      Web({src:$rawfile('www/index.html'),controller:this.controller})
        .width('100%').height('100%').javaScriptAccess(true).fileAccess(false).domStorageAccess(false)
        .javaScriptProxy({object:this.bridge,name:'WZNative',methodList:['post','platform'],controller:this.controller})
        .onLoadIntercept(event=>{
          const url=event.data.getRequestUrl()
          return !url.startsWith('resource://') && !url.startsWith('file:///')
        })
    }.width('100%').height('100%')
  }
}
