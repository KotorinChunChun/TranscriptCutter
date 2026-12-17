import type {speakerStats} from './meeting';

export type Speakers=ReturnType<typeof speakerStats>['speakers'];
export type Selection={solo:string|null;muted:ReadonlySet<string>};
export const everyone:Selection={solo:null,muted:new Set()};
export function toggleSpeaker(selection:Selection,name:string,mode:'solo'|'mute'):Selection {
  if(mode==='solo')return selection.solo===name?everyone:{...everyone,solo:name};
  const muted=new Set(selection.muted);
  if(!muted.delete(name))muted.add(name);
  return {solo:null,muted};
}

type Change={time:number;gain:number};
// One mixed audio track: a blocked voice always takes precedence during overlaps.
export function speakerGain(speakers:Speakers,{solo,muted}:Selection) {
  const events=new Map<number,{target:number;blocked:number}>();
  function edge(time:number,target:boolean,delta:number) {
    const event=events.get(time)??{target:0,blocked:0};
    if(target)event.target+=delta;
    else event.blocked+=delta;
    events.set(time,event);
  }
  for(const speaker of speakers) {
    if(solo===null&&!muted.has(speaker.name))continue;
    for(const {start,end} of speaker.ranges) {
      edge(start,speaker.name===solo,1);
      edge(end,speaker.name===solo,-1);
    }
  }
  const changes:Change[]=[{time:0,gain:solo===null?1:0}];
  let target=0,blocked=0;
  for(const [time,event] of [...events].sort(([a],[b])=>a-b)) {
    target+=event.target;blocked+=event.blocked;
    const gain=blocked===0&&(solo===null||target>0)?1:0;
    if(gain!==changes.at(-1)!.gain)changes.push({time,gain});
  }
  return changes;
}

// Schedule ahead on the audio clock so short turns at 4x do not depend on animation frames.
export function scheduleGain(param:Pick<AudioParam,'cancelScheduledValues'|'setValueAtTime'>,
    changes:readonly Change[],now:number,position:number,speed:number) {
  param.cancelScheduledValues(now);
  let lo=0,hi=changes.length;
  while(lo+1<hi) {
    const mid=(lo+hi)>>>1;
    if(changes[mid].time<=position)lo=mid;else hi=mid;
  }
  param.setValueAtTime(changes[lo].gain,now);
  if(speed<=0)return;
  for(let i=lo+1;i<changes.length;i++) {
    const delay=(changes[i].time-position)/speed;
    if(delay>5)break;
    param.setValueAtTime(changes[i].gain,now+delay);
  }
}

// The gain map already excludes overlapping voices. Look for the next
// audible window in that same map so seek and mute boundaries agree.
export function soloPosition(changes:readonly Change[],position:number) {
  let lo=0,hi=changes.length;
  while(lo+1<hi) {
    const mid=(lo+hi)>>>1;
    if(changes[mid].time<=position)lo=mid;else hi=mid;
  }
  if(changes[lo].gain)return {action:'play',end:changes[lo+1]?.time} as const;
  const next=changes[lo+1];
  return next?{action:'seek',start:next.time} as const:{action:'pause'} as const;
}
