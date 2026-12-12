import {asset} from '@kit.AssetStoreKit'
import {cryptoFramework} from '@kit.CryptoArchitectureKit'
import {util} from '@kit.ArkTS'
import {fileIo as fs} from '@kit.CoreFileKit'
import {resourceManager} from '@kit.LocalizationKit'
import native from 'libwzbridge.so'

async function vaultKey(create:boolean):Promise<string> {
  const alias = new util.TextEncoder().encodeInto('wz-settings-v1')
  const query:asset.AssetMap = new Map()
  query.set(asset.Tag.ALIAS,alias)
  query.set(asset.Tag.RETURN_TYPE,asset.ReturnType.ALL)
  let secret:Uint8Array
  try {
    const items=await asset.query(query)
    if(!items.length)throw new Error('Missing key')
    secret=items[0].get(asset.Tag.SECRET) as Uint8Array
  }catch {
    if(!create)throw new Error('Key unavailable')
    secret=(await cryptoFramework.createRandom().generateRandom(32)).data
    const values:asset.AssetMap=new Map()
    values.set(asset.Tag.ALIAS,alias)
    values.set(asset.Tag.SECRET,secret)
    await asset.add(values)
  }
  return new util.Base64Helper().encodeToStringSync(secret)
}
export async function save(path:string,text:string):Promise<void>{
  const value=await native.call('seal',text,await vaultKey(!fs.accessSync(path)),0)
  const file=fs.openSync(path+'.new',fs.OpenMode.CREATE|fs.OpenMode.TRUNC|fs.OpenMode.WRITE_ONLY)
  try {fs.writeSync(file.fd,value);fs.fsyncSync(file.fd)}finally{fs.closeSync(file)}
  fs.renameSync(path+'.new',path)
}
export async function read(path:string):Promise<string>{
  if(!fs.accessSync(path))return ''
  return native.call('unseal',fs.readTextSync(path),await vaultKey(false),0)
}
export async function prepare(base:string,name:string,resources:resourceManager.ResourceManager):Promise<string>{
  const dir=base+'/'+name
  if(!fs.accessSync(dir))fs.mkdirSync(dir)
  for(const n of ['geoip.dat','geosite.dat','Country.mmdb','ASN.mmdb']){
    const path=dir+'/'+n
    if(fs.accessSync(path))continue
    const data=await resources.getRawFileContent('geo/'+n)
    const file=fs.openSync(path+'.new',fs.OpenMode.CREATE|fs.OpenMode.TRUNC|fs.OpenMode.WRITE_ONLY)
    try {fs.writeSync(file.fd,data.buffer)}finally{fs.closeSync(file)}
    fs.renameSync(path+'.new',path)
  }
  return dir
}
export function remove(path:string):void {if(fs.accessSync(path))fs.unlinkSync(path)}
