import {useEffect,useMemo,useRef,useState} from 'react';
import {Modal} from './components/editor-ui';
import {clock,type Report} from './src/lib/meeting';
import {meetingSpeakers} from './src/lib/meeting-speakers';
import {assignLights,type Tint} from './src/lib/meeting-lights';
import {formatTime,parseTimestamp} from './src/lib/vtt';
import {readLights,type Scan,type ScanProgress} from './meeting-light-reader';
import {readBadgeNames} from './meeting-ocr';
import './meeting-lights.css';

function detectedNames(scan:Scan|null) {
  return new Map(scan?.labels.map(label=>[label.id,label.name??'']));
}

function seconds(value:string) {
  const ms=parseTimestamp(value.trim().includes('.')?value.trim():value.trim()+'.000');
  return ms===null?NaN:ms/1000;
}
const stamp=(t:number)=>formatTime(t*1000,true);

export function LightDialog({report,file,duration,position,close,apply,onBusy,cached,remember}:{
  cached:Scan|null;remember:(result:Scan)=>void;
  report:Report;file:File|null;duration:number;position:number;
  close:()=>void;apply:(next:Report,original:Report,automatic?:boolean)=>void;onBusy:(busy:boolean)=>void;
}) {
  const [tint,setTint]=useState<Tint>(cached?.tint??'blue');
  const [from,setFrom]=useState(stamp(cached?.range.start??0)),[to,setTo]=useState(stamp(cached?.range.end??duration));
  const [progress,setProgress]=useState<ScanProgress|null>(null);
  const [error,setError]=useState('');
  const [scan,setScan]=useState<Scan|null>(cached);
  const [choosing,setChoosing]=useState<number|null>(null);
  const [names,setNames]=useState(()=>detectedNames(cached));
  const [auto,setAuto]=useState(true);
  const [applied,setApplied]=useState<{original:Report;count:number}|null>(null);
  const original=applied?.original??report;
  const edited=scan?.labels.some(l=>(names.get(l.id)??'')!==(l.name??''));
  const abort=useRef<AbortController|null>(null);
  const speakers=useMemo(()=>[...meetingSpeakers(report).keys()],[report]);
  const invalid=[...names.values()].some(s=>/\s\/\s/.test(s.trim()));
  const preview=useMemo(()=>scan?assignLights(original,scan.lights,names,scan.range):null,[original,scan,names]);
  useEffect(()=>()=>{abort.current?.abort();},[]);
  async function analyse() {
    if(abort.current)return;
    const start=seconds(from),end=seconds(to);
    if(!(start>=0&&end>start&&end<=duration+.001)) {
      setError('開始と終了を動画の範囲内で指定してください。');return;
    }
    const controller=new AbortController();
    abort.current=controller;
    setError('');setProgress({done:0,total:0,time:start});onBusy(true);
    try {
      const result=await readLights(report.rows,file,{start,end},tint,controller.signal,setProgress);
      await readBadgeNames(result,controller.signal,setProgress);
      controller.signal.throwIfAborted();
      const found=detectedNames(result);
      setScan(result);remember(result);setNames(found);
      if(auto) {
        const {changes,next}=assignLights(report,result.lights,found,result.range);
        if(changes.length) {
          setApplied({original:report,count:changes.length});
          apply(next,report,true);
        }
      }
    } catch(e) {
      if(!controller.signal.aborted)setError(e instanceof Error?e.message:'録画を解析できませんでした。');
    } finally {
      abort.current=null;setProgress(null);onBusy(false);
    }
  }
  function cancel() {
    abort.current?.abort();
    close();
  }
  const count=preview?.changes.length??0;
  return <div className="meeting-lights" onDrop={e=>{e.preventDefault();e.stopPropagation();}}>
    <Modal wide title="録画の発言者を優先" onClose={cancel} footer={<>
      {scan&&<button onClick={()=>{setScan(null);setApplied(null);setChoosing(null);setNames(new Map());}}>条件に戻る</button>}
      {!scan&&!progress&&cached&&<button onClick={()=>{setScan(cached);setNames(detectedNames(cached));setError('');}}>前回の結果</button>}
      <button onClick={cancel}>{progress?'解析を中止':applied?'閉じる':'キャンセル'}</button>
      {!scan&&!progress&&<button className="meeting-generate" onClick={()=>void analyse()}>録画を解析</button>}
      {scan&&scan.labels.length>0&&<button className="meeting-generate" disabled={invalid||(applied?!edited:!count)}
        onClick={()=>{
          if(!preview||invalid||!scan)return;
          remember({...scan,labels:scan.labels.map(label=>({...label,name:names.get(label.id)?.trim()}))});
          apply(preview.next,original);
        }}>{applied?'修正を反映':count+'件に反映'}</button>}
    </>}>
      {!scan&&!progress&&<>
        <div className="ml-tint" role="group" aria-label="名札の背景色">
          <strong>名札の点灯色</strong>
          <button aria-pressed={tint==='blue'} onClick={()=>setTint('blue')}><i/>青・紫</button>
          <button aria-pressed={tint==='green'} onClick={()=>setTint('green')}><i/>緑</button>
        </div>
        <div className="ml-time">
          <label>開始<input value={from} onChange={e=>setFrom(e.target.value)}/></label>
          <label>終了<input value={to} onChange={e=>setTo(e.target.value)}/></label>
          <button onClick={()=>{setFrom(stamp(0));setTo(stamp(duration));}}>全体</button>
          <button onClick={()=>{setFrom(stamp(Math.max(0,position-30)));setTo(stamp(Math.min(duration,position+30)));}}>再生位置の前後30秒</button>
        </div>
        <label><input type="checkbox" checked={auto} onChange={e=>setAuto(e.target.checked)}/> 読み取れた話者名・会場名を自動反映</label>
        <p>対象は録画内で背景が点灯する白文字の名札です。画像はこのブラウザー内で処理します。</p>
      </>}
      {progress&&<div role="status">
        <strong>{progress.ocr?'話者名を読み取り中':'名札を検出中　'+clock(progress.time)}</strong>
        <progress max={progress.total||1} value={progress.total?progress.done:undefined}/>
        {progress.total>0&&<span>{Math.floor(100*progress.done/progress.total)}%　{progress.done} / {progress.total}</span>}
      </div>}
      {error&&<p role="alert">{error}</p>}
      {scan&&<div className="ml-summary">
        <span>解析範囲　{clock(scan.range.start)} ～ {clock(scan.range.end)}　{scan.tint==='blue'?'青・紫':'緑'}</span>
        {scan.ambiguous>0&&<span>複数点灯で除外　{scan.ambiguous}フレーム</span>}
      </div>}
      {scan&&!scan.labels.length&&<p role="status">単独で点灯した名札を特定できませんでした。元の話者を維持します。</p>}
      {scan&&scan.labels.length>0&&<>
        {scan.ocrFailed&&<p role="alert">名前の読み取りを完了できませんでした。空欄は手動で設定できます。</p>}
        {applied&&<strong role="status">{applied.count}件の発言に話者名を自動反映しました。</strong>}
        <div className="ml-summary"><strong>名札候補 {scan.labels.length}件</strong>
          <span>{applied&&!edited?'反映済み':'変更'} {count}件　維持 {report.rows.length-count}件</span>
        </div>
        <p>発言区間の60%以上で単独点灯した名前を優先。空欄は割り当てません。</p>
        <div className="ml-list">
          {scan.labels.map((label,i)=><div className="ml-label" key={label.id}>
            <span className="ml-image"><img alt={'名札候補 '+(i+1)} src={label.image}/></span>
            <span>初回 {clock(label.at)}<br/>点灯 {label.seconds.toFixed(1)}秒</span>
            <div className="ml-bind">
              <input aria-label={'名札'+(i+1)+'の話者名・会場名'} placeholder="話者名・会場名" maxLength={100}
                value={names.get(label.id)??''} onChange={e=>setNames(new Map(names).set(label.id,e.target.value))}/>
              <button aria-label={'名札'+(i+1)+'に現在の話者を選択'} aria-expanded={choosing===label.id}
                onClick={()=>setChoosing(choosing===label.id?null:label.id)}>選択</button>
            </div>
            {choosing===label.id&&<div className="ml-existing">
              {speakers.map(s=><button key={s} onClick={()=>{
                setNames(new Map(names).set(label.id,s));setChoosing(null);
              }}>{s}</button>)}
            </div>}
          </div>)}
        </div>
        {invalid&&<p role="alert">話者名に区切り文字「 / 」は使えません。</p>}
        {preview&&count>0&&<details open>
          <summary>変更内容　{count}件</summary>
          <div className="ml-changes">{preview.changes.map(c=><div key={c.index}>
            <time>{clock(c.start)}</time><span>{c.before} → <b>{c.after}</b></span>
            <span>{original.rows[c.index].text.slice(0,90)}</span>
          </div>)}</div>
        </details>}
        {report.summary&&<p>作成済みの要約とタスクは変更されません。</p>}
      </>}
    </Modal>
  </div>;
}
