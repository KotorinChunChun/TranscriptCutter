import {loadNemotron} from './browser-nemotron-core.mjs';
import {sourceVoices,type SourcePlan} from './src/lib/source-voices';

type Message={assets:Record<string,string>}|{audio:Float32Array;plan:SourcePlan};
const port=globalThis as unknown as {postMessage:(message:unknown)=>void;onmessage:(event:MessageEvent<Message>)=>void};
let model:Awaited<ReturnType<typeof loadNemotron>>|undefined;

port.onmessage=async({data})=>{
  try {
    if('assets' in data) {
      const a=data.assets;
      if(!Object.values(a).every(url=>url.startsWith('blob:')))throw Error('導入済みモデルを確認してください。');
      const ort=await import(/* @vite-ignore */ a.ortModule);
      ort.env.wasm.numThreads=1;
      ort.env.wasm.proxy=false;
      ort.env.wasm.wasmPaths={mjs:a.ortMjs,wasm:a.ortWasm};
      model=await loadNemotron(ort,{
        embedUrl:a.nemotronEmbed,stepUrl:a.nemotronStep,
        melUrl:a.nemotronMel,silenceUrl:a.nemotronSilence
      });
      port.postMessage({ready:true});
      return;
    }
    if(!model)throw Error('話者識別モデルを準備してください。');
    // run() creates a fresh speaker cache. Never carry channel IDs across sources.
    const {probs}=await model.run(data.audio,(fraction=0)=>port.postMessage({fraction}));
    port.postMessage({result:sourceVoices(data.plan,probs)});
  }catch(e){port.postMessage({error:e instanceof Error?e.message:String(e)});}
};
