import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {temp} from './helpers.mjs';
import {LogStore} from '../electron/lib/log-store.mjs';
import {verifyManifest} from '../electron/lib/integrity.mjs';
import {redact} from '../electron/lib/storage.mjs';

test('invalid manifest cannot be accepted even if empty or well-formed',async()=>{
 const pub=await fs.readFile(new URL('../assets/wz-clash-signing.cer',import.meta.url));
 assert.throws(()=>verifyManifest(Buffer.from('{"version":"2.4.0","files":{}}'),Buffer.alloc(384),pub,'2.4.0'),/签名/);
});
test('new log batches use the vault codec, read legacy records and never fall back to cleartext',async t=>{
 const root=await temp(),key=randomBytes(32);
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const codec={
  encrypt:v=>{const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv);return Buffer.concat([iv,c.update(v),c.final(),c.getAuthTag()])},
  decrypt:v=>{const c=createDecipheriv('aes-256-gcm',key,v.subarray(0,12));c.setAuthTag(v.subarray(-16));return Buffer.concat([c.update(v.subarray(12,-16)),c.final()]).toString()}
 };
 await fs.mkdir(path.join(root,'logs'));const file=path.join(root,'logs','app.log');
 await fs.writeFile(file,'{"text":"legacy","time":1}\n');
 const store=new LogStore(root,codec);store.add({text:'private-line',time:2});await store.flush();
 const bytes=await fs.readFile(file,'utf8');assert.match(bytes,/WZLOG1:/);assert.ok(!bytes.includes('private-line'));
 assert.deepEqual((await store.read()).map(x=>x.text),['legacy','private-line']);
 const broken=new LogStore(root,{encrypt:()=>{throw Error('no codec')}});broken.add({text:'secret',time:3});await broken.flush();
 assert.equal(broken.failed,true);assert.equal(await fs.readFile(file,'utf8'),bytes);
});
test('log redaction handles authorization values and subscription protocols',()=>{
 const text=redact('Authorization: Bearer private-line socks5://user:pwd@host:1080 ss://another-secret private_key=private-key');
 for(const secret of ['private-line','pwd','another-secret','=private-key'])assert.ok(!text.includes(secret));
});
