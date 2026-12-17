import './app/globals.css';
import {createRoot} from 'react-dom/client';
import {memo,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import Home,{type WorkspaceView} from './app/page';
import {Recognition,type RecognitionProps} from './recognition';
import type {Bookmark} from './src/lib/review-marks';
import './browser.css';
import './ui-consistency.css';
import './app/editor-table.css';
import {LauncherSettingsLink} from './launcher-settings';
import {TerminologyDialog} from './components/terminology-dialog';
import {Modal} from './components/editor-ui';
import {initializeWorkspaceStorage,restoreNavigation,saveNavigation,useWorkspaceStorageStatus,installWorkspaceReloadGuard,resetWorkspaceStorage,restoredWorkspace,useWorkspaceSave} from './workspace-storage';
import {MeetingPane, type MeetingSource} from './meeting';
import {meetingFromSegments} from './src/lib/meeting';
import type {EditorBridge} from './src/lib/meeting-project';
import {useMeetingTransfer} from './meeting-transfer';
const Editor=memo(Home);
function Workbench({onReset}:{onReset:()=>void}){
 const [stage,setStage]=useState<number>(()=>location.hash==='#meeting'?4:restoreNavigation().stage),[message,setMessage]=useState(''),[activity,setActivity]=useState({busy:false,label:''});
 const [workspaceView,setWorkspaceView]=useState<WorkspaceView>(()=>restoreNavigation().view),[workspaceBusy,setWorkspaceBusy]=useState(false);
 const storage=useWorkspaceStorageStatus();
 const [resetOpen,setResetOpen]=useState(false),[resetting,setResetting]=useState(false),[resetError,setResetError]=useState('');
 const [termsOpen,setTermsOpen]=useState(false);
 const [route,setRoute]=useState(()=>restoredWorkspace<{key:string;activeKey?:string;vtt:string;bookmarks?:Bookmark[]}>('editing-route'));
 const [editingKey,setEditingKey]=useState(()=>route?.data.activeKey??route?.data.key??'editor');
 const [incomingMedia,setIncomingMedia]=useState<File|null>(null);
 const routeSnapshot=useMemo(()=>({key:route?.data.key??'editor',activeKey:editingKey,vtt:route?.data.vtt??'',bookmarks:route?.data.bookmarks}),[route,editingKey]);
 useWorkspaceSave('editing-route',routeSnapshot,route?.file??null);
 const [pendingTransfer,setPendingTransfer]=useState<Parameters<RecognitionProps['onTransfer']>[0]|null>(null);
 useEffect(()=>{if(!pendingTransfer)return;window.dispatchEvent(new CustomEvent('tc-transfer',{detail:{...pendingTransfer,workspaceKey:editingKey}}));setPendingTransfer(null);},[pendingTransfer,editingKey]);
 const retranscribe=(file:File,vtt:string,bookmarks:Bookmark[])=>{
  if(activity.busy)throw Error('文字起こしが完了してから引き継いでください。');
  const key='editor-retranscription-'+crypto.randomUUID();
  setRoute({data:{key,vtt,bookmarks},file});setEditingKey(key);setIncomingMedia(file);setStage(1);setMessage('編集後の動画を準備しました。モデルを選んで文字起こしを開始できます。');
 };
 const meetingFilesRef=useRef<(()=>File[])|null>(null);
 const [meeting,setMeeting]=useState<MeetingSource|null>(null);
 const [meetingBusy,setMeetingBusy]=useState(false);
 const openMeeting: NonNullable<RecognitionProps['onMeeting']> = (media, segments, duration) => {
  const report = meetingFromSegments(media.name, segments, duration);
  setMeeting({report,media});
  setStage(4);
 };
 const editorBridge=useRef<EditorBridge|null>(null);
 const transfer=useMeetingTransfer(editorBridge,meetingFilesRef,n=>{
  if(n===2)setWorkspaceView('compare');
  if(n===3&&workspaceView==='compare')setWorkspaceView('chat');
  setStage(n);
 },setMeeting,setIncomingMedia,activity.busy,meetingBusy);
 useEffect(()=>{if(incomingMedia)setIncomingMedia(null);},[incomingMedia]);
 const resetBlocked=transfer.loading||activity.busy||workspaceBusy||meetingBusy||resetting;
 const reset=async()=>{if(resetBlocked)return;setResetting(true);setResetError('');try{await resetWorkspaceStorage();onReset();}catch(error){setResetError(String(error));setResetting(false);}};
 useLayoutEffect(()=>saveNavigation(stage,workspaceView),[stage,workspaceView]);
 useEffect(() => {
  const name = ['文字起こし', '字幕比較', 'カット編集', '会議レポート'][stage - 1];
  if (name) document.title = document.title.replace(/^.*? - TranscriptCutter - /, name + ' - TranscriptCutter - ');
 }, [stage]);
 useEffect(installWorkspaceReloadGuard,[]);
 const changeWorkspaceView=useCallback((view:WorkspaceView)=>{setWorkspaceView(view);setStage(view==='compare'?2:3);},[]);
 useEffect(()=>{const listener=(e:Event)=>{const d=(e as CustomEvent).detail;setMessage(d.ok?'VTTを引き継ぎました。':d.error);};window.addEventListener('tc-transfer-result',listener);return()=>window.removeEventListener('tc-transfer-result',listener);},[]);
 return <><nav className="workflow"><button type="button" className="workflow-brand" aria-label="TranscriptCutter：作業をリセット" title={resetBlocked?"処理が終わるか中止してからリセットできます":"作業をリセット"} disabled={resetBlocked} onClick={()=>{setResetError('');setResetOpen(true);}}><span className="brand-full">TranscriptCutter</span><span className="brand-short" aria-hidden="true">TC</span></button><LauncherSettingsLink/><div className="stage-toggle" role="group" aria-label="作業切替"><button aria-pressed={stage===1} onClick={()=>{if(stage!==1)transfer.toRecognition(stage===2||stage===3);}} aria-label="文字起こし"><span className="tab-full">文字起こし</span><span className="tab-short" aria-hidden="true">起こし</span></button><button aria-label="字幕比較" title="字幕比較" aria-pressed={stage===2} disabled={workspaceBusy} onClick={()=>(stage===4||(stage===1&&transfer.shared))?transfer.toEditor(2):changeWorkspaceView('compare')}><span className="tab-full">字幕比較</span><span className="tab-short" aria-hidden="true">比較</span></button><button aria-label="カット編集" title="カット編集" aria-pressed={stage===3} disabled={workspaceBusy} onClick={()=>(stage===4||(stage===1&&transfer.shared))?transfer.toEditor(3):changeWorkspaceView(workspaceView==='compare'?'chat':workspaceView)}><span className="tab-full">カット編集</span><span className="tab-short" aria-hidden="true">カット</span></button>
 <button aria-label="会議レポート" aria-pressed={stage===4} disabled={workspaceBusy} onClick={()=>transfer.toMeeting()}>
   <span className="tab-full">会議レポート</span><span className="tab-short">会議</span>
 </button></div><span className="workflow-activity" aria-live="polite">{activity.label}</span><button className="workflow-terminology" aria-label="用語辞書" title="用語辞書" onClick={()=>setTermsOpen(true)}><span className="terms-full">用語辞書</span><span className="terms-short" aria-hidden="true">辞書</span></button><button className="workflow-help" aria-label="使い方" title="使い方" onClick={()=>window.dispatchEvent(new Event('tc-help'))}><span className="help-full">使い方</span><span className="help-short" aria-hidden="true">?</span></button><span className="workflow-version">v0.1.1</span></nav>{route?.file&&<div className="retranscription-route"><span>{editingKey!=="editor"?"編集後の動画で作業中":"元動画で作業中"}</span><button className="button secondary" disabled={workspaceBusy||activity.busy} onClick={()=>{setEditingKey(editingKey==="editor"?route.data.key:"editor");setStage(3);setWorkspaceView("chat");}}>{editingKey!=="editor"?"元の編集へ戻る":"編集後の作業へ戻る"}</button></div>}<div className="workflow-pane" hidden={stage!==1}><Recognition shared={transfer.shared} onMeeting={meetingBusy?undefined:openMeeting} incomingMedia={incomingMedia} active={stage===1} onActivity={setActivity} onTransfer={payload=>transfer.transferCaptions(payload.media,route?.file??null,(media,routed)=>{
   setMessage('VTTを引継ぎ中');
   if(routed&&route)setEditingKey(route.data.key);
   setPendingTransfer({...payload,media});
 })}/></div><div className="workflow-pane" hidden={stage===1||stage===4}><Editor editorBridge={editorBridge} meetingFilesRef={meetingFilesRef} key={editingKey} workspaceKey={editingKey} initialMedia={editingKey===route?.data.key?route.file:null} initialVtt={editingKey===route?.data.key?route.data.vtt:undefined} initialBookmarks={editingKey===route?.data.key?route.data.bookmarks:undefined} onRetranscribe={retranscribe} recognitionBusy={activity.busy} active={stage===2||stage===3} view={workspaceView} onViewChange={changeWorkspaceView} onWorkspaceBusyChange={setWorkspaceBusy}/></div>
 <div className="workflow-pane" hidden={stage!==4}>
   <MeetingPane actions={transfer.actions} onSource={transfer.setSource} getEditorFiles={()=>meetingFilesRef.current?.() ?? []} active={stage===4} incoming={meeting} onBusy={setMeetingBusy}/>
 </div>
 {transfer.loading&&<Modal title="会議データを準備中" onClose={transfer.cancel} footer={<button className="button secondary" onClick={transfer.cancel}>中止</button>}>
   <p role="status">{transfer.label}</p>
   <progress style={{width:'100%'}} aria-label={transfer.progress.stage}
     value={transfer.progress.total?transfer.progress.received:undefined} max={transfer.progress.total}/>
 </Modal>}
 {transfer.problem&&<Modal title="会議データを確認してください" onClose={transfer.clear} footer={<button className="button secondary" onClick={transfer.clear}>閉じる</button>}><p role="alert">{transfer.problem}</p></Modal>}
 <output className="workflow-status" aria-live="polite">{storage.problem||(storage.pending?"作業を保存中…":activity.busy?activity.label:message)}</output>{termsOpen&&<TerminologyDialog onClose={()=>setTermsOpen(false)}/ >}{resetOpen&&<Modal title="作業をリセット" onClose={()=>{if(!resetting)setResetOpen(false);}} footer={<><button className="button secondary" disabled={resetting} onClick={()=>setResetOpen(false)}>キャンセル</button><button className="button danger" disabled={resetBlocked} onClick={()=>void reset()}>{resetting?"リセット中…":"リセットする"}</button></>}><p>開いている字幕・動画と編集内容、自動復元データをリセットします。</p><p>元ファイル・サーバーの認識履歴・接続設定・導入済みモデルは残ります。</p>{resetError&&<p role="alert" className="field-error">リセットできませんでした。{resetError}</p>}</Modal>}</>;
}
function Application(){const [generation,setGeneration]=useState(0);return <Workbench key={generation} onReset={()=>setGeneration(n=>n+1)}/>;}
document.getElementById('root')!.textContent='前回の作業を開いています…';
void initializeWorkspaceStorage().finally(()=>createRoot(document.getElementById('root')!).render(<Application/>));
