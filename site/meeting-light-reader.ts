import type {SourceResult} from './src/lib/source-voices';
import {ALL_FORMATS,BlobSource,CanvasSink,Input} from 'mediabunny';
import {adaptiveBadgeDetector,sampleSlot,matchBadge,recordingWindows,type Badge,type Light,type Tint,type WindowTime} from './src/lib/meeting-lights';

type Label={name?:string;samples?:string[];id:number;image:string;at:number;seconds:number;count:number};
export type Scan={result?:SourceResult;uncertain?:WindowTime[];ocrFailed?:boolean;labels:Label[];lights:Light[];range:WindowTime;tint:Tint;ambiguous:number};
export type ScanProgress={message?:string;ocr?:boolean;done:number;total:number;time:number};

function thumbnail(image:ImageData,b:Badge) {
  const canvas=document.createElement('canvas');
  canvas.width=b.w;canvas.height=b.h;
  const ctx=canvas.getContext('2d');
  if(!ctx)throw Error('名札の見本を表示できません。');
  ctx.putImageData(image,-b.x,-b.y,b.x,b.y,b.w,b.h);
  return canvas.toDataURL('image/png');
}

export async function readLights(file:File,range:WindowTime,tint:Tint,
    signal:AbortSignal,progress:(p:ScanProgress)=>void):Promise<Scan> {
  const windows=recordingWindows(range);
  if(!windows.length)throw Error('解析範囲を確認してください。');
  const lights:Light[]=[],groups:(Label&{badge:Badge;lastFrame:number})[]=[];
  let ambiguous=0;
  const uncertain:WindowTime[]=[];
  function skip(win:WindowTime) {
    ambiguous++;
    const last=uncertain.at(-1);
    if(last?.end===win.start)last.end=win.end;
    else uncertain.push({...win});
  }
  const source=new BlobSource(file);
  const input=new Input({formats:ALL_FORMATS,source});
  const stop=()=>input.dispose();
  signal.addEventListener('abort',stop,{once:true});
  try {
    signal.throwIfAborted();
    const video=await input.getPrimaryVideoTrack();
    if(!video||!await video.canDecode())throw Error('このブラウザーで映像を解析できません。動画の形式を確認してください。');
    const sourceWidth=await video.getDisplayWidth(),sourceHeight=await video.getDisplayHeight();
    const scale=Math.min(1,3840/sourceWidth,2160/sourceHeight);
    const width=Math.round(sourceWidth*scale),height=Math.round(sourceHeight*scale);
    const sink=new CanvasSink(video,{width,height,fit:'fill',poolSize:2});
    const canvas=document.createElement('canvas');
    canvas.width=width;canvas.height=height;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    if(!ctx)throw Error('映像の解析を開始できません。');
    const detect=adaptiveBadgeDetector(width,height,tint);
    let done=0,last=0;
    const samples=windows.map(w=>(w.start+w.end)/2);
    for await(const frame of sink.canvasesAtTimestamps(samples)) {
      signal.throwIfAborted();
      const win=windows[done++];
      if(frame) {
        ctx.drawImage(frame.canvas,0,0);
        const image=ctx.getImageData(0,0,width,height);
        const found=detect(image.data);
        if(found.length>1)skip(win);
        if(found.length===1) {
          const badge=found[0];
          const match=matchBadge(groups,badge);
          if(match==='ambiguous')ambiguous++;
          else {
            let group=match==='new'?undefined:groups[match];
            if(!group) {
              if(groups.length>=400)throw Error('候補が多すぎます。解析時間を短くするか、点灯色を変更してください。');
              group={badge,lastFrame:-Infinity,id:groups.length,image:thumbnail(image,badge),at:samples[done-1],seconds:0,count:0};
              groups.push(group);
            }
            // A low-frame-rate recording may return the same frame repeatedly.
            if(group.lastFrame!==frame.timestamp){
              const slot=sampleSlot(group.count);
              if(slot>=0)(group.samples??=[])[slot]=thumbnail(image,badge);
              group.lastFrame=frame.timestamp;
              group.count++;
            }
            group.seconds+=win.end-win.start;
            const previous=lights.at(-1);
            if(previous?.id===group.id&&previous.end===win.start)previous.end=win.end;
            else lights.push({...win,id:group.id});
          }
        }
      }
      if(performance.now()-last>=160||done===windows.length) {
        progress({done,total:windows.length,time:win.end});
        await new Promise(resolve=>setTimeout(resolve,0));
        last=performance.now();
      }
    }
    signal.throwIfAborted();
    if(done!==windows.length)throw Error('録画を最後まで読み取れませんでした。');
    const labels=groups.filter(g=>g.count>=2).sort((a,b)=>b.seconds-a.seconds)
      .map(({badge,lastFrame,...label})=>label);
    return {labels,lights,uncertain,ambiguous,range,tint};
  } finally {
    signal.removeEventListener('abort',stop);
    if(!signal.aborted)input.dispose();
  }
}
