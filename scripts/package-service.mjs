import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
const root=path.resolve(import.meta.dirname,'..'),source=path.join(root,'.work','native-target','release'),out=path.join(root,'resources','service');
const files={'clash-verge-service.exe':'wz-clash-service.exe','clash-verge-service-install.exe':'wz-clash-service-install.exe','clash-verge-service-uninstall.exe':'wz-clash-service-uninstall.exe','wz-service-client.exe':'wz-service-client.exe'};
const probe=spawnSync(path.join(source,'wz-service-client.exe'),[],{input:JSON.stringify({command:'info',identity:{Windows:{sid:'S-1-5-21-1-2-3-1001'}}}),encoding:'utf8',windowsHide:true});
const info=JSON.parse(probe.stdout).data;if(!info||info.testFeature||info.name!=='wz_clash_service'||info.pipe!=='\\\\.\\pipe\\wz-clash-service')throw new Error('Refusing to package a test or incorrectly named service');
await fs.mkdir(out,{recursive:true});const manifest={upstream:'clash-verge-rev/clash-verge-service-ipc',tag:'v2.7.7',production:true,files:[]};
for(const [src,dest]of Object.entries(files)){const bytes=await fs.readFile(path.join(source,src));await fs.writeFile(path.join(out,dest),bytes);manifest.files.push({file:dest,sha256:createHash('sha256').update(bytes).digest('hex')});}
await fs.writeFile(path.join(out,'manifest.json'),JSON.stringify(manifest,null,2));console.log('Packaged four production WZ service binaries; independent namespaces verified.');
