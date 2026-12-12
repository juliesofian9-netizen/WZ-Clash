import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {execFileSync} from 'node:child_process';
import pins from '../artifacts.json' with {type:'json'};
const name='mihomo-'+process.platform+'-'+(process.arch==='arm64'?'arm64':'amd64-compatible')+'-v1.19.33.gz';
const release='electron-v45.3.3-'+process.platform+'-'+process.arch+'.zip';
for(const file of [name,release]){
  const [url,expected]=pins[file];
  execFileSync('curl',['--fail','-LsS','--retry','3',url,'-o','.work/'+file]);
  const buf=await fs.readFile('.work/'+file);
  if(createHash('sha256').update(buf).digest('hex')!==expected)throw Error('Bad checksum '+file);
  if(file===name)await fs.writeFile('resources/mihomo',gunzipSync(buf),{mode:0o755});
  else {
    const dist='node_modules/electron/dist';
    await fs.mkdir(dist,{recursive:true});
    execFileSync('unzip',['-q','.work/'+file,'-d',dist]);
    await fs.writeFile('node_modules/electron/path.txt',process.platform==='darwin'?'Electron.app/Contents/MacOS/Electron':'electron');
  }
}
execFileSync('./resources/mihomo',['-v'],{stdio:'inherit'});
