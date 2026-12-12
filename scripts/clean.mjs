import fs from 'node:fs/promises';
import path from 'node:path';
const root=path.resolve(import.meta.dirname,'..');
const meta=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'));
const installer=`WZ-Clash-${meta.version}-Setup.exe`;
const releaseDir=path.join(root,'release');
const artifacts=await fs.readdir(releaseDir).catch(()=>[]);
const compareVersions=(a,b)=>a.localeCompare(b,'en',{numeric:true});
const installers=artifacts.flatMap(name=>{
  const match=/^WZ-Clash-(\d+\.\d+\.\d+)-Setup\.exe$/.exec(name);
  return match?[{name,version:match[1]}]:[];
});
const rollback=installers.filter(item=>compareVersions(item.version,meta.version)<0)
  .sort((a,b)=>compareVersions(b.version,a.version))[0];
const keep=new Set([installer,`${installer}.blockmap`]);
for(const item of installers){
  if(item===rollback || compareVersions(item.version,meta.version)>0){
    keep.add(item.name);keep.add(item.name+'.blockmap');
  }
}
let bytes=0;let count=0;
async function remove(target) {
  const resolved=path.resolve(target);
  if(!resolved.startsWith(root+path.sep)||resolved===root)throw new Error('清理目标超出项目');
  const stat=await fs.lstat(resolved).catch(()=>null);if(!stat||stat.isSymbolicLink())return;
  if(stat.isDirectory()){for(const f of await fs.readdir(resolved))await remove(path.join(resolved,f));await fs.rmdir(resolved);}else{bytes+=stat.size;count++;await fs.rm(resolved);}
}
for(const d of ['.work','.test-data'])await remove(path.join(root,d));
for(const name of artifacts)if(!keep.has(name))await remove(path.join(releaseDir,name));
if(process.argv.includes('--full'))for(const d of ['node_modules','dist'])await remove(path.join(root,d));
console.log(`已清理 ${count} 个项目过程文件，释放 ${(bytes/1048576).toFixed(1)} MB；保留源码、核心资源及当前和上一版安装包。`);
