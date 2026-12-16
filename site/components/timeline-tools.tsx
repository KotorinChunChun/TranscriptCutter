import {useEffect,useMemo,useState} from 'react';
import {BookOpen,Scissors} from 'lucide-react';
import {Modal} from './editor-ui';
import {ChapterPanel} from './chapter-panel';
import {bulkEdit,cutImpact,type Target} from '../src/lib/bulk-edit';
import {fitChapters,chapterBoundaries,type Interval,type Chapter,type TrimAction} from '../src/lib/chapters';
import {textCutCandidate,type EditorDocument,type EditorState,type EditorGroup} from '../src/lib/editor';
import {formatTime,parseTimestamp} from '../src/lib/vtt';
import './timeline-tools.css';

type Plan={title:string; next:EditorState; ranges:Interval[]; added:number; remaining:number; count:number};
type MenuItem={label:string;disabled?:boolean;run:()=>void};
type Config={
  active:boolean; busy:boolean; hasMedia:boolean; time:number; duration:number; readTime:()=>number; ranges:Interval[];
  doc:EditorDocument; state:EditorState; groups:EditorGroup[]; base:EditorDocument;
  pause:()=>void; position:(ms:number)=>void; play:(ms:number)=>void;
  detail:(ms:number)=>void; apply:(next:EditorState,message:string)=>void;
  bookmark:(at:Target)=>void; error:(message:string)=>void; reset:()=>void;
};

function Confirmation({plan,duration,accept,close}:{plan:Plan;duration:number;accept:()=>void;close:()=>void}) {
  return <Modal title={plan.title} onClose={close} footer={<>
    <button className="button secondary" onClick={close}>キャンセル</button>
    <button className="button danger" onClick={accept}>{plan.title==='選択したチャプターを除外'?'除外する':'カットを確定'}</button>
  </>}>
    <div className="tc-confirm">
      <div className="tc-ruler" aria-label="赤は削除、緑は残す">
        {plan.ranges.map(r=><i key={r.start} style={{left:100*r.start/duration+'%',width:100*(r.end-r.start)/duration+'%'}}/>)}
      </div>
      <strong>削除範囲</strong>
      {plan.ranges.map(r=><div className="tc-remove" key={r.start}>{formatTime(r.start,true)} ～ {formatTime(r.end,true)}</div>)}
      <div>追加で削除する時間　{formatTime(plan.added,true)}</div>
      <div>対象字幕　{plan.count}件</div>
      <div>カット後の長さ　{formatTime(plan.remaining,true)}</div>
    </div>
  </Modal>;
}

export function useTimelineEdits(p:Config) {
  const [coarse,setCoarse]=useState(true);
  const [plan,setPlan]=useState<Plan|null>(null);
  const [start,setStart]=useState('');
  const [end,setEnd]=useState('');
  const time=Math.min(p.duration,Math.max(0,Math.round(p.time)));
  function playhead(){
    const ms=p.readTime();
    return {start:ms,end:ms};
  }
  const remaining=useMemo(()=>p.duration-p.ranges.reduce((sum,r)=>sum+r.end-r.start,0),[p.duration,p.ranges]);
  useEffect(()=>{setCoarse(true);setStart('');setEnd('');},[p.base]);
  useEffect(()=>{setPlan(null);},[p.state,p.active,p.duration,p.base]);
  const marked=useMemo(()=>{
    const a=parseTimestamp(start.trim()), b=parseTimestamp(end.trim());
    return a!==null&&b!==null&&a>=0&&a<b&&b<=p.duration?{start:a,end:b}:null;
  },[start,end,p.duration]);
  function trim(action:TrimAction,target:Target,title:string) {
    if (p.busy) return;
    p.pause();
    try {
      const edit=bulkEdit(p.doc,p.state,p.duration,action,target);
      if (!edit.added) throw Error('新たに削除する区間がありません。');
      setPlan({...edit,title});
    } catch(e){p.error((e as Error).message);}
  }
  function change(chapters:Chapter[]) {
    p.pause();
    p.apply({...p.state,chapters},'チャプターを更新しました');
  }
  function exclude(chapters:Chapter[],ranges:Interval[]) {
    p.pause();
    try {
      const next={...p.state,chapters};
      setPlan({title:'選択したチャプターを除外',ranges,next,...cutImpact(p.doc,p.state,next,p.duration,ranges)});
    } catch(e){p.error((e as Error).message);}
  }
  function split(at:number,boundaries:ReturnType<typeof chapterBoundaries>) {
    try {
      change(boundaries.toggle(at));
      setCoarse(true);
    } catch(e){p.error((e as Error).message);}
  }
  function switchMode(value:boolean) {
    p.pause();p.reset();setCoarse(value);
  }
  function menu(element:Element):MenuItem[] {
    const tokenId=element.closest<HTMLElement>('[data-token-id]')?.dataset.tokenId;
    const lineId=element.closest<HTMLElement>('[data-line-id]')?.dataset.lineId;
    const groupId=element.closest<HTMLElement>('[data-group-id]')?.dataset.groupId;
    const token=tokenId?p.doc.tokenById.get(tokenId):undefined;
    const line=lineId?p.doc.lineById.get(lineId):undefined;
    const cue=line?p.doc.cueById.get(line.cueId):undefined;
    const speech=cue??p.groups.find(g=>g.id===groupId);
    if (!speech) return [];
    const utterance={start:speech.start,end:Math.min(p.duration,speech.end)};
    const items:MenuItem[]=[];
    function options(label:string,target:Target) {
      const valid=target.start<target.end;
      items.push(
        {label:'この'+label+'より前を削除',disabled:!valid||!target.start,run:()=>trim('before',target,'この'+label+'より前を削除')},
        {label:'この'+label+'より後を削除',disabled:!valid||target.end>=p.duration,run:()=>trim('after',target,'この'+label+'より後を削除')},
        {label:'この'+label+'を削除',disabled:!valid,run:()=>trim('remove',target,'この'+label+'を削除')}
      );
    }
    const point=token&&cue?{...textCutCandidate(cue,token.from,token.to),word:{cueId:token.cueId,from:token.from,to:token.to}}:null;
    const target=point??utterance;
    items.push({label:'ここから再生',disabled:!p.hasMedia,run:()=>p.play(target.start)});
    options('発言',utterance);
    if (point) options('単語',point);
    const boundaries=chapterBoundaries(fitChapters(p.state.chapters,p.duration,p.doc.cues),p.doc.cues);
    const start=boundaries.action(target.start),end=boundaries.action(target.end);
    items.push({label:start==='join'?'開始境界を結合':'ここからチャプター開始',disabled:!start,run:()=>split(target.start,boundaries)},
      {label:end==='join'?'終了境界を結合':'ここまでをチャプターにする',disabled:!end,run:()=>split(target.end,boundaries)},
      {label:'ブックマークを追加',run:()=>p.bookmark(target)});
    return items;
  }
  const marker=(label:string,value:string,set:(v:string)=>void)=><label className="tc-mark">
    <button disabled={!p.hasMedia} onClick={()=>{p.pause();set(formatTime(p.readTime(),true));}}>{label}を設定</button>
    <input value={value} placeholder="00:00:00.000" aria-label={label+'時刻'} onChange={e=>set(e.target.value)}/>
  </label>;
  const controls=<><div className="tc-tools tc-trim">
    <button aria-pressed={coarse} onClick={()=>switchMode(true)}><BookOpen size={16}/>チャプター</button>
    <button aria-pressed={!coarse} onClick={()=>switchMode(false)}><Scissors size={16}/>詳細カット</button>
    {p.hasMedia&&<>
      <button disabled={!time||time===p.duration} onClick={()=>trim('before',playhead(),'再生位置より前を削除')}>← 前を削除</button>
      <button disabled={!time||time===p.duration} onClick={()=>trim('after',playhead(),'再生位置より後を削除')}>後を削除 →</button>
    </>}
    {marker('開始',start,setStart)}{marker('終了',end,setEnd)}
    <button disabled={!marked} onClick={()=>marked&&trim('keep',marked,'選択範囲だけ残す')}>範囲だけ残す</button>
    <button disabled={!marked} onClick={()=>marked&&trim('remove',marked,'選択範囲を削除')}>範囲を削除</button>
    {(start||end)&&<button onClick={()=>{setStart('');setEnd('');}}>解除</button>}
    {start&&end&&!marked&&<span role="alert">開始・終了時刻を確認してください</span>}
  </div>
  {p.ranges.length>0&&<div className="tc-overview">
    <div className="tc-ruler" aria-label="削除済みの区間">
      {p.ranges.map(r=><i key={r.start} style={{left:100*r.start/p.duration+'%',width:100*(r.end-r.start)/p.duration+'%'}}/>)}
    </div>
    <span>カット後 {formatTime(remaining,true)}</span>
  </div>}</>;
  const panel=coarse?<ChapterPanel doc={p.doc} state={p.state} duration={p.duration} time={time} readTime={p.readTime} hasMedia={p.hasMedia}
    onChange={change} onExclude={exclude} onSeek={p.position}
    onDetail={ms=>{switchMode(false);p.detail(ms);}} onError={p.error}/>:null;
  const dialog=plan&&p.active?<Confirmation plan={plan} duration={p.duration} close={()=>setPlan(null)}
    accept={()=>{if(!p.busy){p.pause();p.apply(plan.next,'反映しました　'+plan.title);setStart('');setEnd('');setPlan(null);}}}/>:null;
  return {controls,panel,dialog,coarse,menu,showDetail:()=>setCoarse(false)};
}
