import {combineReview} from './meeting-review';
import {sourceMatcher,type SourceResult} from './source-voices';
import type {Segment} from '../../speech-client';
import type {Report,Span} from './meeting';

export type Tint='blue'|'green';
export type Badge={x:number;y:number;w:number;h:number;mask:Uint8Array;ink:number};
export type WindowTime={start:number;end:number};
export type Light=WindowTime & {id:number};

function tinted(r:number,g:number,b:number,tint:Tint) {
  return tint==='blue'
    ? b>=96&&b-r>=30&&b-g>=26&&Math.abs(r-g)<54
    : g>=85&&g-r>=35&&g-b>=20;
}

// Reuse the component buffers while scanning long recordings.
export function badgeDetector(width:number,height:number,tint:Tint) {
  const pixels=width*height;
  const flags=new Uint8Array(pixels);
  const queue=new Int32Array(pixels);
  return (data:Uint8ClampedArray):Badge[]=>{
    if(data.length!==pixels*4)throw Error('画像サイズが一致しません。');
    const badges:Badge[]=[];
    for(let i=0,p=0;i<pixels;i++,p+=4) {
      const r=data[p],g=data[p+1],b=data[p+2];
      flags[i]=tinted(r,g,b,tint)?1:0;
    }
    function visit(i:number,n:number) {
      if(flags[i]){flags[i]=0;queue[n++]=i;}
      return n;
    }
    // A name plate is a compact horizontal rectangle with bright characters inside.
    for(let start=flags.indexOf(1);start>=0;start=flags.indexOf(1,start+1)) {
      let size=visit(start,0),x=width,y=height,right=0,bottom=0;
      for(let j=0;j<size;j++) {
        const i=queue[j],col=i%width,row=(i/width)|0;
        x=Math.min(x,col);right=Math.max(right,col);y=Math.min(y,row);bottom=Math.max(bottom,row);
        if(col>0)size=visit(i-1,size);
        if(col+1<width)size=visit(i+1,size);
        if(row>0)size=visit(i-width,size);
        if(row+1<height)size=visit(i+width,size);
      }
      const w=right-x+1,h=bottom-y+1;
      if(h<8||h>Math.max(28,height*.085)||w<h*1.3||w>width*.55||size<w*h*.48)continue;
      if(!plausibleBadge(w,h,height))continue;
      // A striped background can split a continuous room turn. For sparse
      // components require a coloured rim, allowing rounded corners.
      if(size<w*h*.65) {
        let rim=0;
        for(let j=0;j<size;j++) {
          const col=queue[j]%width,row=(queue[j]/width)|0;
          if(col===x||col===right||row===y||row===bottom)rim++;
        }
        if(rim<(2*w+2*h-4)*.55)continue;
      }
      const badge=lettering(data,width,x,y,w,h);
      if(hasText(badge))badges.push(badge);
    }
    return badges;
  };
}

// Count tinted pixels on a sparse grid between detailed scans. Keep monitoring
// the entire picture: even an unseen second tile can flash between two anchors.
export function adaptiveBadgeDetector(width:number,height:number,tint:Tint) {
  const detect=badgeDetector(width,height,tint);
  const step=Math.max(2,Math.floor(height*.013/3));
  const cols=Math.ceil(width/step);
  const tile=3,blocks=Math.ceil(cols/tile);
  const counts=new Uint8Array(blocks*Math.ceil(height/(step*tile)));
  const baseline=new Uint8Array(counts.length);
  let previous:Badge[]=[],untilScan=0;
  function probe(data:Uint8ClampedArray) {
    counts.fill(0);
    for(let y=0,row=0;y<height;y+=step,row++) {
      const offset=Math.floor(row/tile)*blocks;
      for(let x=0,p=y*width*4;x<width;x+=step,p+=4*step) {
        const r=data[p],g=data[p+1],b=data[p+2];
        if(tinted(r,g,b,tint))counts[offset+Math.floor(x/(step*tile))]++;
      }
    }
  }
  function changed(data:Uint8ClampedArray) {
    // Hysteresis avoids rescanning on a single noisy edge pixel.
    for(let i=0;i<counts.length;i++)
      if(counts[i]>=5&&baseline[i]<=2||baseline[i]>=5&&counts[i]<=2)return true;
    // A name may change in place without moving the coloured rectangle.
    for(const b of previous){
      const now=lettering(data,width,b.x,b.y,b.w,b.h);
      if(!hasText(now)||!sameBadge(b,now))return true;
    }
    return false;
  }
  const scan=(data:Uint8ClampedArray)=>{
    if(data.length!==width*height*4)throw Error('画像サイズが一致しません。');
    probe(data);
    const change=untilScan>0&&changed(data);
    scan.detailed=untilScan===0||change;
    if(scan.detailed) {
      previous=detect(data);
      baseline.set(counts);
      // Recheck the next 100 ms after a transition, then resume 500 ms cadence.
      untilScan=change?1:5;
    }
    untilScan--;
    return previous;
  };
  scan.detailed=false;
  return scan;
}

// Keep the original three OCR candidates first. Reserve additional slots
// for increasingly distant observations without retaining a frame history.
export function sampleSlot(count:number) {
  if(count===1)return 0;
  if(count>=2&&(count&(count-1))===0)return 1;
  if(count<5)return -1;
  const level=Math.log2(count/5);
  return Number.isInteger(level)?2+level%8:-1;
}

export async function readWithRetry<T>(samples:readonly T[],read:(sample:T)=>Promise<string>) {
  const frames:string[]=[];
  for(const sample of samples) {
    frames.push(await read(sample));
    if(frames.length>=3){
      const votes=frames.filter(Boolean);
      if(new Set(votes).size>1||votes.length>=2)break;
    }
  }
  return frames;
}

// Small coloured decorations and very thin lines cause false simultaneous lights.
export function plausibleBadge(w:number,h:number,frameHeight:number) {
  return h>=Math.max(8,frameHeight*.013)&&w>=h*1.8&&w<=h*16;
}

export function hasText({white,inner,w,h}:{white:number;inner:number;w:number;h:number}) {
  return white>=Math.max(6,w*h*.018)&&white<w*h*.48&&inner>=white*.65;
}

// Preserve the brightness of each glyph at source resolution. Different names
// of similar length can have almost identical downsampled binary masks.
export function lettering(data:Uint8ClampedArray,stride:number,x:number,y:number,w:number,h:number) {
  const mask=new Uint8Array(w*h);
  let ink=0,white=0,inner=0;
  for(let dy=0;dy<h;dy++)for(let dx=0;dx<w;dx++){
    const p=((y+dy)*stride+x+dx)*4;
    const low=Math.min(data[p],data[p+1],data[p+2]);
    if(low>=156&&Math.max(data[p],data[p+1],data[p+2])-low<=72){
      white++;
      if(dx>=2&&dx<w-2&&dy>=2&&dy<h-2)inner++;
    }
    const v=Math.max(0,low-130);
    mask[dy*w+dx]=v;
    ink+=v*v;
  }
  return {x,y,w,h,mask,ink:Math.sqrt(ink),white,inner};
}

export function badgeScore(a:Badge,b:Badge) {
  if(!a.ink||!b.ink||Math.abs(a.w-b.w)>Math.max(3,a.w*.055)||Math.abs(a.h-b.h)>2)return 0;
  let best=0;
  for(const dy of [0,-1,1])for(const dx of [0,-1,1,-2,2]) {
    let dot=0;
    const right=Math.min(a.w,b.w-dx),bottom=Math.min(a.h,b.h-dy);
    for(let y=Math.max(0,-dy);y<bottom;y++){
      const src=y*a.w,dst=(y+dy)*b.w+dx;
      for(let x=Math.max(0,-dx);x<right;x++)dot+=a.mask[src+x]*b.mask[dst+x];
    }
    best=Math.max(best,dot/(a.ink*b.ink));
    if(best>.9999)break;
  }
  return best;
}

export function sameBadge(a:Badge,b:Badge) {
  return badgeScore(a,b)>=.90;
}

export function matchBadge(groups:readonly {badge:Badge}[],badge:Badge) {
  let id=-1,top=0,next=0;
  for(let i=0;i<groups.length;i++){
    const score=badgeScore(groups[i].badge,badge);
    if(score>top){next=top;top=score;id=i;}
    else next=Math.max(next,score);
  }
  if(top<.90)return 'new';
  return top-next<.025?'ambiguous':id;
}

// Require the same reading on distinct frames. A competing reading is
// never resolved by taking a majority of resizes of a single frame.
export function confirmedName(frames:readonly string[]) {
  const votes=frames.filter(Boolean);
  return votes.length>=2&&new Set(votes).size===1?votes[0]:'';
}

// Skip gaps without captions, and sample each overlapping time window only once.
export function sampleWindows(rows:readonly WindowTime[],from:number,to:number,hz:2|10=2):WindowTime[] {
  const spans:WindowTime[]=[];
  for(const row of rows) {
    const start=Math.max(row.start,from),end=Math.min(row.end,to);
    if(end<=start)continue;
    const last=spans.at(-1);
    if(last&&last.end>=start)last.end=Math.max(last.end,end);
    else spans.push({start,end});
  }
  const windows:WindowTime[]=[];
  for(const {start,end} of spans) {
    const count=Math.ceil((end-start)*hz);
    if(windows.length+count>90000*hz)throw Error('解析範囲を短くしてください。');
    for(let i=0;i<count;i++)windows.push({
      start:start+(end-start)*i/count,end:start+(end-start)*(i+1)/count
    });
  }
  return windows;
}


// Before captions exist, a second tile may flash and disappear between two
// identical observations. Sample the gaps too, not just known speaker changes.
export function recordingWindows(range:WindowTime) {
  return sampleWindows([range],range.start,range.end,10);
}

function lightMatcher(lights:readonly Light[],names:ReadonlyMap<number,string>,range?:WindowTime) {
  return function match(span:Span) {
    if(!(span.end>span.start))return span.speaker;
    if(range&&(span.start<range.start||span.end>range.end))return span.speaker;
    // Evidence is weighted by elapsed time, including unknown and ambiguous samples in the denominator.
    const votes=new Map<string,number>();
    let lo=0,hi=lights.length;
    while(lo<hi) {
      const mid=(lo+hi)>>>1;
      if(lights[mid].end<=span.start)lo=mid+1;else hi=mid;
    }
    for(let i=lo;i<lights.length&&lights[i].start<span.end;i++) {
      const hit=lights[i],name=names.get(hit.id)?.trim();
      if(!name||name.length>100||/\s\/\s|[\r\n\u0000-\u001f]/u.test(name))continue;
      const overlap=Math.min(span.end,hit.end)-Math.max(span.start,hit.start);
      votes.set(name,(votes.get(name)??0)+overlap);
    }
    for(const [name,time] of votes)if(time>=(span.end-span.start)*.6)return name;
    return span.speaker;
  };
}

export type SpeakerPrior={result?:SourceResult;lights:Light[];range:WindowTime;labels:{id:number;name?:string}[]};

// Keep the raw audio result intact for retries and for turning off visual priority.
export function prioritizeSpeakers(segments:Segment[],prior:SpeakerPrior|null) {
  if(!prior)return segments;
  const match=lightMatcher(prior.lights,new Map(prior.labels.map(l=>[l.id,l.name??''])),prior.range);
  const local=prior.result&&sourceMatcher(prior.result,prior.range);
  return segments.map(row=>{
    if(local){
      const resolved=local(row,match({...row,speaker:''}));
      if(!resolved)return row;
      return {...row,speaker:resolved.speaker,speakerIntervals:resolved.intervals,
        speakerReviewed:undefined,speakerReviewReason:undefined,...combineReview(row,resolved.flags),speakerSource:'nameplate-local',speakerTimingSource:'nameplate-local',
        speakerCandidates:[],speakerCoverage:undefined};
    }
    const spans:Span[]=Array.isArray(row.speakerIntervals)?row.speakerIntervals:[];
    if(!spans.length) {
      const speaker=match({...row,speaker:row.speaker??''});
      return !speaker||speaker===row.speaker?row:{...row,speaker};
    }
    const intervals=spans.map(span=>{
      const speaker=match(span);
      return speaker===span.speaker?span:{...span,speaker};
    });
    if(intervals.every((item,i)=>item===spans[i]))return row;
    return {...row,speaker:[...new Set(intervals.map(s=>s.speaker))].join(' / '),speakerIntervals:intervals};
  });
}

export function assignLights(report:Report,lights:readonly Light[],names:ReadonlyMap<number,string>,range?:WindowTime,result?:SourceResult) {
  const changes:{index:number;before:string;after:string;start:number}[]=[];
  const match=lightMatcher(lights,names,range);
  const local=result&&range&&sourceMatcher(result,range);
  const rows=report.rows.map((row,index)=>{
    if(local){
      const resolved=local(row,match({...row,speaker:''}));
      if(!resolved)return row;
      const {speaker,intervals}=resolved;
      if(speaker!==row.speaker)changes.push({index,before:row.speaker,after:speaker,start:row.start});
      const {speakerReviewed:_,speakerReviewReason:__,...original}=row;
      return {...original,speaker,intervals,...combineReview(row,resolved.flags)};
    }
    const intervals=row.intervals.map(s=>({...s,speaker:match(s)}));
    if(intervals.length&&intervals.every((s,i)=>s.speaker===row.intervals[i].speaker))return row;
    const speaker=intervals.length?[...new Set(intervals.map(s=>s.speaker))].join(' / '):match(row);
    if(!intervals.length&&row.speaker===speaker)return row;
    changes.push({index,before:row.speaker,after:speaker,start:row.start});
    return {...row,speaker,intervals};
  });
  return {next:{...report,rows},changes};
}

// Keep uncertain reads out of both automatic assignment and cached suggestions.
export function badgeName(text:string,confidence:number) {
  if(!Number.isFinite(confidence)||confidence<70)return '';
  const name=text.trim().replace(/ +/g,' ').replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]) (?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー])/gu,'$1')
    .replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]) (?=\d)/gu,'$1')
    .replace(/(\d) (?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー])/gu,'$1');
  if(name.length>100||!/\p{L}/u.test(name)||/[^\p{L}\p{M}\p{N} 　・ー々.＿_()（）'’\-]/u.test(name))return '';
  return name;
}

export function agreedName(readings:readonly string[]) {
  return readings.find((name,i)=>name&&readings.indexOf(name)!==i)??'';
}

// Deterministic bilinear scaling keeps the same small strokes across canvas implementations.
export function badgeRaster(src:Uint8ClampedArray,w:number,h:number,height:number) {
  const scale=Math.min(8,Math.max(1,height/h));
  const width=Math.floor(w*scale)+32,rows=Math.floor(h*scale)+32;
  const data=new Uint8ClampedArray(width*rows*4).fill(255);
  function light(x:number,y:number) {
    const i=(Math.max(0,Math.min(h-1,y))*w+Math.max(0,Math.min(w-1,x)))*4;
    return src[i]*.3+src[i+1]*.6+src[i+2]*.1;
  }
  for(let y=0;y<rows-32;y++)for(let x=0;x<width-32;x++){
    const u=(x+.5)/scale-.5,v=(y+.5)/scale-.5,left=Math.floor(u),top=Math.floor(v);
    const a=u-left,b=v-top;
    const value=(1-b)*((1-a)*light(left,top)+a*light(left+1,top))
      +b*((1-a)*light(left,top+1)+a*light(left+1,top+1));
    const p=((y+16)*width+x+16)*4;
    data[p]=data[p+1]=data[p+2]=(225-value)*2.5;
  }
  return {width,height:rows,data};
}
