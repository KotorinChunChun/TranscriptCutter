import type {Segment} from '../../speech-client';
import type {Report,Span} from './meeting';

export type Tint='blue'|'green';
export type Badge={x:number;y:number;w:number;h:number;mask:Uint8Array;ink:number};
export type WindowTime={start:number;end:number};
export type Light=WindowTime & {id:number};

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
      const colored=tint==='blue'
        ? b>=96&&b-r>=30&&b-g>=26&&Math.abs(r-g)<54
        : g>=85&&g-r>=35&&g-b>=20;
      flags[i]=colored?1:0;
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
      const mask=new Uint8Array(80*12);
      let ink=0,white=0;
      for(let dy=0;dy<h;dy++)for(let dx=0;dx<w;dx++){
        const p=((y+dy)*width+x+dx)*4;
        const low=Math.min(data[p],data[p+1],data[p+2]);
        if(low<156||Math.max(data[p],data[p+1],data[p+2])-low>72)continue;
        white++;
        const k=Math.floor(dy*12/h)*80+Math.floor(dx*80/w);
        if(!mask[k]){mask[k]=1;ink++;}
      }
      if(white>=Math.max(6,w*h*.018)&&white<w*h*.48)badges.push({x,y,w,h,mask,ink});
    }
    return badges;
  };
}

// Compare only the lettering within the coloured rectangle. A tile may move within the grid.
export function sameBadge(a:Badge,b:Badge) {
  if(Math.abs(a.w-b.w)>Math.max(3,a.w*.055)||Math.abs(a.h-b.h)>2)return false;
  if(Math.abs(a.ink-b.ink)>Math.max(a.ink,b.ink)*.38)return false;
  let best=0;
  for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++) {
    let common=0;
    for(let y=Math.max(0,-dy);y<Math.min(12,12-dy);y++) {
      for(let x=Math.max(0,-dx);x<Math.min(80,80-dx);x++) {
        if(a.mask[y*80+x]&&b.mask[(y+dy)*80+x+dx])common++;
      }
    }
    best=Math.max(best,common);
  }
  return 2*best>=.78*(a.ink+b.ink);
}

// Skip gaps without captions, and sample each overlapping time window only once.
export function sampleWindows(rows:readonly WindowTime[],from:number,to:number):WindowTime[] {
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
    const count=Math.ceil((end-start)*2);
    if(windows.length+count>180000)throw Error('解析範囲を短くしてください。');
    for(let i=0;i<count;i++)windows.push({
      start:start+(end-start)*i/count,end:start+(end-start)*(i+1)/count
    });
  }
  return windows;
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

export type SpeakerPrior={lights:Light[];range:WindowTime;labels:{id:number;name?:string}[]};

// Keep the raw audio result intact for retries and for turning off visual priority.
export function prioritizeSpeakers(segments:Segment[],prior:SpeakerPrior|null) {
  if(!prior)return segments;
  const match=lightMatcher(prior.lights,new Map(prior.labels.map(l=>[l.id,l.name??''])),prior.range);
  return segments.map(row=>{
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

export function assignLights(report:Report,lights:readonly Light[],names:ReadonlyMap<number,string>,range?:WindowTime) {
  const changes:{index:number;before:string;after:string;start:number}[]=[];
  const match=lightMatcher(lights,names,range);
  const rows=report.rows.map((row,index)=>{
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
  const name=text.trim().replace(/ +/g,' ').replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]) (?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー])/gu,'$1');
  if(name.length>100||!/\p{L}/u.test(name)||/[^\p{L}\p{M}\p{N} 　・ー々.＿_()（）'’\-]/u.test(name))return '';
  return name;
}

export function agreedName(readings:readonly string[]) {
  return readings.find((name,i)=>name&&readings.indexOf(name)!==i)??'';
}
