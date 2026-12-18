import {localReview} from './meeting-review';
import type {Light,WindowTime} from './meeting-lights';
import type {Span} from './meeting';

export type SourcePiece=WindowTime & {offset:number};
export type SourcePlan={name:string;pieces:SourcePiece[];samples:number};
export type LocalVoices={name:string;voices:Span[];tree:boolean};
export const collective=(name:string)=>/会議室|部$/u.test(name.trim());
export const sampleRate=16000;
const padding=3200; // 200 ms silence at a splice, never audio from a neighbouring tile.

// Sweep the edges before decoding: simultaneous labels must never train two
// independent speaker caches on the same mixed samples.
export function sourcePlans(lights:readonly Light[],names:ReadonlyMap<number,string>) {
  const events=new Map<number,{id:number;delta:number}[]>();
  function edge(t:number,id:number,delta:number) {
    if(!events.has(t))events.set(t,[]);
    events.get(t)!.push({id,delta});
  }
  for(const l of lights)if(l.start>=0&&l.end>l.start&&Number.isFinite(l.end)){
    edge(l.start,l.id,1);edge(l.end,l.id,-1);
  }
  const active=new Map<number,number>(),plans=new Map<string,SourcePlan>();
  let prev=0;
  for(const [time,eventsAtTime] of [...events].sort(([a],[b])=>a-b)) {
    if(active.size===1&&time>prev) {
      const name=names.get(active.keys().next().value!)?.trim();
      if(name) {
        const plan=plans.get(name)??{name,pieces:[],samples:0};
        const last=plan.pieces.at(-1);
        if(last?.end===prev)last.end=time;
        else plan.pieces.push({start:prev,end:time,offset:0});
        plans.set(name,plan);
      }
    }
    for(const {id,delta} of eventsAtTime) {
      const count=(active.get(id)??0)+delta;
      if(count)active.set(id,count);else active.delete(id);
    }
    prev=time;
  }
  for(const plan of plans.values()){
    for(const p of plan.pieces) {
      p.offset=plan.samples+padding;
      plan.samples=p.offset+Math.round(p.end*sampleRate)-Math.round(p.start*sampleRate);
    }
    plan.samples+=padding;
  }
  return [...plans.values()].sort((a,b)=>b.samples-a.samples);
}

export function copySource(plan:SourcePlan,target:Float32Array,audio:Float32Array,from:number) {
  const first=Math.round(from*sampleRate);
  for(const p of plan.pieces) {
    const start=Math.round(p.start*sampleRate),end=Math.round(p.end*sampleRate);
    const a=Math.max(first,start),b=Math.min(first+audio.length,end);
    if(a<b)target.set(audio.subarray(a-first,b-first),p.offset+a-start);
  }
}

// Nemotron returns 8 independent probabilities every 10 ms. Keep simultaneous
// turns rather than picking the largest probability at each frame.
type Run=WindowTime & {channel:number;clear:number};
// A short dip is eligible only between two observations of the same voice
// within this uninterrupted tile. A competing voice or silence vetoes it.
function continuousVoice(probs:Float32Array,first:number,channel:number,from:number,to:number) {
  if(to-from>45)return false;
  for(let k=from;k<to;k++) {
    const at=(first+k)*8,own=probs[at+channel];
    if(!(own>=.20))return false;
    for(let j=0;j<8;j++)if(j!==channel&&probs[at+j]>own-.08)return false;
  }
  return true;
}

export function sourceVoices(plan:SourcePlan,probs:Float32Array):LocalVoices {
  if(probs.length!==Math.floor(plan.samples/160)*8)throw Error('話者分離の時間軸が一致しません。');
  const group=collective(plan.name);
  const runs:Run[]=[];
  const threshold=group ? .40 : .45;
  for(const piece of plan.pieces) {
    const first=Math.round(piece.offset/160);
    const length=Math.round((piece.end-piece.start)*100);
    for(let c=0;c<8;c++) {
      let start=-1,last=-1,clear=0;
      for(let k=0;k<=length;k++) {
        const at=(first+k)*8;
        const active=k<length&&probs[at+c]>=threshold;
        // Keep the existing 100 ms tolerance. For longer gaps wait for
        // the next active frame before deciding whether to join the runs.
        const gap=k-last-1;
        if(start>=0&&(k===length||active&&gap>10&&
          (!group||!continuousVoice(probs,first,c,last+1,k)))) {
          const begin=piece.start+start/100,end=Math.min(piece.end,piece.start+(last+1)/100);
          if(end-begin>=.14)runs.push({start:begin,end,channel:c,clear:clear/100});
          start=-1;clear=0;
        }
        if(active) {
          if(start<0)start=k;
          last=k;
          if(probs[at+c]>=.8) {
            let alone=true;
            for(let j=0;j<8;j++)if(j!==c&&probs[at+j]>.25){alone=false;break;}
            if(alone)clear++;
          }
        }
      }
    }
  }
  runs.sort((a,b)=>a.start-b.start||a.channel-b.channel);
  const support=Array.from({length:8},(_,channel)=>{
    const own=runs.filter(r=>r.channel===channel);
    return {channel,seconds:own.reduce((n,r)=>n+r.end-r.start,0),
      clear:own.reduce((n,r)=>n+r.clear,0),turns:own.filter(r=>r.clear>=.7).length};
  }).sort((a,b)=>b.seconds-a.seconds);
  // Be permissive for detection, but require sustained evidence of a second
  // independent voice before converting a personal name into a parent node.
  const accepted=support.filter(s=>group?s.seconds>=.6:
    s.clear>=4&&(s.turns>=2||s.clear>=10)&&s.seconds>=support[0].seconds*.025);
  // A one-way change of microphone or bandwidth can resemble a new person.
  // Require a return to a previous clear voice on a personal tile.
  const seen=new Set<number>();
  let previous=-1,returned=false;
  if(!group&&accepted.length>=2)for(const run of runs) {
    if(run.clear<1.2||run.channel===previous||!accepted.some(s=>s.channel===run.channel))continue;
    if(seen.has(run.channel)){returned=true;break;}
    previous=run.channel;
    seen.add(previous);
  }
  const tree=group||returned;
  const numbers=new Map<number,number>();
  const voices:Span[]=[];
  for(const r of runs) {
    const ok=accepted.some(s=>s.channel===r.channel);
    if(tree&&ok&&!numbers.has(r.channel))numbers.set(r.channel,numbers.size+1);
    const speaker=tree?plan.name+'-話者'+(numbers.get(r.channel)??'不明'):plan.name;
    if(!ok&&tree)continue;
    voices.push({speaker,start:r.start,end:r.end});
  }
  return {name:plan.name,tree,voices};
}

export type SourceResult={sources:LocalVoices[];ambiguous:WindowTime[]};

export function sourceMatcher(result:SourceResult,range:WindowTime) {
  const spans=result.sources.flatMap(s=>s.voices).sort((a,b)=>a.start-b.start);
  const ends:number[]=[];
  for(const s of spans)ends.push(Math.max(ends.at(-1)??0,s.end));
  const ambiguous=[...result.ambiguous].sort((a,b)=>a.start-b.start);
  const parents=new Set(result.sources.filter(s=>s.tree).map(s=>s.name));
  return (row:WindowTime,fallback:string)=>{
    if(row.start<range.start||row.end>range.end)return null;
    let lo=0,hi=spans.length;
    while(lo<hi) {
      const mid=(lo+hi)>>>1;
      if(ends[mid]<=row.start)lo=mid+1;else hi=mid;
    }
    const intervals:Span[]=[];
    for(let i=lo;i<spans.length&&spans[i].start<row.end;i++){
      const s=spans[i],start=Math.max(row.start,s.start),end=Math.min(row.end,s.end);
      if(end-start>=Math.min(.08,(row.end-row.start)/2))intervals.push({speaker:s.speaker,start,end});
    }
    // Two lit tiles on a mono track are not two independently observed voices.
    // Preserve time and flag it rather than teaching either source this mixture.
    // The detector emits disjoint windows in time order.
    lo=0;hi=ambiguous.length;
    while(lo<hi){
      const mid=(lo+hi)>>>1;
      if(ambiguous[mid].end<=row.start)lo=mid+1;else hi=mid;
    }
    for(let i=lo;i<ambiguous.length&&ambiguous[i].start<row.end;i++){
      const w=ambiguous[i];
      const start=Math.max(w.start,row.start),end=Math.min(w.end,row.end);
      if(end-start+1e-8>=Math.min(.1,w.end-w.start,(row.end-row.start)/2))intervals.push({speaker:'同時点灯・要確認',start,end});
    }
    intervals.sort((a,b)=>a.start-b.start);
    const label=parents.has(fallback)?fallback+'-話者不明':fallback||'話者不明';
    const speaker=intervals.length?[...new Set(intervals.map(s=>s.speaker))].join(' / '):label;
    const flags=localReview(intervals);
    return {speaker,intervals,review:flags.speakerNeedsReview,flags};
  };
}

export function voiceParts(name:string) {
  const match=/^(.+)-(話者(?:[1-9]\d*|不明))$/u.exec(name);
  return match?{parent:match[1],child:match[2]}:null;
}
