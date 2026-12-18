import {createWorker,OEM,PSM,type Worker} from 'tesseract.js';
import {badgeRaster,badgeName,agreedName,confirmedName,readWithRetry} from './src/lib/meeting-lights';
import type {Scan,ScanProgress} from './meeting-light-reader';

// Only the small detected nameplate enters the worker. Normalize white type on a tinted
// background to dark text on white, with a clear margin for single-line recognition.
async function lineImage(src:string,height:number) {
  const image=new Image();
  image.src=src;
  await image.decode();
  const canvas=document.createElement('canvas');
  canvas.width=image.width;canvas.height=image.height;
  const ctx=canvas.getContext('2d',{willReadFrequently:true})!;
  ctx.drawImage(image,0,0);
  const pixels=ctx.getImageData(0,0,image.width,image.height);
  const raster=badgeRaster(pixels.data,image.width,image.height,height);
  canvas.width=raster.width;canvas.height=raster.height;
  ctx.putImageData(new ImageData(raster.data,raster.width,raster.height),0,0);
  return canvas;
}

export async function readBadgeNames(scan:Scan,signal:AbortSignal,progress:(state:ScanProgress)=>void) {
  if(!scan.labels.length)return;
  const root=new URL('./ocr/',location.href).href;
  let worker:Worker|undefined,english:Worker|undefined;
  let fail:(error:unknown)=>void;
  const failure=new Promise<never>((_,reject)=>{fail=reject;});
  const stop=()=>fail(signal.reason);
  signal.addEventListener('abort',stop,{once:true});
  const advance=(done:number)=>progress({done,total:scan.labels.length,time:0,ocr:true});
  async function start(language:string) {
    signal.throwIfAborted();
    const ready=createWorker(language,OEM.LSTM_ONLY,{
      workerPath:root+'worker.min.js',workerBlobURL:false,
      corePath:root+'tesseract-core-lstm.wasm.js',langPath:root.slice(0,-1),
      gzip:true,cacheMethod:'none',errorHandler:error=>fail(error)
    });
    // Initialization can still be pending when the user closes the dialog.
    const instance=await Promise.race([ready.then(w=>{if(signal.aborted)void w.terminate();return w;}),failure]);
    try {
      await Promise.race([instance.setParameters({tessedit_pageseg_mode:PSM.SINGLE_LINE}),failure]);
      return instance;
    } catch(error){await instance.terminate();throw error;}
  }
  try {
    signal.throwIfAborted();
    advance(0);
    worker=await start('jpn');
    let done=0;
    for(const label of scan.labels) {
      signal.throwIfAborted();
      const sources=[label.image,...label.samples??[]];
      const frames=await readFrames(worker,sources);
      // Only retry fully unreadable labels, never resolve conflicting names by switching languages.
      if(!frames.some(Boolean)){
        english??=await start('eng');
        label.name=confirmedName(await readFrames(english,sources));
      } else label.name=confirmedName(frames);
      advance(++done);
    }
    async function readFrames(engine:Worker,sources:string[]) {
      return readWithRetry(sources,async src=>{
        signal.throwIfAborted();
        const readings:string[]=[];
        for(const height of [60,40,80]) {
          const canvas=await lineImage(src,height);
          signal.throwIfAborted();
          const {data}=await Promise.race([engine.recognize(canvas),failure]);
          readings.push(badgeName(data.text,data.confidence));
          if(agreedName(readings))break;
        }
        return agreedName(readings);
      });
    }
  } catch {
    signal.throwIfAborted();
    scan.ocrFailed=true;
  } finally {
    for(const label of scan.labels)delete label.samples;
    signal.removeEventListener('abort',stop);
    await Promise.all([worker?.terminate(),english?.terminate()]);
  }
}
