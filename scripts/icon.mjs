// Rasterize the official local vector at each required Windows icon size.
import fs from 'node:fs/promises';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const project=path.resolve(import.meta.dirname,'..');
const assets=path.join(project,'assets');
const sizes=[16,20,24,32,40,48,64,128,256];

if(!process.versions.electron){
  const base=path.join(project,'.test-data');
  await fs.mkdir(base,{recursive:true});
  const root=await fs.mkdtemp(path.join(base,'icons-'));
  const env={...process.env,TMP:root,TEMP:root,APPDATA:root,LOCALAPPDATA:root,WZ_ICON_DIR:root};
  delete env.ELECTRON_RUN_AS_NODE;
  const executable=createRequire(import.meta.url)('electron');
  try{
    const child=spawn(executable,[fileURLToPath(import.meta.url),'--user-data-dir='+root,'--disable-background-networking','--no-proxy-server'],{env,stdio:'inherit',windowsHide:true});
    const code=await new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});
    if(code!==0)throw Error('Windows icon export failed');
  }finally{
    if(path.dirname(await fs.realpath(root))===await fs.realpath(base)&&path.basename(root).startsWith('icons-')){
      await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});
    }
  }
}else{
  const {app,BrowserWindow}=createRequire(import.meta.url)('electron');
  app.setPath('userData',process.env.WZ_ICON_DIR);
  app.disableHardwareAcceleration();
  app.whenReady().then(async()=>{
    const win=new BrowserWindow({show:false,skipTaskbar:true,webPreferences:{offscreen:true,sandbox:true,nodeIntegration:false,contextIsolation:true}});
    await win.loadURL('about:blank');
    const src='data:image/svg+xml;base64,'+(await fs.readFile(path.join(assets,'celestial-mark.svg'))).toString('base64');
    const draw=async (source,dims)=>{
      const img=new Image();img.src=source;await img.decode();
      return dims.map(size=>{
        const canvas=document.createElement('canvas');
        canvas.width=canvas.height=size;
        canvas.getContext('2d').drawImage(img,0,0,size,size);
        return canvas.toDataURL('image/png').split(',')[1];
      });
    };
    const result=await win.webContents.executeJavaScript('('+draw.toString()+')('+JSON.stringify(src)+','+JSON.stringify(sizes)+')');
    const images=result.map(data=>Buffer.from(data,'base64'));
    const directory=Buffer.alloc(6+16*sizes.length);
    directory.writeUInt16LE(1,2);directory.writeUInt16LE(sizes.length,4);
    let offset=directory.length;
    for(const [index,size] of sizes.entries()){
      const entry=6+index*16;
      directory[entry]=directory[entry+1]=size%256;
      directory.writeUInt16LE(1,entry+4);directory.writeUInt16LE(32,entry+6);
      directory.writeUInt32LE(images[index].length,entry+8);directory.writeUInt32LE(offset,entry+12);
      offset+=images[index].length;
    }
    await fs.writeFile(path.join(assets,'icon.png'),images.at(-1));
    await fs.writeFile(path.join(assets,'icon.ico'),Buffer.concat([directory,...images]));
    win.destroy();app.exit(0);
  }).catch(e=>{console.error(e);app.exit(1)});
}
