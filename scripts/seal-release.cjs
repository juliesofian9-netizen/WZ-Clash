const path=require('node:path');
const fs=require('node:fs/promises');
const {createHash,X509Certificate,verify}=require('node:crypto');
const run=require('node:util').promisify(require('node:child_process').execFile);
const root=path.resolve(__dirname,'..');
module.exports=async context=>{
  if(context.electronPlatformName!=='win32')return;
  const dir=context.appOutDir;
  const entries={};
  const names=['WZ Clash.exe','resources/app.asar'];
  for(const n of await fs.readdir(dir))if(/\.(dll|bin|dat)$/i.test(n))names.push(n);
  for(const folder of ['resources/app.asar.unpacked','resources/core']){
    for(const item of await fs.readdir(path.join(dir,folder),{recursive:true,withFileTypes:true})){
      if(item.isSymbolicLink())throw Error('Do not seal symlinks');
      if(item.isFile())names.push(path.relative(dir,path.join(item.parentPath,item.name)).replaceAll('\\','/'));
    }
  }
  for(const file of names.sort())entries[file]=createHash('sha256').update(await fs.readFile(path.join(dir,file))).digest('hex');
  for(const [folder,key] of [['','sources'],['service/','files']]){
    const prefix='resources/core/'+folder;
    const data=JSON.parse(await fs.readFile(path.join(dir,prefix+'manifest.json'),'utf8'));
    for(const item of data[key])if(entries[prefix+item.file]!==item.sha256.toLowerCase())throw Error('Core asset hash mismatch: '+item.file);
  }
  await signManifest(path.join(dir,'resources','release-manifest.json'),context.packager.appInfo.version,entries);
  console.log('Sealed '+names.length+' Windows application files');
};
async function signManifest(target,version,entries){
  const manifest=Buffer.from(JSON.stringify({version,files:entries}));
  const cert=new X509Certificate(await fs.readFile(path.join(root,'assets','wz-clash-signing.cer')));

  await fs.writeFile(target,manifest);
  const {stdout}=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    "$ErrorActionPreference='Stop';$s=New-Object Security.Cryptography.X509Certificates.X509Store('My','CurrentUser');$s.Open('ReadOnly');$c=$s.Certificates.Find('FindByThumbprint',$env:WZ_SIGN_CERT,$false)[0];$s.Close();$k=[Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($c);try{[Convert]::ToBase64String($k.SignData([IO.File]::ReadAllBytes($env:WZ_SIGN_FILE),[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1))}finally{$k.Dispose()}"],
    {windowsHide:true,env:{...process.env,WZ_SIGN_CERT:cert.fingerprint.replaceAll(':',''),WZ_SIGN_FILE:target}});
  const signature=Buffer.from(stdout.trim(),'base64');
  if(!verify('sha256',manifest,cert.publicKey,signature))throw Error('Invalid signed manifest');
  await fs.writeFile(target+'.sig',signature);
}
module.exports.signManifest=signManifest;
