import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const defaults = () => ({
  version: 1, profiles: [], activeId: null, activeCoreId:'bundled', previousCoreId:null, backupPending:false,
  settings: { port: 7899, mode: 'rule', tun: false, systemProxy: false, proxyMode:'system',bypass:'<local>;localhost;127.*;[::1]',theme: 'system', autoUpdate: true, autoClean: true, startAtLogin: false,autoConnect:false,autoRecover:true,reconnectOnResume:true, closeToTray: true,allowLan:false,lanUsername:'',lanPassword:'',ipv6:null,sniffer:null,tcpConcurrent:true,unifiedDelay:true,logLevel:'info',tunStack:'mixed',tunMtu:1500,tunStrictRoute:true,fontSize:14,density:'comfortable',testUrl:'https://www.gstatic.com/generate_204',testTimeout:5000,serviceMode:'auto' },
  chain: { enabled: false, upstream: '', routeAll: true, landing: { type: 'socks5', server: '', port: 1080, username: '', password: '', tls: false } },
  selections: {}, migrations: [],favorites:[],landings:[],activeLandingId:null,customRules:[],
  enhancements:{mergedProfileIds:[],merge:{enabled:false,yaml:''},script:{enabled:false,code:''}},dnsOverride:{enabled:false,yaml:''},
  stats:{days:[],sessions:[]},webdav:{url:'',username:'',password:'',backupPassword:'',autoBackup:false},applicationUpdate:{url:''}
});

export function normalizeData(input){
  if(!input||input.version!==1||!Array.isArray(input.profiles))throw new Error('不支持的配置版本');
  const base=defaults(),out={...base,...input,settings:{...base.settings,...input.settings},enhancements:{...base.enhancements,...input.enhancements},dnsOverride:{...base.dnsOverride,...input.dnsOverride},stats:{...base.stats,...input.stats},webdav:{...base.webdav,...input.webdav}};
  for(const key of ['landings','favorites','customRules','migrations'])if(!Array.isArray(out[key]))out[key]=[];
  if(!Array.isArray(input.landings)&&out.chain?.landing?.server){
    const landing={...out.chain.landing,id:out.chain.landing.id??randomUUID(),name:out.chain.landing.name||'我的落地'};
    out.landings=[landing];out.activeLandingId=landing.id;
  }
  if(!out.chain?.enabled&&out.chain?.landing?.id&&!out.landings.some(landing=>landing.id===out.chain.landing.id)){
    out.chain={...out.chain,landing:base.chain.landing,hops:[]};
    out.activeLandingId=null;
  }
  out.backupPending=input.backupPending??Boolean(out.webdav.autoBackup);
  return out;
}

export async function atomicWrite(file, data, {signal} = {}) {
  signal?.throwIfAborted();
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    const handle = await fs.open(temp, 'wx', 0o600);
    try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); }
    signal?.throwIfAborted();
    await fs.rename(temp, file);
  } finally { await fs.rm(temp, { force: true }).catch(() => {}); }
}

export class Vault {
  constructor(root, codec) { this.root = root; this.codec = codec; this.file = path.join(root, 'settings.vault'); this.queue = Promise.resolve(); this.data = defaults(); }
  async open() {
    await fs.mkdir(this.root, { recursive: true });
    try {
      const data = JSON.parse(await this.codec.decrypt(await fs.readFile(this.file)));
      if (data.version !== 1 || !Array.isArray(data.profiles)) throw new Error('unknown schema');
      this.data = normalizeData(data);
    } catch (e) {
      if (e.code !== 'ENOENT') throw new Error('加密配置读取失败。请使用原 Windows 账户，或从 WZ Clash 备份恢复；原文件已保留。');
    }
    return this.data;
  }
  save({signal,markBackup=false}={}) {
    signal?.throwIfAborted();
    if(markBackup)this.data.backupPending=true;
    const serialized = JSON.stringify(this.data);
    const operation = this.queue.then(async () => {
      const encrypted = await this.codec.encrypt(serialized);
      await atomicWrite(this.file, encrypted,{signal});
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
  async backup(data=this.data,{prune=true,signal}={}) {
    const file = path.join(this.root, 'backups', `${Date.now()}-${randomUUID()}.vault`);
    await atomicWrite(file,await this.codec.encrypt(JSON.stringify(data)),{signal});
    if(prune)await this.pruneBackups();
    return file;
  }
  async pruneBackups() {
    const dir = path.join(this.root, 'backups');
    const files = (await fs.readdir(dir).catch(() => [])).filter(x => /^\d+-[\da-f-]+\.vault$/.test(x)).sort().reverse();
    for (const f of files.slice(3)) await fs.rm(path.join(dir, f), { force: true });
  }
  async restoreLatest() {
    const dir = path.join(this.root, 'backups');
    const files = (await fs.readdir(dir).catch(() => [])).filter(x => /^\d+-[\da-f-]+\.vault$/.test(x)).sort().reverse();
    if (!files.length) throw new Error('还没有可恢复的备份');
    const candidate = JSON.parse(await this.codec.decrypt(await fs.readFile(path.join(dir, files[0]))));
    if (candidate.version !== 1 || !Array.isArray(candidate.profiles)) throw new Error('备份格式无效');
    this.data = normalizeData(candidate);
    await this.save();
  }
  async readBackup(name){
    if(!/^\d+-[a-f\d-]+\.vault$/.test(name))throw new Error('备份名称无效');
    return normalizeData(JSON.parse(await this.codec.decrypt(await fs.readFile(path.join(this.root,'backups',name)))));
  }
}

export function redact(message) {
  return String(message)
    .replace(/(?:https?|socks5?|ssr?|vmess|vless|trojan|hysteria2?|hy2|tuic|wzclash):\/\/[^\s"'<>]+/gi,'[链接已隐藏]')
    .replace(/(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?/g,'[地址已隐藏]')
    .replace(/((?:password|passwd|username|token|secret|authorization|api[-_]?key|private[-_]?key|uuid)[\s"':=]+)(?:(?:bearer|basic)\s+)?[^\s,;"']+/gi,'$1[已隐藏]');
}

export async function cacheUsage(root) {
  let bytes = 0; let files = 0;
  const visited=new Set();
  async function walk(dir) {
    const info = await fs.lstat(dir,{bigint:true}).catch(() => null);
    if (!info || info.isSymbolicLink() || !info.isDirectory()) return;
    // Chromium's Cache and our cache path are the same directory on Windows.
    const real=await fs.realpath(dir).catch(()=>null);if(!real)return;
    const key=info.ino!==0n?`${info.dev}:${info.ino}`:process.platform==='win32'?real.toLowerCase():real;
    if(visited.has(key))return;
    visited.add(key);
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (entry.isSymbolicLink()) continue;
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(target);
      else if (entry.isFile()) { const stat=await fs.stat(target).catch(()=>null);if(stat?.isFile()){bytes+=stat.size;files++;} }
    }
  }
  for (const name of ['cache', 'temp', 'logs', 'backups', 'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache']) await walk(path.join(root, name));
  return { bytes, files };
}

export async function cleanManaged(root, { running = false,protectedFiles=new Set() } = {}) {
  const base = path.resolve(root);
  let bytes = 0; let files = 0;
  async function walk(dir) {
    const info = await fs.lstat(dir).catch(() => null);
    if (!info || info.isSymbolicLink() || !info.isDirectory()) return;
    for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (e.isSymbolicLink()) continue;
      const p = path.resolve(dir, e.name);
      if (!p.startsWith(base + path.sep)) throw new Error('清理路径超出应用目录');
      if (e.isDirectory()) { await walk(p); continue; }
      const stat = await fs.lstat(p);
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      const relative = path.relative(base, p);
      const old = Date.now() - stat.mtimeMs;
      const disposable = (relative.startsWith('temp' + path.sep) && !running) || (!running && relative === path.join('cache','core','runtime.yaml')) || (relative.startsWith('logs' + path.sep) && old > 7 * 86400000) || (relative.startsWith('cache' + path.sep) && !running && /[\\/]providers[\\/]/.test(p) && old > 7 * 86400000) || (relative.endsWith('.tmp') && old > 3600000);
      if (disposable&&!protectedFiles.has(p)) { await fs.rm(p); bytes += stat.size; files++; }
    }
  }
  for (const folder of ['temp', 'logs', 'cache']) await walk(path.join(base, folder));
  return { bytes, files };
}
