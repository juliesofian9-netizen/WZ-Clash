import {scrypt as scryptCallback,randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';
import {promisify} from 'node:util';
const scrypt=promisify(scryptCallback),magic=Buffer.from('WZBACKUP2\n');
export async function encryptBackup(data,password){
  if(typeof password!=='string'||password.length<8||password.length>256)throw new Error('备份密码至少 8 位，最多 256 位');
  const salt=randomBytes(16),iv=randomBytes(12),key=await scrypt(password,salt,32,{N:32768,r:8,p:1,maxmem:128*1024*1024});
  const cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(magic);
  const encrypted=Buffer.concat([cipher.update(JSON.stringify({format:'WZ Clash',version:2,createdAt:new Date().toISOString(),data}),'utf8'),cipher.final()]);
  return Buffer.concat([magic,salt,iv,cipher.getAuthTag(),encrypted]);
}
export async function decryptBackup(bytes,password){
  if(!Buffer.isBuffer(bytes)||bytes.length<magic.length+45||bytes.length>128*1024*1024||!bytes.subarray(0,magic.length).equals(magic))throw new Error('不是有效的 WZ Clash 加密备份');
  try{
    let offset=magic.length;const salt=bytes.subarray(offset,offset+=16),iv=bytes.subarray(offset,offset+=12),tag=bytes.subarray(offset,offset+=16);
    const key=await scrypt(password,salt,32,{N:32768,r:8,p:1,maxmem:128*1024*1024}),decipher=createDecipheriv('aes-256-gcm',key,iv);decipher.setAAD(magic);decipher.setAuthTag(tag);
    const value=JSON.parse(Buffer.concat([decipher.update(bytes.subarray(offset)),decipher.final()]).toString('utf8'));
    if(value.format!=='WZ Clash'||value.version!==2||!Array.isArray(value.data?.profiles))throw new Error();
    return value.data;
  }catch{throw new Error('备份密码错误或文件已损坏，当前配置未改变');}
}
