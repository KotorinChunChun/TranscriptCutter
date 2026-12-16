export type TransferProgress={stage:string;received?:number;total?:number};

// Forward chunks with backpressure to the browser's blob store, without a second full copy.
export async function readMediaBlob(response:Response,signal:AbortSignal,update:(p:TransferProgress)=>void) {
  signal.throwIfAborted();
  const length=Number(response.headers.get('content-length'));
  const total=Number.isSafeInteger(length)&&length>0&&!response.headers.has('content-encoding')?length:undefined;
  let received=0,last=0;
  const report=()=>update({stage:'動画・音声を取得中',received,total});
  report();
  if(!response.ok||!response.body)throw Error('起動時の動画を取得できません。元のMP4を指定してください。');
  const stream=response.body.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
    transform(chunk,controller) {
      received+=chunk.byteLength;
      if(performance.now()-last>=100){report();last=performance.now();}
      controller.enqueue(chunk);
    }
  }),{signal});
  const blob=await new Response(stream,{headers:{'Content-Type':response.headers.get('content-type')??'video/mp4'}}).blob();
  signal.throwIfAborted();
  if(!received||total!==undefined&&received!==total)throw Error('動画の取得が完了しませんでした。');
  report();
  return blob;
}

export function progressLabel({stage,received,total}:TransferProgress) {
  if(received===undefined)return stage;
  const size=(n:number)=>n<1024*1024?(n/1024).toFixed(1)+' KB':(n/1024/1024).toFixed(1)+' MB';
  return stage+'　'+size(received)+(total?' / '+size(total)+'（'+Math.floor(100*received/total)+'%）':'');
}
