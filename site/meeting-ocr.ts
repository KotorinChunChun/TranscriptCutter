import {createWorker,OEM,PSM,type Worker} from 'tesseract.js';
import {badgeName,agreedName} from './src/lib/meeting-lights';
import type {Scan,ScanProgress} from './meeting-light-reader';

// Only the small detected nameplate enters the worker. Normalize white type on a tinted
// background to dark text on white, with a clear margin for single-line recognition.
async function lineImage(src:string,height:number) {
  const image=new Image();
  image.src=src;
  await image.decode();
  const scale=Math.min(8,Math.max(1,height/image.height));
  const canvas=document.createElement('canvas');
  canvas.width=image.width*scale+32;
  canvas.height=image.height*scale+32;
  const ctx=canvas.getContext('2d')!;
  ctx.fillStyle='white';
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.imageSmoothingQuality='high';
  ctx.drawImage(image,16,16,image.width*scale,image.height*scale);
  const pixels=ctx.getImageData(16,16,image.width*scale,image.height*scale);
  const data=pixels.data;
  for(let i=0;i<data.length;i+=4) {
    const light=data[i]*.3+data[i+1]*.6+data[i+2]*.1;
    data[i]=data[i+1]=data[i+2]=(225-light)*2.5;
  }
  ctx.putImageData(pixels,16,16);
  return canvas;
}

export async function readBadgeNames(scan:Scan,signal:AbortSignal,progress:(state:ScanProgress)=>void) {
  if(!scan.labels.length)return;
  const root=new URL('./ocr/',location.href).href;
  let worker:Worker|undefined;
  let fail:(error:unknown)=>void;
  const failure=new Promise<never>((_,reject)=>{fail=reject;});
  const stop=()=>fail(signal.reason);
  signal.addEventListener('abort',stop,{once:true});
  const advance=(done:number)=>progress({done,total:scan.labels.length,time:0,ocr:true});
  try {
    signal.throwIfAborted();
    advance(0);
    const ready=createWorker(['jpn','eng'],OEM.LSTM_ONLY,{
      workerPath:root+'worker.min.js',workerBlobURL:false,
      corePath:root+'tesseract-core-lstm.wasm.js',langPath:root.slice(0,-1),
      gzip:true,cacheMethod:'none',errorHandler:error=>fail(error)
    });
    // Initialization can still be pending when the user closes the dialog.
    worker=await Promise.race([ready.then(w=>{if(signal.aborted)void w.terminate();return w;}),failure]);
    await Promise.race([worker.setParameters({tessedit_pageseg_mode:PSM.SINGLE_LINE}),failure]);
    let done=0;
    for(const label of scan.labels) {
      signal.throwIfAborted();
      const readings:string[]=[];
      for(const height of [60,40,80]) {
        const canvas=await lineImage(label.image,height);
        signal.throwIfAborted();
        const {data}=await Promise.race([worker.recognize(canvas),failure]);
        readings.push(badgeName(data.text,data.confidence));
        label.name=agreedName(readings);
        if(label.name)break;
      }
      advance(++done);
    }
  } catch {
    signal.throwIfAborted();
    scan.ocrFailed=true;
  } finally {
    signal.removeEventListener('abort',stop);
    await worker?.terminate();
  }
}
