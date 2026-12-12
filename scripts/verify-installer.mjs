import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';

const project = path.resolve(import.meta.dirname, '..');
const {version} = JSON.parse(await fs.readFile(path.join(project, 'package.json'), 'utf8'));
assert.match(version, /^\d+\.\d+\.\d+$/);
const installer = path.join(project, 'release', 'WZ-Clash-' + version + '-Setup.exe');
const sevenZip = path.join(project, 'node_modules', 'electron-winstaller', 'vendor', '7z-x64.exe');
const electron = createRequire(import.meta.url)('electron');
const base = path.join(project, '.test-data');
const receiptName = 'extracted-' + version + '.json';
try { os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}

async function run(program, args, env = process.env) {
  const child = spawn(program, args, {cwd:project, env, windowsHide:true, stdio:['ignore','pipe','pipe']});
  let output = '';
  child.stdout.on('data', bytes => { output += bytes; });
  child.stderr.on('data', bytes => process.stderr.write(bytes));
  const code = await new Promise((resolve,reject) => {child.once('error',reject); child.once('close',resolve);});
  if (code !== 0) throw new Error(path.basename(program) + ' exited with ' + code + '\n' + output);
  return output.trim();
}

async function sha(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex').toUpperCase();
}

await fs.mkdir(base, {recursive:true});
const root = await fs.mkdtemp(path.join(base, 'installer-check-'));
const directory = path.join(root, 'app');
const archive = path.join(root, 'app-64.7z');
const exe = path.join(directory, 'WZ Clash.exe');
try {
  await run(sevenZip, ['e','-y','-mmt=2','-o'+root,installer,'$PLUGINSDIR\\app-64.7z']);
  await run(sevenZip, ['x','-y','-mmt=2','-o'+directory,archive]);
  const productVersion = await run('powershell.exe', [
    '-NoProfile','-NonInteractive','-Command','(Get-Item -LiteralPath $env:WZ_VERIFY_EXECUTABLE).VersionInfo.ProductVersion'
  ], {...process.env, WZ_VERIFY_EXECUTABLE:exe});
  assert.equal(productVersion, version);
  const receipt = {
    VerifiedAt:new Date().toISOString(), Source:'NSIS $PLUGINSDIR/app-64.7z', ProductVersion:productVersion,
    Installer:installer, InstallerBytes:(await fs.stat(installer)).size, InstallerSha256:await sha(installer),
    PayloadSha256:await sha(archive), Executable:exe, ExecutableSha256:await sha(exe),
    AsarSha256:await sha(path.join(directory,'resources','app.asar')), TemporaryExtraction:true
  };
  await fs.writeFile(path.join(project,'evidence',receiptName),JSON.stringify(receipt,null,2)+'\n');
  console.log('Extracted Windows x64 installer payload, version '+version+', SHA-256 '+receipt.InstallerSha256);
  {
    const {verifyContents}=await import('./verify-package-files.mjs');
    const matched=await verifyContents({project,directory,version});
    await fs.writeFile(path.join(project,'evidence','package-files-'+version+'.json'),JSON.stringify(matched,null,2)+'\n');
    console.log('Isolated package content checks:',matched);
  }
  const uiEnv = {...process.env};
  delete uiEnv.ELECTRON_RUN_AS_NODE;
  uiEnv.WZ_VERIFY_UI_DATA_DIR=path.join(root,'acceptance-ui');
  const args=[path.join(project,'scripts','verify-installed-ui.mjs'),receiptName];
  {
    const temp=path.join(root,'temp');
    await fs.mkdir(temp);
    Object.assign(uiEnv,{TEMP:temp,TMP:temp,APPDATA:temp,LOCALAPPDATA:temp,NO_PROXY:'127.0.0.1,localhost,::1',NODE_USE_ENV_PROXY:'0'});
    for(const key of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY'])uiEnv[key]='http://127.0.0.1:1';
    args.push('--no-proxy-server','--disable-background-networking','--user-data-dir='+path.join(root,'chromium'));
    await run(exe,['--verify-installation','--disable-gpu','--no-proxy-server','--user-data-dir='+path.join(root,'check-signature')],uiEnv);
  }
  console.log(await run(electron,args,uiEnv));
  const ui = JSON.parse(await fs.readFile(path.join(project,'evidence','extracted-ui-'+version,'desktop-smoke.json'),'utf8'));
  assert.ok(ui.ok && ui.liveProxyUnchanged && ui.loadedFromAsar && !ui.windowShown);
  assert.equal(ui.kind,'extracted'); assert.equal(ui.directory,directory); assert.equal(ui.version,version);
} finally {
  if (path.dirname(root)!==base || !path.basename(root).startsWith('installer-check-')) throw new Error('Unexpected extraction path');
  await fs.rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:300});
}
