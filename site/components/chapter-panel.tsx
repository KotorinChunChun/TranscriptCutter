import {Fragment,memo,useMemo,useState,useRef,useLayoutEffect,type RefObject} from 'react';
import {ChevronDown,ChevronRight,MapPin,Scissors} from 'lucide-react';
import {fitChapters,chapterBoundaries,joinChapter,setExcluded,type Chapter,type Interval} from '../src/lib/chapters';
import {chapterExcerpt,type EditorDocument,type EditorState} from '../src/lib/editor';
import {formatTime} from '../src/lib/vtt';

type Props={
  state:EditorState; doc:EditorDocument; duration:number; time:number; hasMedia:boolean; readTime:()=>number;
  onChange:(rows:Chapter[])=>void; onExclude:(rows:Chapter[],ranges:Interval[])=>void;
  onSeek:(ms:number)=>void; onDetail:(ms:number)=>void; onError:(message:string)=>void;
};

function Name({row,save}:{row:Chapter;save:(name:string)=>void}) {
  const [value,setValue]=useState(row.name);
  return <input aria-label={'チャプター名 '+row.name} value={value} maxLength={100}
    onChange={e=>setValue(e.target.value)}
    onKeyDown={e=>{
      if (e.nativeEvent.isComposing) return;
      if(e.key==='Enter') e.currentTarget.blur();
      if(e.key==='Escape'){e.stopPropagation();setValue(row.name);}
    }}
    onBlur={()=>{
      const name=value.trim()||row.name;
      setValue(name);
      if (name!==row.name) save(name);
    }}/>;
}

type Actions={onSeek:(ms:number)=>void;split:(ms:number)=>void;toggleFold:(start:number)=>void};

// The playhead changes frequently. Reuse the transcript until its chapter or fold state changes.
const ChapterText=memo(function ChapterText({c,cues,closed,hasMedia,actions,boundaries}:{
  boundaries:ReturnType<typeof chapterBoundaries>;
  c:Chapter; cues:EditorDocument['cues']; closed:boolean; hasMedia:boolean; actions:RefObject<Actions>;
}) {
  const expandable=cues.length>2;
  const preview=closed&&expandable?[cues[0],cues[cues.length-1]]:cues;
  return preview.map((cue,j)=><Fragment key={cue.id}>
    {closed&&expandable&&j===1&&<button type="button" className="tc-gap" aria-expanded={false}
      title={c.name+'を展開'} onClick={()=>actions.current.toggleFold(c.start)}>… 中略 {cues.length-2}件 …</button>}
    <div className="tc-cue">
      <button className="tc-time" disabled={!hasMedia} onClick={()=>actions.current.onSeek(Math.max(c.start,cue.start))}>
        {formatTime(Math.max(c.start,cue.start),true)}
      </button>
      <span className="tc-voice">{cue.speaker||'話者不明'}</span>
      <span className="tc-caption">{cue.start<c.start||cue.end>c.end?chapterExcerpt(cue,c):cue.text}</span>
      {!closed&&<div className="tc-splits">
        <button disabled={cues.length<2||cue.start<c.start||!boundaries.action(cue.start)}
          onClick={()=>actions.current.split(cue.start)}>
          {cues.length>1&&cue.start===c.start&&c.start>0?'前と結合':'ここから'}
        </button>
        <button disabled={cues.length<2||cue.end>c.end||!boundaries.action(cue.end)}
          onClick={()=>actions.current.split(cue.end)}>
          {cues.length>1&&cue.end===c.end&&boundaries.action(cue.end)==='join'?'次と結合':'ここまで'}
        </button>
      </div>}
    </div>
  </Fragment>);
});

export const ChapterPanel=memo(function ChapterPanel({state,doc,duration,time,readTime,onChange,onExclude,onSeek,onDetail,onError,hasMedia}:Props) {
  const rows=useMemo(()=>fitChapters(state.chapters,duration,doc.cues),[state.chapters,duration,doc.cues]);
  const [selected,setSelected]=useState(new Set<number>());
  const [folded,setFolded]=useState(new Set<number>());
  const [anchor,setAnchor]=useState<number|null>(null);
  const boundaries=useMemo(()=>chapterBoundaries(rows,doc.cues),[doc,rows]);
  const count=rows.filter(c=>selected.has(c.start)).length;
  function change(fn:()=>Chapter[]) {
    try {onChange(fn());setSelected(new Set());setAnchor(null);}
    catch(e){onError((e as Error).message);}
  }
  function split(at:number) {
    change(()=>boundaries.toggle(at));
  }
  function toggle(starts:Set<number>,exclude:boolean) {
    try {
      const affected=rows.filter(c=>starts.has(c.start)&&c.excluded!==exclude);
      if (!affected.length) return;
      const next=setExcluded(rows,starts,exclude);
      if (exclude) onExclude(next,affected);
      else onChange(next);
    } catch(e){onError((e as Error).message);}
  }
  function select(i:number,shift:boolean) {
    const next=new Set(selected);
    const from=shift && anchor!==null?anchor:i;
    const checked=!next.has(rows[i].start);
    for (const c of rows.slice(Math.min(from,i),Math.max(from,i)+1)) {
      if (checked) next.add(c.start);else next.delete(c.start);
    }
    setAnchor(i);setSelected(next);
  }
  function toggleFold(start:number) {
    const next=new Set(folded);
    if(!next.delete(start)) next.add(start);
    setFolded(next);
  }
  const actions=useRef({onSeek,split,toggleFold});
  useLayoutEffect(()=>{actions.current={onSeek,split,toggleFold};});
  const allClosed=rows.length>0&&rows.every(c=>folded.has(c.start));
  const splitHere=boundaries.action(time);
  return <>
    <div className="tc-tools chapter-actions">
      <button className="tc-accent" disabled={!hasMedia||!splitHere} onClick={()=>split(readTime())}>
        <Scissors size={16}/>{splitHere==='join'?'再生位置で結合':'再生位置で分割'}
      </button>
      <button onClick={()=>setFolded(new Set(allClosed?[]:rows.map(c=>c.start)))}>
        {allClosed?'すべて展開':'すべて折りたたむ'}
      </button>
      <span>{rows.length}章 · {count}件選択</span>
      <button disabled={!count} onClick={()=>toggle(selected,true)}>選択を除外</button>
      <button disabled={!count} onClick={()=>toggle(selected,false)}>選択を戻す</button>
      {count>0&&<button onClick={()=>{setSelected(new Set());setAnchor(null);}}>選択解除</button>}
    </div>
    <section className="workspace-scroll-panel chapter-list" aria-label="チャプター一覧">
      {rows.map((c,i)=>{
        const cues=boundaries.blocks[i].items,closed=folded.has(c.start);
        const current=time>=c.start&&time<c.end;
        return <article key={c.start} className={'tc-chapter'+(c.excluded?' excluded':'')+(current?' current':'')}>
          <header className="tc-tools">
            <input type="checkbox" title="Shiftで連続選択" aria-label={c.name+'を選択'} checked={selected.has(c.start)}
              onChange={e=>select(i,(e.nativeEvent as MouseEvent).shiftKey)}/>
            <button aria-label={c.name+(closed?'を展開':'を折りたたむ')} aria-expanded={!closed}
              onClick={()=>toggleFold(c.start)}>
              {closed?<ChevronRight size={18}/>:<ChevronDown size={18}/>}
            </button>
            <Name key={c.name} row={c} save={name=>onChange(rows.map(r=>r===c?{...r,name}:r))}/>
            <button className="tc-time" title="開始位置にジャンプ" disabled={!hasMedia} onClick={()=>onSeek(c.start)}>
              <MapPin size={15}/>{formatTime(c.start,true)}
            </button>
            <span>～ {formatTime(c.end,true)} · {cues.length}件</span>
            <button className="tc-chapter-toggle" aria-pressed={c.excluded} aria-label={c.name+(c.excluded?'を戻す':'を除外')}
              onClick={()=>toggle(new Set([c.start]),!c.excluded)}>{c.excluded?'除外中 · 戻す':'除外する'}</button>
            <button onClick={()=>onDetail(c.start)}>詳細へ</button>
            {i>0&&<button disabled={!boundaries.canJoin(i)} title={boundaries.canJoin(i)?undefined:'残す・除外の状態を揃えてください'}
              onClick={()=>change(()=>joinChapter(rows,i))}>前と結合</button>}
            {cues.length===1&&i+1<rows.length&&<button disabled={!boundaries.canJoin(i+1)}
              title={boundaries.canJoin(i+1)?undefined:'残す・除外の状態を揃えてください'}
              onClick={()=>change(()=>joinChapter(rows,i+1))}>次と結合</button>}
          </header>
          {!cues.length&&<div className="tc-gap">字幕なし</div>}
          <ChapterText c={c} boundaries={boundaries} cues={cues} closed={closed} hasMedia={hasMedia} actions={actions}/>
        </article>;
      })}
    </section>
  </>;
});
