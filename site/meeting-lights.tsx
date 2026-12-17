import {useEffect,useMemo,useRef,useState,type RefObject} from 'react';
import {createPortal} from 'react-dom';
import {ScanLine} from 'lucide-react';
import {Modal} from './components/editor-ui';
import {clock} from './src/lib/meeting';
import type {Tint} from './src/lib/meeting-lights';
import {formatTime,parseTimestamp} from './src/lib/vtt';
import {readLights,type Scan,type ScanProgress} from './meeting-light-reader';
import {readBadgeNames} from './meeting-ocr';
import {splitBySource} from './source-voice-reader';
import {collective} from './src/lib/source-voices';
import './meeting-lights.css';

function detectedNames(scan:Scan|null) {
  return new Map(scan?.labels.map(label=>[label.id,label.name??'']));
}

function seconds(value:string) {
  const ms=parseTimestamp(value.trim().includes('.')?value.trim():value.trim()+'.000');
  return ms===null?NaN:ms/1000;
}
const stamp=(t:number)=>formatTime(t*1000,true);

// Keep the prior with this recognition workspace and its exact media object.
// The preview supplies actual video dimensions, including for audio-only MP4 files.
export type RecordingSettings={scan:Scan;enabled:boolean};
export function useRecordingSpeakers(file:File|null,player:RefObject<HTMLMediaElement|null>,
    active:boolean,busy:boolean,initial?:RecordingSettings) {
  const [video,setVideo]=useState<{file:File;duration:number}|null>(null);
  const [editing,setEditing]=useState<File|null>(null);
  const [selection,setSelection]=useState(()=>file&&initial?{file,...initial}:null);
  const current=selection?.file===file?selection:null;
  useEffect(()=>{
    setSelection(prev=>prev?.file===file?prev:null);
    setVideo(prev=>prev?.file===file?prev:null);
    setEditing(null);
  },[file]);
  useEffect(()=>{if(!active)setEditing(null);},[active]);
  const saved=useMemo(()=>current?{enabled:current.enabled,scan:{...current.scan,
    labels:current.scan.labels.map(label=>({...label,image:'',samples:undefined}))}}:undefined,[current]);
  function loaded() {
    const v=player.current;
    setVideo(file&&v instanceof HTMLVideoElement&&v.videoWidth>0&&Number.isFinite(v.duration)&&v.duration>0
      ?{file,duration:v.duration}:null);
  }
  const controls=file&&video?.file===file&&<section className="setup-card recording-speakers">
    <button className="button secondary" disabled={busy} aria-haspopup="dialog"
      onClick={()=>{player.current?.pause();setEditing(file);}}>
      <ScanLine size={18}/>録画の発言者を優先
    </button>
    {current&&<label><input type="checkbox" checked={current.enabled} disabled={busy}
      onChange={e=>setSelection({...current,enabled:e.target.checked})}/>
      {current.scan.result?'発言元別の話者識別 '+current.scan.result.sources.length+'件':'名札 '+current.scan.labels.filter(l=>l.name).length+'件を使用'}</label>}
    {active&&editing===file&&createPortal(<LightDialog file={file} duration={video.duration}
      position={player.current?.currentTime??0} cached={current?.scan??null}
      close={()=>setEditing(null)} apply={scan=>{setSelection({file,scan,enabled:true});setEditing(null);}}/>,document.body)}
  </section>;
  return {controls,loaded,saved,prior:current?.enabled?current.scan:null};
}

function LightDialog({file,duration,position,close,apply,cached}:{
  cached:Scan|null;file:File;duration:number;position:number;
  close:()=>void;apply:(scan:Scan)=>void;
}) {
  const [tint,setTint]=useState<Tint>(cached?.tint??'blue');
  const [from,setFrom]=useState(stamp(cached?.range.start??0)),[to,setTo]=useState(stamp(cached?.range.end??duration));
  const [progress,setProgress]=useState<ScanProgress|null>(null);
  const [error,setError]=useState('');
  const [scan,setScan]=useState<Scan|null>(cached);
  const [names,setNames]=useState(()=>detectedNames(cached));
  const abort=useRef<AbortController|null>(null);
  const invalid=[...names.values()].some(s=>/\s\/\s|[\r\n<>]/.test(s.trim()));
  const count=[...names.values()].filter(s=>s.trim()).length;
  useEffect(()=>()=>{abort.current?.abort();},[]);
  async function analyse() {
    if(abort.current)return;
    const start=seconds(from),end=seconds(to);
    if(!(start>=0&&end>start&&end<=duration+.001)) {
      setError('開始と終了を動画の範囲内で指定してください。');return;
    }
    const controller=new AbortController();
    abort.current=controller;
    setError('');setProgress({done:0,total:0,time:start});
    try {
      const result=await readLights(file,{start,end},tint,controller.signal,setProgress);
      await readBadgeNames(result,controller.signal,setProgress);
      controller.signal.throwIfAborted();
      setScan(result);setNames(detectedNames(result));
    } catch(e) {
      if(!controller.signal.aborted)setError(e instanceof Error?e.message:'録画を解析できませんでした。');
    } finally {
      abort.current=null;setProgress(null);
    }
  }
  async function separate() {
    if(!scan||abort.current||invalid||!count)return;
    const labels=scan.labels.map(label=>({...label,name:names.get(label.id)?.trim()}));
    const controller=new AbortController();
    abort.current=controller;
    setError('');
    const update=(message:string,fraction:number)=>setProgress({message,done:Math.round(fraction*100),total:100,time:0});
    update('発言元を確認中',0);
    try {
      const reuse=scan.result&&labels.every((l,i)=>l.name===(scan.labels[i].name??''));
      const result=reuse?scan.result:await splitBySource(file,{...scan,labels},controller.signal,update);
      controller.signal.throwIfAborted();
      apply({...scan,labels,result});
    } catch(e){
      if(!controller.signal.aborted)setError(e instanceof Error?e.message:'話者を識別できませんでした。');
    } finally {
      abort.current=null;setProgress(null);
    }
  }
  function cancel() {
    abort.current?.abort();
    close();
  }
  return <div className="meeting-lights" onDrop={e=>{e.preventDefault();e.stopPropagation();}}>
    <Modal wide title="録画の発言者を優先" onClose={cancel} footer={<>
      {scan&&!progress&&<button onClick={()=>{setScan(null);setNames(new Map());}}>条件に戻る</button>}
      {!scan&&!progress&&cached&&<button onClick={()=>{setScan(cached);setNames(detectedNames(cached));setError('');}}>前回の結果</button>}
      <button onClick={cancel}>{progress?'解析を中止':'キャンセル'}</button>
      {!scan&&!progress&&<button className="meeting-generate" onClick={()=>void analyse()}>録画を解析</button>}
      {scan&&!progress&&scan.labels.length>0&&<button className="meeting-generate" disabled={invalid||!count}
        onClick={()=>void separate()}>発言元ごとに話者を識別して使用</button>}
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
        <p>対象は録画内で背景が点灯する白文字の名札です。画像はこのブラウザー内で処理します。</p>
      </>}
      {progress&&<div role="status">
        <strong>{progress.message??(progress.ocr?'話者名を読み取り中':'名札を検出中　'+clock(progress.time))}</strong>
        <progress max={progress.total||1} value={progress.total?progress.done:undefined}/>
        {progress.message&&<span>{progress.done}%</span>}
        {!progress.message&&progress.total>0&&<span>{Math.floor(100*progress.done/progress.total)}%　{progress.done} / {progress.total}</span>}
      </div>}
      {error&&<p role="alert">{error}</p>}
      {scan&&!progress&&<div className="ml-summary">
        <span>解析範囲　{clock(scan.range.start)} ～ {clock(scan.range.end)}　{scan.tint==='blue'?'青・紫':'緑'}</span>
        {scan.ambiguous>0&&<span>複数点灯・判定保留　{scan.ambiguous}フレーム</span>}
      </div>}
      {scan&&!scan.labels.length&&<p role="status">単独で点灯した名札を特定できませんでした。元の話者を維持します。</p>}
      {scan&&!progress&&scan.labels.length>0&&<>
        {scan.ocrFailed&&<p role="alert">名前の読み取りを完了できませんでした。空欄は手動で設定できます。</p>}
        <div className="ml-summary"><strong>名札候補 {scan.labels.length}件</strong><span>設定済み {count}件</span></div>
        <p>端末内で発言元別に話者を識別します。初回はモデル等を約120 MB取得します。</p>
        <div className="ml-list">
          {scan.labels.map((label,i)=><div className="ml-label" key={label.id}>
            <span className="ml-image">{label.image?<img alt={'名札候補 '+(i+1)} src={label.image}/>:'名札候補 '+(i+1)}</span>
            <span>初回 {clock(label.at)}<br/>点灯 {label.seconds.toFixed(1)}秒</span>
            <div className="ml-bind">
              {collective(names.get(label.id)??'')&&<strong>グループ</strong>}
              <input aria-label={'名札'+(i+1)+'の話者名・会場名'} placeholder="要確認　話者名・会場名" maxLength={100}
                value={names.get(label.id)??''} onChange={e=>setNames(new Map(names).set(label.id,e.target.value))}/>
            </div>
          </div>)}
        </div>
        {invalid&&<p role="alert">話者名に「 / 」「&lt;」「&gt;」は使えません。</p>}
      </>}
    </Modal>
  </div>;
}
