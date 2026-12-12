import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
const root=path.resolve(import.meta.dirname,'..');
await fs.mkdir(path.join(root,'evidence'),{recursive:true});
const child=spawn(process.execPath,['--test','--test-concurrency=1','test/*.test.mjs'],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});
let output='';for(const stream of [child.stdout,child.stderr])stream.on('data',d=>{output+=d.toString();process.stdout.write(d);});
const code=await new Promise(r=>child.on('exit',r));await fs.writeFile(path.join(root,'evidence','tests.txt'),output);if(code)process.exit(code);
