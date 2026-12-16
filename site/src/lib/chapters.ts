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
export function fitChapters(saved:readonly Chapter[]|undefined,duration:number):Chapter[] {
  const rows=(saved??[]).filter(c=>c.start<duration).map(c=>({...c,end:Math.min(c.end,duration)}));
  const start=rows.at(-1)?.end??0;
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
  return [...rows.slice(0,i-1),{...left,end:right.end},...rows.slice(i+1)];
}

export function setExcluded(rows:Chapter[],starts:ReadonlySet<number>,excluded:boolean):Chapter[] {
  const next=rows.map(c=>starts.has(c.start)?{...c,excluded}:c);
  if (next.every(c=>c.excluded)) throw Error('少なくとも1つのチャプターを残してください。');
  return next;
}
