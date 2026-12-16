export type Interval = {start:number; end:number};
export type Chapter = Interval & {name:string; excluded:boolean};
export type TrimAction = 'before'|'after'|'remove'|'keep';

export function trimRanges(action:TrimAction, at:Interval, duration:number):Interval[] {
  const {start,end}=at;
  if (![start,end,duration].every(Number.isSafeInteger) || start<0 || end<start || end>duration ||
      ((action==='remove'||action==='keep') && start===end)) throw Error('開始位置と終了位置を確認してください。');
  const left={start:0,end:start},right={start:end,end:duration};
  return (action==='before'?[left]:action==='after'?[right]:action==='keep'?[left,right]:[{start,end}])
    .filter(r=>r.end>r.start);
}

export function readChapters(value:unknown,limit:number):Chapter[]|undefined {
  if (value===undefined) return;
  if (!Array.isArray(value)||!value.length||value.length>10000) throw Error('チャプターの件数が不正です。');
  let last=0;
  const chapters=value.map(c=>{
    if (!c || c.start!==last || !Number.isSafeInteger(c.end) || c.end<=last || c.end>limit ||
        typeof c.name!=='string'||!c.name.trim()||c.name.length>100||typeof c.excluded!=='boolean')
      throw Error('チャプターの境界または名前を確認してください。');
    last=c.end;
    return {name:c.name,start:c.start,end:c.end,excluded:c.excluded};
  });
  if (chapters.every(c=>c.excluded)) throw Error('残すチャプターを選んでください。');
  return chapters;
}

// A newly attached video may have an uncaptioned tail. Never extend a previous exclusion into it.
export function fitChapters(saved:readonly Chapter[]|undefined,duration:number,cues?:readonly Interval[]):Chapter[] {
  const rows=(saved??[]).filter(c=>c.start<duration).map(c=>({...c,end:Math.min(c.end,duration)}));
  const start=rows.at(-1)?.end??0;
  if(start>0&&start<duration&&cues&&!cues.some(c=>c.start<duration&&c.end>start)) {
    // Keep an uncaptioned tail outside an excluded chapter. Never create an empty extra row.
    const last=rows[rows.length-1];
    if(!last.excluded)last.end=duration;
    return rows;
  }
  if (start<duration) rows.push({start,end:duration,name:'チャプター'+(rows.length+1),excluded:false});
  return rows;
}

export function splitChapter(rows:Chapter[],at:number):Chapter[] {
  if (!Number.isSafeInteger(at)||rows.length>=10000) throw Error('境界を追加できません。');
  const index=rows.findIndex(c=>c.start<at&&at<c.end);
  if (index<0) throw Error('チャプターの途中を指定してください。');
  const c=rows[index];
  const name='チャプター'+(index+2);
  return [...rows.slice(0,index),{...c,end:at},{...c,start:at,name},
    ...rows.slice(index+1).map((item,i)=>item.name==='チャプター'+(index+i+2)
      ? {...item,name:'チャプター'+(index+i+3)} : item)];
}

export function joinChapter(rows:Chapter[],i:number):Chapter[] {
  const left=rows[i-1],right=rows[i];
  if (!left||!right||left.excluded!==right.excluded) throw Error('残す・除外の状態を揃えてから結合してください。');
  return [...rows.slice(0,i-1),{...left,end:right.end},...rows.slice(i+1).map((item,j)=>
    item.name==='チャプター'+(i+j+2)?{...item,name:'チャプター'+(i+j+1)}:item)];
}

export function setExcluded(rows:Chapter[],starts:ReadonlySet<number>,excluded:boolean):Chapter[] {
  const next=rows.map(c=>starts.has(c.start)?{...c,excluded}:c);
  if (next.every(c=>c.excluded)) throw Error('少なくとも1つのチャプターを残してください。');
  return next;
}

// Prepare once per timeline. Per-cue buttons and the moving playhead use the same limits.
export function chapterBoundaries<T extends Interval>(rows:Chapter[],cues:readonly T[]) {
  const blocks=rows.map(row=>{
    const items=cues.filter(c=>c.start<row.end&&c.end>row.start);
    let first=Infinity,last=-Infinity;
    for(const item of items) {
      first=Math.min(first,item.start);
      last=Math.max(last,item.end);
    }
    return {items,first,last};
  });
  function canJoin(index:number) {
    return index>0&&index<rows.length&&rows[index-1].excluded===rows[index].excluded;
  }
  function action(at:number) {
    if(!Number.isSafeInteger(at)||at<=0||!rows.length)return null;
    let lo=0,hi=rows.length;
    while(lo+1<hi) {
      const mid=(lo+hi)>>>1;
      if(rows[mid].start<=at)lo=mid;else hi=mid;
    }
    const row=rows[lo],block=blocks[lo];
    if(at===row.start)return canJoin(lo)?'join':null;
    if(at<=row.start||at>=row.end||rows.length>=10000||block.items.length<2)return null;
    return at>block.first&&at<block.last?'split':null;
  }
  function toggle(at:number) {
    const operation=action(at);
    if(operation==='join')return joinChapter(rows,rows.findIndex(row=>row.start===at));
    if(operation==='split')return splitChapter(rows,at);
    throw Error('字幕が両側に残る位置、または結合できる境界を選んでください。');
  }
  return {blocks,canJoin,action,toggle};
}
