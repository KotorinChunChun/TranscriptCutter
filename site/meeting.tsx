import {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {FolderOpen, FileText, ListChecks, MessageSquareText, Sparkles, Clock3} from 'lucide-react';
import {buildTimedItemIndex,findActiveTimedItems} from './src/lib/transcript-playback';
import {clock, readMeeting, sourceSpeakers, speakerStats, type Report, type Summary} from './src/lib/meeting';
import {restoredWorkspace, useWorkspaceSave} from './workspace-storage';
import {MeetingPicker} from './meeting-picker';
import {checkMeetingVideo, readMeetingFile} from './src/lib/meeting-files';
import {SpeakerDialog} from './meeting-speakers';
import {restoreLocal,type LocalReport} from './src/lib/meeting-speakers';
import {Pencil,Undo2,AudioLines,Headphones,VolumeX,Volume2} from 'lucide-react';
import {useSpeakingNames,useSpeakerAudio} from './meeting-playback';
import {ReportMenu} from './meeting-export';
import type {MeetingActions} from './meeting-transfer';
import {readMeetingProject} from './src/lib/meeting-project';
import {speakerTree} from './src/lib/meeting-speakers';
import {Scissors,Save,Play,Pause,ChevronRight} from 'lucide-react';
import {pendingTurns,reviewTurn} from './src/lib/meeting-review';
import {TurnSpeakerDialog} from './meeting-turn-dialog';
import './meeting.css';

export type MeetingSource = {report: Report; media: File | null; local?: boolean; originalKey?:string; linkedMedia?: string; verified?:boolean};
const tabs = ['会議のメモ','今後のタスク','カスタム要約','文字起こし'];
const icons = [FileText, ListChecks, Sparkles, MessageSquareText];
const colors = ['#137864','#4269c4','#ae5b1f','#8e54ad','#ad3b63','#397d9a','#636b33'];

export function MeetingPane({active, incoming, onBusy, getEditorFiles,actions,onSource}: {
  actions:MeetingActions;onSource:(source:MeetingSource|null)=>void;
  getEditorFiles:()=>File[];
  active: boolean; incoming: MeetingSource | null; onBusy: (value:boolean) => void;
}) {
  const [source, setSource] = useState<MeetingSource | null>(() => {
    const saved = restoredWorkspace<Report & {linkedMedia?:string}>('meeting');
    if (!saved?.data) return null;
    const {linkedMedia, ...report} = saved.data;
    return {report,media:saved.file,linkedMedia};
  });
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [choosing,setChoosing] = useState(false);
  const [revision,setRevision] = useState(0);
  useLayoutEffect(()=>onSource(source),[source,onSource]);
  const editorCaptions=useRef(new WeakSet<File>());
  const loadId = useRef(0);
  const [saved, setSaved] = useState(source);
  const [localEdits,setLocalEdits] = useState(() => restoredWorkspace<LocalReport>('meeting-local-summary')?.data ?? null);
  useWorkspaceSave('meeting-local-summary',localEdits);
  const snapshot = useMemo(()=>saved?.linkedMedia
    ? {...saved.report,linkedMedia:saved.linkedMedia} : saved?.report ?? null,[saved]);
  useWorkspaceSave('meeting', snapshot, saved?.media ?? null);

  function open(next: MeetingSource) {
    setError('');
    setChoosing(false);
    setSource(next);
    if (!next.local) setSaved(next);
    setRevision(n => n+1);
  }
  useEffect(() => {
    if (incoming) {
      loadId.current++;
      if (location.hash === '#meeting') history.replaceState(null, '', location.pathname + location.search);
      open(incoming);
    }
  }, [incoming]);
  useEffect(() => {
    const startup = location.hash === '#meeting';
    if (!startup && !source?.linkedMedia) return;
    const id = ++loadId.current;
    void fetch('/meeting/report', {headers:{'X-TC-Meeting':'1'}})
      .then(async response => {
        if (!response.ok) throw Error('起動時に指定した会議レポートを開けません。');
        const report = readMeeting(await response.text());
        if (loadId.current !== id) return;
        if (!startup) {
          if (report.title !== source?.linkedMedia) throw Error('対応する動画を選択してください。');
          setSource(old=>old ? {...old,verified:true} : null);
          return;
        }
        const cached = restoredWorkspace<LocalReport>('meeting-local-summary')?.data;
        open({...restoreLocal(report,cached), media:null, local:true});
      }).catch(e => {if (loadId.current === id) setError(String(e));});
    return () => {loadId.current++;};
  }, []);

  async function project(file:File,video:File|string|undefined,id:number) {
    if(!/\.json$/i.test(file.name))return false;
    if(file.size>256*1024*1024)throw Error('会議プロジェクトは256 MB以下で開いてください。');
    const input=JSON.parse(await file.text());
    if(input?.format!=='tc-meeting-project-1')return false;
    if(id!==loadId.current)return true;
    const restored=await actions.restore(readMeetingProject(input),video);
    if(restored&&id===loadId.current) {
      if(location.hash==='#meeting')history.replaceState(null,'',location.pathname+location.search);
      open(restored);
    } else setChoosing(false);
    return true;
  }

  async function choose(caption:File|Report, video?:File|string) {
    const id = ++loadId.current;
    if(caption instanceof File&&await project(caption,video,id))return;
    const report = caption instanceof File ? await readMeetingFile(caption) : caption;
    if (id !== loadId.current) return;
    if(!video)throw Error('対応する動画を選択してください。');
    if (video instanceof File) await checkMeetingVideo(video);
    if (id !== loadId.current) return;
    if (caption === source?.report && (video === source.media || typeof video === 'string')) {
      setChoosing(false);
      return;
    }
    if (location.hash === '#meeting') history.replaceState(null, '', location.pathname + location.search);
    if(caption instanceof File&&editorCaptions.current.has(caption))actions.bind(report);
    open(typeof video === 'string' ? {report, media:null, linkedMedia:video, verified:true} : {report,media:video});
  }

  async function drop(files: File[]) {
    if (busy || choosing) return;
    const id = ++loadId.current;
    const input = files.find(f => /\.(json|vtt)$/i.test(f.name));
    const media = files.find(f => /^(audio|video)\//.test(f.type) || /\.(mp4|m4a|webm|wav|mp3)$/i.test(f.name));
    try {
      if(input&&await project(input,media,id))return;
      const report = input ? await readMeetingFile(input) : source?.report;
      if (!report || (!input && !media)) throw Error('会議JSONまたはVTTと、再生する動画・音声をドロップしてください。');
      if (id === loadId.current) {
        if (location.hash === '#meeting') history.replaceState(null, '', location.pathname + location.search);
        open({report,media:media ?? null});
      }
    } catch(e) {if (id === loadId.current) setError(String(e));}
  }

  const openButton = <button className="meeting-open" aria-label="VTT・MP4・JSONを開く" title="VTT・MP4・JSONを開く" disabled={busy} aria-haspopup="dialog"
    onClick={()=>setChoosing(true)}><FolderOpen size={18}/><span><span className="meeting-formats">VTT・MP4・JSONを</span>開く</span></button>;
  const currentVideo = source?.local ? source.report.title : source?.verified ? source.linkedMedia : source?.media;
  const previous = saved?.media;
  return <section className="meeting" onDragOver={e => e.preventDefault()} onDrop={e => {
    e.preventDefault(); e.stopPropagation(); void drop(Array.from(e.dataTransfer.files));
  }}>
    {error && <p role="alert">{error}</p>}
    {choosing && active && <MeetingPicker getEditorFiles={()=>{
      const files=getEditorFiles();
      for(const file of files)if(/\.vtt$/i.test(file.name))editorCaptions.current.add(file);
      return files;
    }} report={source?.report}
      video={currentVideo && /\.mp4$/i.test(typeof currentVideo==='string'?currentVideo:currentVideo.name) ? currentVideo : undefined}
      previous={previous && /\.mp4$/i.test(previous.name) ? previous : undefined}
      onClose={()=>{loadId.current++;setChoosing(false);}} onOpen={choose}/>}
    {source ? <Meeting actions={actions} key={revision} source={source} active={active && !choosing} openButton={openButton}
      onReport={report => {
        const updated = {...source,report};
        setSource(updated);
        if (updated.local) setLocalEdits({...report,originalKey:source.originalKey});
        else setSaved(updated);
      }}
      onBusy={v => {setBusy(v); onBusy(v);}}/> :
      <div className="meeting-empty"><MessageSquareText size={40}/><h2>会議レポート</h2>
        {openButton}
        <p>VTT・会議JSON・動画・音声のドロップにも対応</p>
      </div>}
  </section>;
}

function Meeting({source, active, onReport, onBusy, openButton,actions}: {
  actions:MeetingActions;
  openButton: React.ReactNode;
  source: MeetingSource; active:boolean; onReport:(report:Report)=>void; onBusy:(value:boolean)=>void;
}) {
  const {report,media} = source;
  const local = source.local || source.verified;
  const {rows,summary} = report;
  const player = useRef<HTMLVideoElement>(null);
  const [url,setUrl] = useState('');
  const [duration,setDuration] = useState(report.duration);
  const [time,setTime] = useState(0);
  const [tab,setReportTab] = useState(0);
  const [pane,setPane]=useState<'video'|'timeline'|'report'>('video');
  const [playing,setPlaying]=useState(false);
  function setTab(index:number) {
    setPane('report');
    setReportTab(index);
  }
  const [editing,setEditing]=useState<string|null>(null);
  const [rate,setRate]=useState(1);
  const [undo,setUndo]=useState<Report|null>(null);
  const [query,setQuery] = useState('');
  const [instruction,setInstruction] = useState(report.instruction);
  const [progress,setProgress] = useState('');
  const [error,setError] = useState('');
  const [narrow,setNarrow]=useState(false);
  const [cursor,setCursor]=useState(-1);
  const highlight=useRef<number[]>([]);
  const [session] = useState(() => crypto.randomUUID());
  const controller = useRef<AbortController|null>(null);
  const list = useRef<HTMLDivElement>(null);
  const stats = useMemo(() => speakerStats(rows),[rows]);
  const tree=useMemo(()=>speakerTree(stats.speakers,report.speakerParents),[stats,report.speakerParents]);
  const [folded,setFolded]=useState<Set<string>>(()=>new Set());
  function toggleGroup(name:string){
    setFolded(previous=>{
      const next=new Set(previous);
      if(!next.delete(name))next.add(name);
      return next;
    });
  }
  const speaking=useSpeakingNames(player,url,active,stats.speakers);
  const audio=useSpeakerAudio(player,stats.speakers);
  const [onlyReview,setOnlyReview]=useState(false);
  const [turn,setTurn]=useState<number|null>(null);
  const pending=useMemo(()=>pendingTurns(rows),[rows]);
  const [focusRow,setFocusRow]=useState<number|null>(null);
  const clip=useRef<()=>void>(()=>{});
  useEffect(()=>()=>clip.current(),[url,active]);
  function listen(index:number){
    const video=player.current;
    if(!video)return;
    clip.current();
    video.pause();
    if(audio.selection.solo||audio.selection.muted.size)audio.reset();
    const {start,end}=rows[index];
    let frame=0;
    function stop(){
      cancelAnimationFrame(frame);
      video!.removeEventListener('pause',stop);
      video!.removeEventListener('timeupdate',check);
      clip.current=()=>{};
    }
    function check(){
      if(video!.seeking)return;
      if(video!.currentTime>=end||video!.currentTime<start-.05){
        stop();video!.pause();
        if(video!.currentTime>=end&&video!.currentTime<end+.3)video!.currentTime=end;
      }
    }
    function tick(){
      frame=requestAnimationFrame(tick);
      check();
    }
    clip.current=stop;
    video.currentTime=start;
    setTime(start);setCursor(index);
    void video.play().then(()=>{
      if(clip.current!==stop||video.paused)return;
      video.addEventListener('pause',stop);
      video.addEventListener('timeupdate',check);
      tick();
    }).catch(()=>{if(clip.current===stop){stop();setError('区間を再生できませんでした。');}});
  }
  function goReview(index:number) {
    clip.current();
    player.current?.pause();
    if(player.current)player.current.currentTime=rows[index].start;
    setTime(rows[index].start);setCursor(index);setFocusRow(index);
    setTab(3);
  }
  useLayoutEffect(()=>{
    if(focusRow===null)return;
    reveal(focusRow);
    setFocusRow(null);
  },[focusRow]);
  function accept(next:Report){
    setUndo(report);onReport(next);setTurn(null);
  }
  function editSpeaker(name:string) {
    player.current?.pause();
    setEditing(name);
  }
  function changeRate(speed:number) {
    const video=player.current;
    if(!video)return;
    try {
      video.playbackRate=speed;
      setRate(video.playbackRate);
    } catch {
      setError('この環境では指定した再生速度を使用できません。');
    }
  }
  const title = report.title.replace(/\.(mp4|m4a|wav|webm|mp3|vtt|mov|mkv|ogg)$/i,'');
  useEffect(() => {
    const href = media ? URL.createObjectURL(media) : local ? '/meeting/media' : '';
    setUrl(href);
    return () => {if (media) URL.revokeObjectURL(href);};
  }, [media,local]);
  useEffect(() => {if (!active) player.current?.pause();},[active]);
  useEffect(() => () => controller.current?.abort(),[]);
  function reveal(index:number) {
    const pane=list.current,el=pane?.querySelector<HTMLElement>('[data-row="'+index+'"]');
    if(!pane||!el)return;
    const rect=el.getBoundingClientRect(),box=pane.getBoundingClientRect();
    if(rect.top<box.top||rect.bottom>box.bottom)
      pane.scrollTop+=rect.top-box.top-Math.max(0,(box.height-rect.height)*.35);
  }
  useLayoutEffect(()=>{
    highlight.current=[];
    list.current?.scrollTo(0,0);
  },[tab,narrow,onlyReview]);

  function seek(at: number) {
    clip.current();
    setTime(at);
    if (player.current) {
      player.current.currentTime = at;
      void player.current.play().catch(() => setError('再生ボタンから再生してください。'));
    }
  }
  function jump(index:number) {
    seek(rows[index].start);
    setQuery('');setCursor(-1);setNarrow(false);setOnlyReview(false);
    setTab(3);
  }
  async function generate() {
    if (controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    setProgress('Codexに接続中');
    setError('');
    onBusy(true);
    const headers = {'X-TC-Client':session,'Content-Type':'application/json'};
    let id = '';
    try {
      const response = await fetch('/ai/jobs',{method:'POST',headers,body:JSON.stringify({
        kind:'meeting', instruction, rows: rows.map(({speaker,text}) => ({speaker,text}))
      })});
      let job = await response.json();
      if (!response.ok) throw Error(job.error || '要約を開始できませんでした。');
      id = job.id;
      while (job.status === 'running') {
        abort.signal.throwIfAborted();
        setProgress(job.message);
        await new Promise(resolve => setTimeout(resolve,1500));
        const update = await fetch('/ai/jobs/'+id,{headers,signal:abort.signal});
        job = await update.json();
        if (!update.ok) throw Error(job.error || '進捗を取得できませんでした。');
      }
      abort.signal.throwIfAborted();
      if (job.status !== 'complete') throw Error(job.error || job.message);
      const updated = {...report, instruction:instruction.trim(), summary:job.result as Summary};

      setUndo(null);
      onReport(updated);
      setTab(instruction.trim() ? 2 : 0);
    } catch(e) {
      if (!abort.signal.aborted) setError(String(e));
      if (id) void fetch('/ai/jobs/'+id+'/cancel',{method:'POST',headers}).catch(()=>{});
    } finally {
      controller.current = null;
      setProgress('');
      onBusy(false);
    }
  }

  const names=useMemo(()=>sourceSpeakers(rows),[rows]);
  const stamp = (i:number) => <div className="meeting-source"><button className="meeting-stamp" onClick={() => jump(i)}>
    <Clock3 size={16}/>{clock(rows[i].start)}</button><span>{names(i)}</span></div>;
  const mapped=useMemo(()=>rows.map((row,index)=>({row,index,start:row.start,end:row.end})),[rows]);
  const scope=useMemo(()=>onlyReview?mapped.filter(item=>item.row.speakerNeedsReview):mapped,[mapped,onlyReview]);
  const term=query.trim().toLowerCase();
  const matches=useMemo(()=>term?scope.filter(({row})=>(row.speaker+' '+row.text).toLowerCase().includes(term)):[],[scope,term]);
  const filtered=narrow&&term?matches:scope;
  const queue=useMemo(()=>filtered.filter(item=>item.row.speakerNeedsReview),[filtered]);
  function nextReview(){
    const item=queue.find(item=>cursor<0?item.end>time:item.index>cursor)??queue[0];
    if(item)goReview(item.index);
  }
  const timed=useMemo(()=>buildTimedItemIndex(filtered),[filtered]);
  function nextResult() {
    if(!matches.length)return;
    const next=matches.find(item=>item.index>cursor)??matches[0];
    clip.current();setCursor(next.index);
    setTime(next.start);
    if(player.current)player.current.currentTime=next.start;
    reveal(next.index);
  }
  const notes = tab === 0 ? summary?.notes : summary?.custom;
  const transcript=useMemo(()=>tab!==3?null:filtered.map(({row,index},i)=>{
    const prev=filtered[i-1];
    const repeat=!row.speakerNeedsReview&&prev&&prev.index===index-1&&prev.row.speaker===row.speaker;
    return <article key={index} data-row={index} className="meeting-turn">
      {!repeat&&<strong>{row.speaker}</strong>}
      <button className="meeting-stamp" aria-label={clock(row.start)+' '+row.speaker} onClick={()=>seek(row.start)}>{clock(row.start)}</button>
      {row.speakerNeedsReview?<span className="turn-flag">要確認 · {row.speakerReviewReason}</span>:
        row.speakerReviewed&&<span className="turn-done">確認済み</span>}
      <p>{row.text}</p>
      <div className="turn-actions">
        {url&&<button onClick={()=>listen(index)}>区間再生</button>}
        <button disabled={!!progress} onClick={()=>{player.current?.pause();setTurn(index);}}>話者を訂正</button>
        {row.speakerNeedsReview&&<button disabled={!!progress} onClick={()=>accept(reviewTurn(report,index))}>確認済みにする</button>}
      </div>
    </article>;
  }),[filtered,tab,url,report,progress,audio.selection]);
  useLayoutEffect(()=>{
    const pane=list.current;
    if(tab!==3||!active||!pane)return;
    const current=findActiveTimedItems(timed,time);
    const last=current.at(-1)?.index;
    if(highlight.current.at(-1)!==last&&last!==undefined)reveal(last);
    for(const i of highlight.current)if(!current.some(c=>c.index===i))pane.querySelector('[data-row="'+i+'"]')?.classList.remove('playing');
    for(const item of current)pane.querySelector('[data-row="'+item.index+'"]')?.classList.add('playing');
    highlight.current=current.map(item=>item.index);
  },[active,tab,time,timed,pane]);

  return <>
    {turn!==null&&active&&<TurnSpeakerDialog report={report} index={turn} close={()=>setTurn(null)} save={accept}/>}
    {editing!==null&&active&&<SpeakerDialog report={report} initialName={editing} close={()=>setEditing(null)} save={next=>{
      setUndo(report);onReport(next);setEditing(null);
    }}/>}
    <header className="meeting-head">
      <h2 title={report.title}>{title}</h2>
      <span>{clock(duration)} · 話者別 {stats.speakers.length}行 · 字幕 {rows.length}件</span>
      {openButton}
      <button disabled={!!progress} onClick={()=>{player.current?.pause();actions.edit();}}><Scissors size={17}/>カット編集へ</button>
      <ReportMenu active={active} report={duration===report.duration?report:{...report,duration}} onError={setError}/>
      <button disabled={!!progress} aria-label="プロジェクトを保存" title="会議プロジェクトを保存（JSON）" onClick={()=>actions.save({...report,instruction})}><Save size={17}/><span><span className="meeting-project-label">プロジェクトを</span>保存</span></button>
    </header>
    <nav className="meeting-mobile-tabs" aria-label="会議の表示">
      {['動画','タイムライン',...tabs].map((name,i)=><button key={name}
        aria-pressed={i===0?pane==='video':i===1?pane==='timeline':pane==='report'&&tab===i-2}
        onClick={()=>i===0?setPane('video'):i===1?setPane('timeline'):setTab(i-2)}>{name}</button>)}
    </nav>
    <div className="meeting-layout" data-pane={pane}>
      {url&&pane!=='video'&&<div className="meeting-mobile-player">
        <button aria-label={playing?'一時停止':'再生'} onClick={()=>{
          const video=player.current;
          if(!video)return;
          if(video.paused)void video.play().catch(()=>setError('動画タブから再生してください。'));
          else video.pause();
        }}>{playing?<Pause size={18}/>:<Play size={18}/>}</button>
        <span>{clock(time)}</span>
        {audio.selection.solo!==null&&<button className="meeting-solo-reset" onClick={audio.reset}
          title="全員に戻す"><Volume2 size={16}/>{audio.selection.solo}のみ・解除</button>}
      </div>}
      <div className="meeting-left">
        {url ? <video ref={player} src={url} controls playsInline preload="metadata"
          onPlay={()=>setPlaying(true)} onPause={()=>setPlaying(false)} onEnded={()=>setPlaying(false)}
          onError={()=>setError('このメディアを再生できません。動画または音声をドロップしてください。')}
          onLoadedMetadata={e => {
            const v=e.currentTarget;
            if (Number.isFinite(v.duration))setDuration(Math.max(report.duration,v.duration));
          }}
          onRateChange={e=>setRate(e.currentTarget.playbackRate)}
          onTimeUpdate={e=>setTime(e.currentTarget.currentTime)}/> :
          <div className="meeting-media">動画または音声をドロップして再生</div>}
        {audio.error&&<span role="alert">{audio.error}</span>}
        <div className="meeting-caption"><strong>話者別タイムライン</strong>
            {url&&<select className="meeting-rate" aria-label="再生速度" value={rate} onChange={e=>changeRate(Number(e.target.value))}>
              {[1,2,3,4].map(speed=><option key={speed} value={speed}>{speed===1?'等倍速':speed+'倍速'}</option>)}
              {![1,2,3,4].includes(rate)&&<option value={rate}>{rate}倍速</option>}
            </select>}
            {url&&(audio.selection.solo!==null||audio.selection.muted.size>0)&&
              <button onClick={audio.reset} title="全員に戻す" aria-label="全員に戻す"><Volume2 size={18}/></button>}
            <button disabled={!!progress} aria-haspopup="dialog" onClick={()=>editSpeaker('')}><Pencil size={16}/>話者名の変更・統合</button>
            {undo&&<button disabled={!!progress} onClick={()=>{onReport(undo);setUndo(null);}}><Undo2 size={16}/>変更を戻す</button>}
            {!url&&<span>{clock(time)} / {clock(duration)}</span>}</div>
        {pending.length>0&&<div className="review-track">
          <button onClick={()=>{
            setQuery('');setNarrow(false);setOnlyReview(true);
            goReview((pending.find(item=>item.row.end>time)??pending[0]).index);
          }}>要確認 {pending.length}件</button>
          <button className="meeting-lane" aria-label="要確認の発言位置" onClick={e=>{
            const rect=e.currentTarget.getBoundingClientRect();
            const at=e.detail?(e.clientX-rect.left)/rect.width*duration:time;
            const hit=pending.find(({row})=>row.end>at-duration/rect.width*2)??pending[0];
            setOnlyReview(true);setNarrow(false);setQuery('');goReview(hit.index);
          }}>
            {pending.map(({row,index})=><span key={index} style={{left:row.start/duration*100+'%',width:(row.end-row.start)/duration*100+'%'}}/>)}
            <i aria-hidden="true" style={{left:'clamp(3px, '+(time/duration*100)+'%, 100% - 3px)'}}/>
          </button>
        </div>}
        <div className="meeting-tracks">
          {tree.map(({parent,members,seconds,percent})=><div
            key={parent?'source:'+parent:'voice:'+members[0].speaker.name}
            className={parent?'meeting-branch':undefined}>
            {parent&&<button className="meeting-branch-head" aria-expanded={!folded.has(parent)}
              aria-label={parent+'の話者一覧'} onClick={()=>toggleGroup(parent)}>
              <ChevronRight size={18}/><strong>{parent}</strong>
              <span>{members.length}行</span><span>{clock(seconds)}</span><b>{percent.toFixed(1)}%</b>
            </button>}
            {(!parent||!folded.has(parent))&&members.map(({speaker:s,index:i,label})=><div key={s.name} className="meeting-speaker">
            <div><i style={{background:colors[i%colors.length]}}/>
              <button className="meeting-speaker-name" disabled={!!progress} aria-haspopup="dialog"
                aria-label={s.name+'の話者名を変更'} aria-current={speaking.has(s.name)?'true':undefined}
                onClick={()=>editSpeaker(s.name)}>
                <strong title={s.name}>{label}</strong>
                {speaking.has(s.name)?<AudioLines size={18} aria-hidden="true"/>:<Pencil size={15} aria-hidden="true"/>}
              </button>
              {url&&<div className="meeting-listen">
                <button aria-label={s.name+'だけ聞く'} title="この話者だけ聞く"
                  aria-pressed={audio.selection.solo===s.name} onClick={()=>audio.toggle(s.name,'solo')}>
                  <Headphones size={18} aria-hidden="true"/></button>
                <button aria-label={s.name+'をミュート'} title="この話者をミュート"
                  aria-pressed={audio.selection.muted.has(s.name)} onClick={()=>audio.toggle(s.name,'mute')}>
                  <VolumeX size={18} aria-hidden="true"/></button>
              </div>}
              <span>{clock(s.seconds)}</span><b>{s.percent.toFixed(1)}%</b></div>
            <button className="meeting-lane" aria-label={s.name+'の発言位置'} onClick={e=>{
              const box=e.currentTarget.getBoundingClientRect();
              const at=e.detail ? (e.clientX-box.left)/box.width*duration : time;
              const next=s.ranges.find(r=>r.end>at) ?? s.ranges[0];
              seek(next.start);
            }}>
              {s.ranges.map(r=><span key={r.start} style={{background:colors[i%colors.length],left:r.start/duration*100+'%',width:(r.end-r.start)/duration*100+'%'}}/>)}
              <i aria-hidden="true" style={{left:'clamp(3px, '+(duration?time/duration*100:0)+'%, 100% - 3px)'}}/>
            </button>
            </div>)}
          </div>)}
        </div>
      </div>
      <div className="meeting-right">
        <div className="meeting-tabs">{tabs.map((name,i)=>{
          const Icon=icons[i];
          return <button key={name} aria-pressed={tab===i} onClick={()=>setTab(i)}><Icon size={17}/>{name}</button>;
        })}</div>
        {tab===3&&<div className="meeting-search">
          <input type="search" placeholder="発言・話者を検索" aria-label="発言・話者を検索" value={query}
            onChange={e=>{setQuery(e.target.value);setNarrow(false);setCursor(-1);}}
            onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing)nextResult();}}/>
          {term&&<span role="status">{matches.length}件</span>}
          <button disabled={!matches.length} onClick={nextResult}>次へジャンプ</button>
          <button aria-pressed={narrow} disabled={!term} onClick={()=>setNarrow(!narrow)}>{narrow?'絞り込み解除':'絞り込み'}</button>
        </div>}
        {tab===3&&(pending.length>0||onlyReview||undo)&&<div className="meeting-search turn-filter">
          {(pending.length>0||onlyReview)&&<>
            <button aria-pressed={onlyReview} onClick={()=>{setOnlyReview(!onlyReview);setCursor(-1);}}>要確認のみ（{pending.length}）</button>
            <button disabled={!queue.length} onClick={nextReview}>次の要確認へ</button>
          </>}
          {undo&&<button disabled={!!progress} onClick={()=>{onReport(undo);setUndo(null);}}>元に戻す</button>}
        </div>}
        <div className="meeting-list" ref={list}>
          {tab!==3 && !summary && <p>「要約を作成」で会議のメモと今後のタスクをまとめます。</p>}
          {tab===2 && summary && <p>{report.instruction || '下の欄に要約の指示を入力してください。'}</p>}
          {(tab===0 || tab===2) && notes?.map((note,i)=><article key={i}>
            <h3>{note.title}</h3><p>{note.detail}</p>{stamp(note.source)}
          </article>)}
          {tab===2 && report.instruction && !notes?.length && <p>指示に該当する発言は見つかりませんでした。</p>}
          {tab===1 && summary && !summary.tasks.length && <p>明示されたタスクはありません。</p>}
          {tab===1 && summary?.tasks.map((task,i)=><article key={i}>
            <h3>{task.title}</h3><p>担当　{task.owner || '未定'}　期限　{task.due || '未定'}</p>{stamp(task.source)}
          </article>)}
          {tab===3 && !filtered.length && <p>該当する発言はありません。</p>}
          {tab===3 && transcript}
        </div>
        {error && <p role="alert">{error}</p>}
        {tab!==3 && <div className="meeting-compose">
          <textarea rows={2} maxLength={2000} value={instruction} disabled={!!progress}
            aria-label="追加の要約指示" placeholder="追加の要約指示（任意）　例：決定事項と保留事項に分けて" onChange={e=>setInstruction(e.target.value)}/>
          <div><span role="status">{progress || '文字起こし本文と指示をCodexに送信します。'}</span>
            {progress ? <button onClick={()=>controller.current?.abort()}>中止</button> :
              <button className="meeting-generate" onClick={generate}><Sparkles size={18}/>{summary?'要約を更新':'要約を作成'}</button>}
          </div>
        </div>}
      </div>
    </div>
  </>;
}
