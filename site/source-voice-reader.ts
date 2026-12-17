import {browserHaasCache,browserHaasAssets,haasAssetKey} from './browser-haas-config';
import {storeHaasAsset} from './browser-haas';
import {openWhisperAudio,whisperAudioChunk} from './browser-whisper';
import {copySource,sourcePlans,sampleRate,type LocalVoices,type SourcePlan} from './src/lib/source-voices';
import type {Scan} from './meeting-light-reader';

type Progress=(message:string,fraction:number)=>void;

async function extract(plan:SourcePlan,sink:Awaited<ReturnType<typeof openWhisperAudio>>['sink'],
    signal:AbortSignal,progress:Progress) {
  const target=new Float32Array(plan.samples);
  const last=plan.pieces.at(-1)!.end;
  let from=plan.pieces[0].start;
  // Decode bounded blocks; skip stretches in which this participant never lit up.
  while(from<last) {
    signal.throwIfAborted();
    const to=Math.min(from+45,last);
    const part=await whisperAudioChunk(sink,from,to,signal,{stage:'source-voices'});
    copySource(plan,target,part,from);
    progress('音声を抽出中',to/last);
    const next=plan.pieces.find(p=>p.end>to);
    if(!next)break;
    from=Math.max(to,next.start);
  }
  return target;
}

export async function splitBySource(file:File,scan:Scan,signal:AbortSignal,progress:Progress) {
  const names=new Map(scan.labels.map(l=>[l.id,l.name??'']));
  const plans=sourcePlans(scan.lights,names);
  if(!plans.length)throw Error('単独で点灯した発言元がありません。');
  if(!globalThis.caches)throw Error('発言元別の話者識別にはHTTPSまたはlocalhostが必要です。');
  const cache=await caches.open(browserHaasCache),assets:Record<string,string>={};
  const bundle=browserHaasAssets.filter(a=>a.kind==='runtime'||a.kind==='nemotron');
  const bytes=bundle.reduce((sum,a)=>sum+a.bytes,0);
  let loaded=0;
  let worker:Worker|undefined,input:Awaited<ReturnType<typeof openWhisperAudio>>|undefined;
  try{
    for(const asset of bundle) {
      signal.throwIfAborted();
      await storeHaasAsset(cache,asset,signal,p=>progress('話者識別モデルを準備中',(loaded+(p.loaded??0))/bytes),location.origin);
      const response=await cache.match(haasAssetKey(asset,location.origin));
      if(!response)throw Error('話者識別モデルのキャッシュを確認してください。');
      assets[asset.id]=URL.createObjectURL(await response.blob());
      loaded+=asset.bytes;
    }
    signal.throwIfAborted();
    input=await openWhisperAudio(file);
    const thread=worker=new Worker(new URL('/source-voice-worker.js',location.origin),{type:'module'});
    function call<T>(payload:unknown,update:(fraction:number)=>void,transfer:Transferable[]=[]) {
      signal.throwIfAborted();
      return new Promise<T>((resolve,reject)=>{
        const stop=()=>reject(signal.reason);
        signal.addEventListener('abort',stop,{once:true});
        const fail=()=>{signal.removeEventListener('abort',stop);reject(Error('発言元の話者識別に失敗しました。'));};
        thread.onerror=fail;
        thread.onmessageerror=fail;
        thread.onmessage=({data})=>{
          if(typeof data.fraction==='number'){update(data.fraction);return;}
          signal.removeEventListener('abort',stop);
          if(data.error)reject(Error(data.error));else resolve(data.result);
        };
        thread.postMessage(payload,transfer);
      });
    }
    progress('話者識別モデルを起動中',0);
    await call({assets},()=>{});
    const sources:LocalVoices[]=[];
    const total=plans.reduce((sum,p)=>sum+p.samples,0);
    let done=0;
    for(const plan of plans) {
      const label='発言元 '+(sources.length+1)+' / '+plans.length+'　';
      if(plan.samples>sampleRate*60*60*6)throw Error('発言元の録音が長すぎます。解析範囲を短くしてください。');
      const audio=await extract(plan,input.sink,signal,(message,fraction)=>progress(label+message,(done+plan.samples*fraction*.12)/total));
      const result=await call<LocalVoices>({plan,audio},fraction=>
        progress(label+'話者を識別中',(done+plan.samples*(.12+.88*fraction))/total),[audio.buffer]);
      sources.push(result);
      done+=plan.samples;
    }
    return {sources,ambiguous:scan.uncertain??[]};
  }finally{
    worker?.terminate();
    input?.input.dispose();
    for(const url of Object.values(assets))URL.revokeObjectURL(url);
  }
}
