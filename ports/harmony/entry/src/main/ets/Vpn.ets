import {vpnExtension,VpnExtensionAbility} from '@kit.NetworkKit'
import {Want} from '@kit.AbilityKit'
import {fileIo as fs} from '@kit.CoreFileKit'
import native from 'libwzbridge.so'
import {read,remove,prepare} from './Storage'

export default class Vpn extends VpnExtensionAbility {
  private conn?:vpnExtension.VpnConnection
  private timer:number=-1
  private ended:boolean=false
  onCreate(want:Want):void { this.start().catch(()=>this.end()) }
  private async start():Promise<void>{
    const base=this.context.filesDir
    const config=await read(base+'/start.wz')
    remove(base+'/start.wz')
    if(!config)throw new Error('No pending connection')
    const home=await prepare(base,'live',this.context.resourceManager)
    const vpn=vpnExtension.createVpnConnection(this.context)
    this.conn=vpn
    const settings:vpnExtension.VpnConfig={
      addresses:[{address:{address:'172.19.0.1',family:1},prefixLength:30}],
      dnsAddresses:['172.19.0.2'],mtu:1400,
      routes:[{interface:'tun0',destination:{address:{address:'0.0.0.0',family:1},prefixLength:0},
        gateway:{address:'0.0.0.0',family:1},hasGateway:false,isDefaultRoute:true}],
      blockedApplications:['app.wz.clash']
    }
    const fd=await vpn.create(settings)
    if(this.ended||fd<=0)throw new Error('VPN unavailable')
    await native.call('start',config,home,fd)
    if(this.ended){await native.call('stop','','',0);return}
    const beat=():void=>{
      const f=fs.openSync(base+'/active',fs.OpenMode.WRITE_ONLY|fs.OpenMode.CREATE|fs.OpenMode.TRUNC)
      try {fs.writeSync(f.fd,Date.now().toString())}finally{fs.closeSync(f)}
    }
    beat()
    this.timer=setInterval(beat,1500)
  }
  private end():void{
    this.ended=true
    if(this.timer!==-1)clearInterval(this.timer)
    remove(this.context.filesDir+'/active')
    native.call('stop','','',0).catch(()=>{})
    this.conn?.destroy().catch(()=>{})
    this.conn=undefined
  }
  onDestroy():void {this.end()}
}
