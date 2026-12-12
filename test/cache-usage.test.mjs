import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {cacheUsage} from '../electron/lib/storage.mjs';
test('cache size counts the Windows cache/Cache alias only once',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'wz-cache-size-'));
  try{
    await fs.mkdir(path.join(root,'cache'),{recursive:true});await fs.writeFile(path.join(root,'cache','item.bin'),Buffer.alloc(17));
    await fs.mkdir(path.join(root,'backups'));await fs.writeFile(path.join(root,'backups','item.bin'),Buffer.alloc(11));
    assert.deepEqual(await cacheUsage(root),{bytes:28,files:2});
  }finally{if(!path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep)||!path.basename(root).startsWith('wz-cache-size-'))throw new Error('Unsafe test cleanup');await fs.rm(root,{recursive:true,force:true});}
});
