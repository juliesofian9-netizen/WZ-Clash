import fs from 'node:fs/promises';
import path from 'node:path';
export class LogStore{
  constructor(root,codec){this.root=path.join(root,'logs');this.codec=codec;this.pending=[];this.queue=Promise.resolve();this.failed=false;}
  add(entry){this.pending.push(entry);if(this.pending.length>1000)this.pending.splice(0,this.pending.length-1000);if(!this.timer)this.timer=setTimeout(()=>{this.timer=null;void this.flush();},1000);}
  async read(){
    const lines=[];
    for(const name of ['app.1.log','app.log']){
      const content=await fs.readFile(path.join(this.root,name),'utf8').catch(()=>'');
      for(const text of content.trim().split('\n').slice(-400)){
        if(!text)continue;
        try{
          const items=text.startsWith('WZLOG1:')?JSON.parse(await this.codec.decrypt(Buffer.from(text.slice(7),'base64'))):[JSON.parse(text)];
          for(const item of items)if(typeof item.text==='string'&&typeof item.time==='number')lines.push(item);
        }catch{/* Skip corrupt batches and keep other entries readable. */}
      }
    }
    return lines.slice(-400);
  }
  flush(){
    clearTimeout(this.timer);this.timer=null;if(!this.pending.length)return this.queue;
    const batch=JSON.stringify(this.pending.splice(0));
    const operation=this.queue.then(async()=>{
      const encrypted=await this.codec.encrypt(batch);
      const text='WZLOG1:'+Buffer.from(encrypted).toString('base64')+'\n';
      await fs.mkdir(this.root,{recursive:true});const file=path.join(this.root,'app.log'),size=(await fs.stat(file).catch(()=>null))?.size??0;
      if(size+Buffer.byteLength(text)>2*1024*1024){await fs.rm(path.join(this.root,'app.4.log'),{force:true});for(let i=3;i>=1;i--)await fs.rename(path.join(this.root,`app.${i}.log`),path.join(this.root,`app.${i+1}.log`)).catch(()=>{});await fs.rename(file,path.join(this.root,'app.1.log')).catch(()=>{});}
      await fs.appendFile(file,text,{mode:0o600});
    });
    this.queue=operation.catch(()=>{this.failed=true;});return this.queue;
  }
}
