import {randomUUID} from 'node:crypto';
export class Statistics{
  constructor(saved={}){this.days=structuredClone(saved.days??[]);this.sessions=structuredClone(saved.sessions??[]);this.samples=[];this.current=null;}
  finishSession(endedAt){
    if(!this.current)return;
    const {lastUpload,lastDownload,...session}=this.current;
    this.sessions.push({...session,endedAt});
    this.sessions=this.sessions.slice(-100);
    this.current=null;
  }
  observe(runtime,profile){
    if(runtime.phase==='running'){
      const profileId=profile?.id??null;
      if(this.current?.profileId!==profileId){
        const prior=this.current,now=Date.now();
        this.finishSession(now);
        this.current={id:randomUUID(),profileId,name:profile?.name??'',startedAt:prior?now:runtime.startedAt,
          upload:0,download:0,lastUpload:prior?.lastUpload??0,lastDownload:prior?.lastDownload??0};
      }
      const upload=Math.max(0,(runtime.upload??0)-this.current.lastUpload),download=Math.max(0,(runtime.download??0)-this.current.lastDownload);
      this.current.lastUpload=runtime.upload??0;this.current.lastDownload=runtime.download??0;this.current.upload+=upload;this.current.download+=download;
      const date=new Date().toLocaleDateString('sv-SE');let day=this.days.find(d=>d.date===date);if(!day){day={date,upload:0,download:0};this.days.push(day);}day.upload+=upload;day.download+=download;this.days=this.days.slice(-31);
      const now=Date.now();if(!this.samples.length||now-this.samples.at(-1).time>=900){this.samples.push({time:now,upload:runtime.upSpeed??0,download:runtime.downSpeed??0});this.samples=this.samples.slice(-300);}
    }else if(runtime.phase==='stopped')this.finishSession(Date.now());
  }
  snapshot(){return {days:this.days,sessions:this.sessions,samples:this.samples,current:this.current?{...this.current}:null};}
  persisted(){return {days:structuredClone(this.days),sessions:structuredClone(this.sessions)};}
}
