import {useRef,useState,type RefObject} from 'react';
import {isRecognitionMediaName} from './src/lib/media-file';
import type {MeetingSource} from './meeting';
import {readMediaBlob,progressLabel,type TransferProgress} from './src/lib/meeting-progress';
import {confirmAction} from './browser';
import {sameMedia} from './media-identity';
import {meetingFromVtt,meetingVtt,type Report} from './src/lib/meeting';
import {download} from './meeting-export';
import {linkMeeting,matchesMovie,newEditing,syncVoices,type EditorBridge,type Movie,type MeetingProject} from './src/lib/meeting-project';
import {restoredWorkspace,saveWorkspace} from './workspace-storage';

export type MeetingActions={
  edit:()=>void;
  save:(report:Report)=>void;
  restore:(project:MeetingProject,media?:File|string)=>Promise<MeetingSource|null>;
  bind:(report:Report)=>void;
};
function movie(source:MeetingSource):Movie|null {
  if(source.media)return {name:source.media.name,size:source.media.size};
  if(source.local||source.verified)return {name:source.linkedMedia??source.report.title,size:null};
  return null;
}
async function connected(source:MeetingSource,editor:EditorBridge,signal:AbortSignal) {
  if(editor.link?.key!==linkMeeting(source.report).key)return false;
  return source.media?sameMedia(source.media,editor.file,signal):matchesMovie(movie(source),editor.file);
}

export function useMeetingTransfer(editorRef:RefObject<EditorBridge|null>,files:RefObject<(()=>File[])|null>,
    show:(stage:number)=>void,open:(source:MeetingSource)=>void,recognize:(file:File)=>void,
    recognitionBusy:boolean,meetingBusy:boolean) {
  const [source,setSource]=useState<MeetingSource|null>(null);
  const [problem,setProblem]=useState('');
  const [loading,setLoading]=useState(false);
  const [progress,setProgress]=useState<TransferProgress>({stage:'会議データを確認中'});
  const reportStage=(text:string)=>setProgress({stage:text});
  async function checkpoint(ed:EditorBridge) {
    reportStage('現在の編集を保存ポイントに記録中');
    await ed.checkpoint();
  }
  const [shared,setShared]=useState<{source:MeetingSource;media:File|null}|null>(null);
  const controller=useRef<AbortController|null>(null);
  const cache=useRef<{key:string;file:File}|null>(null);
  function editor() {
    const ed=editorRef.current;
    if(!ed||ed.busy)throw Error('編集処理が終わってからもう一度お試しください。');
    return ed;
  }
  async function mediaFor(input:MeetingSource,signal:AbortSignal) {
    if(input.media)return input.media;
    const info=movie(input);
    if(!info)return null;
    const key=JSON.stringify([info.name,input.originalKey??linkMeeting(input.report).key]);
    if(cache.current?.key===key)return cache.current.file;
    // Large startup recordings are fetched as blobs only on handoff, never on page load.
    reportStage('元動画に接続中');
    const response=await fetch('/meeting/media',{signal});
    const blob=await readMediaBlob(response,signal,setProgress);
    reportStage('動画を編集用に準備中');
    // A startup report may use a human title without the linked MP4 extension.
    const name=!isRecognitionMediaName(info.name)&&response.headers.get('Content-Type')?.startsWith('video/mp4')
      ?info.name+'.mp4':info.name;
    const file=new File([blob],name,{type:blob.type,lastModified:0});
    cache.current={key,file};
    return file;
  }
  async function run(action:(signal:AbortSignal)=>Promise<void>) {
    if(controller.current)return;
    const c=new AbortController();
    controller.current=c;
    try {
      setProblem('');
      if(meetingBusy)throw Error('会議の処理が完了してから引き継いでください。');
      reportStage('会議データを確認中');
      setLoading(true);
      await action(c.signal);
    } catch(e) {
      if(!c.signal.aborted)setProblem(e instanceof Error?e.message:String(e));
    } finally {controller.current=null;setLoading(false);}
  }
  function toEditor(stage:number,explicit=false) {
    if(!source){show(stage);return;}
    void run(async signal=>{
      const ed=editor();
      const linked=await connected(source,ed,signal);
      if(ed.occupied&&!linked) {
        if(!explicit){show(stage);return;}
        if(!await confirmAction('現在の編集を保存ポイントに残し、この会議の字幕と動画に切り替えますか？'))return;
      }
      reportStage('字幕と話者を整理中　'+source.report.rows.length+'件');
      const link=linkMeeting(source.report);
      const editing=linked?syncVoices(ed.editing,ed.link!,source.report):newEditing(source.report);
      if(!linked||editing!==ed.editing) {
        const file=linked?ed.file:await mediaFor(source,signal);
        signal.throwIfAborted();
        if(ed.occupied)await checkpoint(ed);
        signal.throwIfAborted();
        reportStage('字幕と動画を編集画面へ反映中');
        ed.install(editing,file,link);
      }
      show(stage);
    });
  }
  const actions:MeetingActions={
    edit:()=>toEditor(3,true),
    bind:report=>editor().bind(linkMeeting(report)),
    save:report=>{void run(async signal=>{
      if(!source)return;
      const ed=editor(),linked=await connected(source,ed,signal);
      if(!linked&&ed.occupied&&!await confirmAction('別の編集作業が開かれています。この会議のデータだけでプロジェクトを保存しますか？'))return;
      signal.throwIfAborted();
      const editing=linked?syncVoices(ed.editing,ed.link!,report):newEditing(report);
      const media=movie(source);
      reportStage('会議と編集内容を書き出し中');
      const project:MeetingProject={format:'tc-meeting-project-1',report,editing,
        media:linked&&ed.file?{name:ed.file.name,size:ed.file.size}:media};
      const name=report.title.replace(/\.[^.]+$/,'')+'.meeting-project.json';
      const raw=JSON.stringify(project);
      if(new Blob([raw]).size>256*1024*1024)throw Error('会議プロジェクトが256 MBを超えています。');
      download(name,raw,'application/json');
      saveWorkspace('last-meeting-project',{name,raw},linked?ed.file:source.media);
    });},
    restore:async(project,selected)=>{
      let restored:MeetingSource|null=null;
      await run(async signal=>{
        const ed=editor();
        const expected=project.media;
        let file=selected instanceof File?selected:null;
        if(!file&&expected) {
          if(typeof selected!=='string'&&matchesMovie(expected,ed.file))file=ed.file;
          else if(source&&matchesMovie(expected,movie(source)))file=await mediaFor(source,signal);
        }
        if(expected&&!matchesMovie(expected,file))throw Error('プロジェクトに対応する元動画・音声「'+expected.name+'」を一緒に指定してください。');
        if(!await confirmAction('会議と編集を復元しますか？ 現在の会議を残す場合は先にプロジェクトを保存してください。'+(ed.occupied?'現在の編集は保存ポイントに残します。':'')))return;
        signal.throwIfAborted();
        if(ed.occupied)await checkpoint(ed);
        signal.throwIfAborted();
        reportStage('会議と編集を復元中');
        ed.install(project.editing,file,linkMeeting(project.report));
        restored={report:project.report,media:file};
      });
      return restored;
    }
  };
  function fromEditor() {
    const ed=editorRef.current;
    if(!ed||ed.busy)return null;
    const caption=files.current?.().find(f=>/\.vtt$/i.test(f.name));
    return {caption,media:ed.file};
  }
  function toMeeting() {
    if(source||!editorRef.current?.occupied){show(4);return;}
    void run(async signal=>{
      const data=fromEditor();
      if(data?.caption) {
        const report=meetingFromVtt(data.media?.name??data.caption.name,await data.caption.text());
        signal.throwIfAborted();
        actions.bind(report);
        open({report,media:data.media});
      }
      show(4);
    });
  }
  function toRecognition(fromEdit:boolean,requested?:MeetingSource) {
    if(recognitionBusy){show(1);return;}
    void run(async signal=>{
      const slots=['server-recognition','browser-recognition'].map(k=>restoredWorkspace<{job?:unknown}>(k));
      async function alreadyLoaded(file:File) {
        if(slots.some(s=>!s?.file||s.file.size!==file.size))return false;
        reportStage('動画の内容を照合中');
        for(const slot of slots)if(!await sameMedia(slot?.file,file,signal))return false;
        signal.throwIfAborted();
        return true;
      }
      const occupied=slots.some(s=>s?.file||s?.data.job);
      let input=requested??source;
      if(!requested&&fromEdit) {
        const data=fromEditor();
        if(data?.caption)input={report:meetingFromVtt(data.media?.name??data.caption.name,await data.caption.text()),media:data.media};
        else if(data?.media) {
          const movie=data.media;
          const present=await alreadyLoaded(movie);
          if(!present&&(!occupied||await confirmAction('文字起こし画面の動画と認識結果を切り替えますか？')))recognize(movie);
          setShared(null);show(1);return;
        }
      }
      if(!input){setShared(null);show(1);return;}
      const current=input;
      const file=current.media??(editorRef.current&&await connected(current,editorRef.current,signal)?editorRef.current?.file:null);
      const present=!!file&&await alreadyLoaded(file);
      let loaded=present?file:null;
      if(movie(current)&&!present&&(requested||!occupied)) {
        if(occupied&&!await confirmAction('文字起こし画面の動画と認識結果を切り替えますか？'))return;
        const media=file??await mediaFor(current,signal);
        signal.throwIfAborted();
        if(media){recognize(media);loaded=media;}
      }
      setShared({source:current,media:loaded});
      show(1);
    });
  }
  function transferCaptions(media:File,route:File|null,ready:(file:File,routed:boolean)=>void) {
    void run(async signal=>{
      reportStage('字幕と動画を照合中');
      const routed=!!route&&await sameMedia(route,media,signal);
      const target=routed?route:editor().file;
      if(target&&!await sameMedia(target,media,signal))throw Error('別の元動画が選択されています。元動画を合わせてから追加してください。');
      signal.throwIfAborted();
      ready(target??media,routed);
    });
  }
  return {transferCaptions,actions,setSource,toEditor,toMeeting,toRecognition,loading,progress,label:progressLabel(progress),problem,clear:()=>setProblem(''),
    cancel:()=>controller.current?.abort(),
    shared:shared&&{report:shared.source.report,media:shared.media,load:!shared.media&&movie(shared.source)?()=>toRecognition(false,shared.source):undefined,
      download:(report:Report)=>download('共有字幕.vtt',meetingVtt(report),'text/vtt;charset=utf-8')}};
}
