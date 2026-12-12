import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import http from 'node:http';
import {randomBytes,createHash} from 'node:crypto';
import {identity,platform} from './platform.mjs';
import {checkExternal} from './integrity.mjs';
export class NativeServiceClient{
  constructor(root,resources){this.root=root;this.resources=resources;this.binary=path.join(resources,'service','wz-service-client.exe');}
  request(command,extra={},timeout=35000){
    checkExternal(this.binary);
    return new Promise((resolve,reject)=>{
      const child=spawn(this.binary,[],{windowsHide:true,stdio:['pipe','pipe','pipe']});let output='';
      const timer=setTimeout(()=>{child.kill();reject(new Error('系统组件响应超时'));},timeout);
      child.stdout.on('data',d=>{output+=d.toString();if(output.length>16*1024*1024)child.kill();});child.stderr.on('data',()=>{});
      child.once('error',e=>{clearTimeout(timer);reject(e);});child.once('close',()=>{clearTimeout(timer);try{const result=JSON.parse(output);if(result.code!==0)throw Object.assign(new Error(result.message??'系统组件请求失败'),{serviceCode:result.code});resolve(result.data);}catch(e){reject(e);}});
      child.stdin.end(JSON.stringify({command,...extra}));
    });
  }
  async info(){if(this.information)return this.information;const who=await identity();this.information=await this.request('info',{identity:{Windows:{sid:who.sid}}});if(this.information.testFeature)throw new Error('不能使用测试版系统组件');return this.information;}
  async available(){try{await fs.access(this.binary);const info=await this.info();const pipes=await fs.readdir('\\\\.\\pipe\\');if(!pipes.includes(info.pipe.split('\\').at(-1)))return false;await this.request('version',{},3000);return true;}catch{return false;}}
  async verifyCore(file){const info=await this.info();const hash=async p=>createHash('sha256').update(await fs.readFile(p)).digest('hex');let approved;try{approved=await hash(info.corePath);}catch{throw new Error('系统服务还没有受信任内核，请在代理页选择 TUN 后安装或修复服务');}if(approved!==await hash(file))throw new Error('所选内核与系统服务中的版本不同，请先安装或修复系统服务以授权该内核');}
  async install(core){
    checkExternal(path.join(this.resources,'service','wz-clash-service-install.exe'));
    checkExternal(path.join(this.resources,'service','wz-clash-service.exe'));
    checkExternal(core);
    if(this.session)throw new Error('请先断开连接再安装系统服务');
    const folder=path.join(this.root,'temp',`service-${randomBytes(6).toString('hex')}`);await fs.mkdir(folder,{recursive:true});const staged=path.join(folder,'wz-mihomo.exe');
    try{await fs.copyFile(core,staged);const hash=createHash('sha256').update(await fs.readFile(staged)).digest('hex');return await platform('elevate',{exe:path.join(this.resources,'service','wz-clash-service-install.exe'),args:['--ensure-service','--install-core',staged,'--sha256',hash]},300000);}
    finally{await fs.rm(folder,{recursive:true,force:true});}
  }
  async uninstall(){if(this.session)throw new Error('请先断开连接');const exe=path.join(this.resources,'service','wz-clash-service-uninstall.exe');checkExternal(exe);return platform('elevate',{exe,args:[]},300000);}
  async credentials(){if(this.ownerCredentials)return this.ownerCredentials;const info=await this.info(),who=await identity();await platform('owner',{root:this.root});const bytes=await fs.readFile(path.join(this.root,info.ownerTokenFile));if(bytes.length!==32)throw new Error('系统组件身份文件异常');this.ownerCredentials={identity:{Windows:{sid:who.sid}},app_data_dir:this.root,token:bytes.toString('hex')};return this.ownerCredentials;}
  async start(bundle){
    const who=await identity(),credentials=await this.credentials(),token=randomBytes(32).toString('hex');
    bundle.yaml=`# WZ_PARENT ${process.pid} ${who.startedAt}\n${bundle.yaml}`;
    const result=await this.request('start',{credentials,payload:{runtime:bundle,proposed_session_token:token,macos_proxy:null}});
    this.session={generation:result.session.generation,token};return result;
  }
  async stop(){if(!this.session)return;const session=this.session;await this.request('stop',{credentials:await this.credentials(),session});this.session=null;}
  async stage(bundle){const who=await identity();bundle.yaml=`# WZ_PARENT ${process.pid} ${who.startedAt}\n${bundle.yaml}`;return this.request('stage',{credentials:await this.credentials(),session:this.session,payload:bundle});}
  async logs(){return this.request('logs',{credentials:await this.credentials()});}
  async status(){return this.request('status',{credentials:await this.credentials()});}
  async api(route,method='GET',body,secret,timeout=6000,signal){
    const info=await this.info();return new Promise((resolve,reject)=>{
      const bytes=body===undefined?undefined:Buffer.from(JSON.stringify(body));
      const request=http.request({socketPath:info.controllerPipe,path:route,method,signal,headers:{Authorization:`Bearer ${secret}`,...(bytes?{'Content-Type':'application/json','Content-Length':bytes.length}:{})}},response=>{let text='';response.on('data',d=>{text+=d;if(text.length>32*1024*1024)request.destroy(new Error('内核响应过大'));});response.on('end',()=>{if(response.statusCode<200||response.statusCode>=300)return reject(new Error(`系统内核接口返回 ${response.statusCode}`));try{resolve(response.statusCode===204?null:JSON.parse(text));}catch{reject(new Error('系统内核返回无效数据'));}});});
      request.setTimeout(timeout,()=>request.destroy(new Error('系统内核接口超时')));request.once('error',reject);request.end(bytes);
    });
  }
}
