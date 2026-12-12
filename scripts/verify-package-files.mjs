// Read package files without running the installer or the production main process.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {verifyRelease} from '../electron/lib/integrity.mjs';
import fuseApi from '@electron/fuses';

export async function verifyContents({project,directory,version}){
  const asar=createRequire(import.meta.url)('@electron/asar');
  const resources=path.join(directory,'resources');
  const file=path.join(resources,'app.asar');
  const manifest=JSON.parse(asar.extractFile(file,'package.json'));
  const source=JSON.parse(await fs.readFile(path.join(project,'package.json'),'utf8'));
  const publisher=await fs.readFile(path.join(project,'assets','wz-clash-signing.cer'));
  const signedFiles=await verifyRelease(directory,publisher,version);
  const fuses=await fuseApi.getCurrentFuseWire(path.join(directory,'WZ Clash.exe'));
  for(const [fuse,enable] of Object.entries(source.build.electronFuses)){
    const key=fuse[0].toUpperCase()+fuse.slice(1);
    assert.equal(String.fromCharCode(fuses[fuseApi.FuseV1Options[key]]),enable?'1':'0',fuse);
  }
  assert.equal(manifest.version,version);
  assert.equal(manifest.wzSupportSite,source.wzSupportSite);
  const files=asar.listPackage(file).map(name=>name.replaceAll('\\','/'));
  assert.ok(!files.some(name=>/(\.vault$|\/\.test-data\/|\/evidence\/|\.log$|\/settings\.vault)/i.test(name)));
  const expected=new Set();
  for(const folder of ['electron','dist']){
    const root=path.join(project,folder);
    for(const item of await fs.readdir(root,{recursive:true,withFileTypes:true})){
      if(!item.isFile()||folder==='electron'&&item.name==='smoke.mjs')continue;
      expected.add(path.relative(project,path.join(item.parentPath,item.name)));
    }
  }
  expected.add(path.join('assets','icon.png'));
  expected.add(path.join('assets','wz-clash-signing.cer'));
  for(const name of expected){
    const bytes=await fs.readFile(path.join(project,name));
    assert.ok(asar.extractFile(file,name).equals(bytes),'Mismatch in '+name);
  }
  const renderer=files.filter(name=>name.startsWith('/dist/')&&!asar.statFile(file,path.normalize(name.slice(1))).files);
  assert.ok(renderer.every(name=>expected.has(path.normalize(name.slice(1)))),'Untracked renderer asset');
  let verifiedResources=0;
  for(const [folder,key] of [['core','sources'],['core/service','files']]){
    const dir=path.join(resources,folder);
    const original=await fs.readFile(path.join(project,'resources',path.relative('core',folder),'manifest.json'));
    assert.ok(original.equals(await fs.readFile(path.join(dir,'manifest.json'))));
    for(const item of JSON.parse(original)[key]){
      const hash=createHash('sha256').update(await fs.readFile(path.join(dir,item.file))).digest('hex');
      assert.equal(hash,item.sha256.toLowerCase(),item.file);verifiedResources++;
    }
  }
  return {version,matchedFiles:expected.size,verifiedResources,rendererFiles:renderer.length,signedFiles,fuses:source.build.electronFuses,
    support:manifest.wzSupportSite,ranInstaller:false,wroteProxyRegistry:false};
}
