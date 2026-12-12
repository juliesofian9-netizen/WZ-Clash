const path=require('node:path');
const fs=require('node:fs/promises');
const {X509Certificate}=require('node:crypto');
const run=require('node:util').promisify(require('node:child_process').execFile);
const project=path.resolve(__dirname,'..');

async function sign({path:file,hash}){
  const name=path.basename(file);
  if(hash!=='sha256'||!/^WZ Clash\.exe$|^WZ-Clash-\d+\.\d+\.\d+-Setup\.(?:__uninstaller\.)?exe$/.test(name))
    throw Error('Unexpected Windows signing target: '+name);
  const cert=new X509Certificate(await fs.readFile(path.join(project,'assets','wz-clash-signing.cer')));
  const sdk=path.join(process.env['ProgramFiles(x86)'],'Windows Kits','10','bin');
  const versions=(await fs.readdir(sdk)).filter(n=>/^10\.0\.\d+\.0$/.test(n)).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}));
  let tool;
  for(const v of versions){
    const candidate=path.join(sdk,v,'x64','signtool.exe');
    if(await fs.access(candidate).then(()=>true,()=>false)){tool=candidate;break}
  }
  if(!tool)throw Error('Install the Windows SDK signing tools');
  if(name==='WZ Clash.exe'){
    const version=require('../package.json').version;
    await run(path.join(project,'node_modules','electron-winstaller','vendor','rcedit.exe'),[
      file,'--set-product-version',version,'--set-version-string','OriginalFilename',name
    ],{windowsHide:true});
  }
  // /sha1 selects the local certificate. Both document and timestamp use SHA-256.
  const args=['sign','/sha1',cert.fingerprint.replaceAll(':',''),'/fd','SHA256','/td','SHA256',
    '/tr','http://timestamp.digicert.com','/d','WZ Clash',file];
  await run(tool,args,{windowsHide:true,timeout:90000});
  console.log('Signed and timestamped '+name);
}
exports.sign=sign;
exports.default=sign;
