import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {normalizeIncoming,unwrapNodeList,writeProfileAssets,inspectNativeNodeList} from '../electron/lib/import-profile.mjs';
import {temp,resources} from './helpers.mjs';
test('URI and Base64 imports are converted by the actual bundled core without taking system proxy',{timeout:20000},async()=>{
  const root=await temp();
  try{
    const ss=`ss://${Buffer.from('aes-128-gcm:fixture-secret').toString('base64url')}@127.0.0.1:12345#SS%20test`;
    const vless='vless://11111111-1111-4111-8111-111111111111@127.0.0.1:12346?encryption=none&type=tcp#VLESS';
    const text=[ss,vless].join('\n'),encoded=Buffer.from(text).toString('base64');assert.equal(unwrapNodeList(encoded),text);
    const profile=await normalizeIncoming(encoded);assert.equal(profile.format,'uri');await writeProfileAssets(root,profile.localAssets);
    const info=await inspectNativeNodeList(profile,{root,resources});assert.equal(info.nodes,2);
  }finally{await fs.rm(root,{recursive:true,force:true});}
});
