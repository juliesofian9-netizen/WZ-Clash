import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {Vault,cleanManaged,redact} from '../electron/lib/storage.mjs';
import {temp,codec} from './helpers.mjs';
test('vault saves atomically, retains three backups and restores previous state',async()=>{
  const root=await temp();try{
    const vault=new Vault(root,codec);await vault.open();
    for(let i=0;i<5;i++){vault.data.settings.port=7900+i;await vault.save();await vault.backup();}
    assert.equal((await fs.readdir(path.join(root,'backups'))).length,3);
    vault.data.settings.port=8888;await vault.save();await vault.restoreLatest();assert.equal(vault.data.settings.port,7904);
    await fs.writeFile(vault.file,'broken');await assert.rejects(new Vault(root,codec).open(),/加密配置读取失败/);assert.equal(await fs.readFile(vault.file,'utf8'),'broken');
  }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('cleanup leaves current configs, geodata and recent provider cache intact and skips junctions',async()=>{
  const root=await temp(),outside=await temp();try{
    for(const folder of ['temp','logs','cache/core/providers'])await fs.mkdir(path.join(root,folder),{recursive:true});
    for(const name of ['settings.vault','cache/core/geoip.dat','cache/core/providers/recent.yaml','cache/core/providers/old.yaml','temp/runtime.yaml','logs/old.log'])await fs.writeFile(path.join(root,name),'keep-or-delete');
    await fs.writeFile(path.join(outside,'sentinel'),'untouched');
    await fs.symlink(outside,path.join(root,'cache','linked'),process.platform==='win32'?'junction':'dir');
    const old=new Date(Date.now()-10*86400000);for(const n of ['cache/core/providers/old.yaml','logs/old.log'])await fs.utimes(path.join(root,n),old,old);
    const result=await cleanManaged(root);assert.equal(result.files,3);
    for(const n of ['settings.vault','cache/core/geoip.dat','cache/core/providers/recent.yaml'])await fs.access(path.join(root,n));
    assert.equal(await fs.readFile(path.join(outside,'sentinel'),'utf8'),'untouched');
    await fs.rm(path.join(root,'temp'),{recursive:true});await fs.symlink(outside,path.join(root,'temp'),process.platform==='win32'?'junction':'dir');await cleanManaged(root);assert.equal(await fs.readFile(path.join(outside,'sentinel'),'utf8'),'untouched');
  }finally{await fs.rm(root,{recursive:true,force:true});await fs.rm(outside,{recursive:true,force:true});}
});
test('runtime cleanup does not delete live configuration or provider cache',async()=>{
  const root=await temp();try{await fs.mkdir(path.join(root,'temp'),{recursive:true});await fs.writeFile(path.join(root,'temp','runtime.yaml'),'live');await cleanManaged(root,{running:true});await fs.access(path.join(root,'temp','runtime.yaml'));}finally{await fs.rm(root,{recursive:true,force:true});}
});
test('diagnostic redaction hides URLs, IP endpoints and labelled credentials',()=>{const text=redact('https://example.com/?token=private 192.0.2.1:80 password=secret uuid:abcd');assert.ok(!text.includes('private'));assert.ok(!text.includes('192.0.2.1'));assert.ok(!text.includes('secret'));assert.ok(!text.includes('abcd'));});
