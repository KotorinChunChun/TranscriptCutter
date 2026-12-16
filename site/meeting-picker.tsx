import {useState} from 'react';
import {Files} from 'lucide-react';
import {Modal} from './components/editor-ui';
import type {Report} from './src/lib/meeting';
import {meetingFiles} from './src/lib/meeting-files';

type Choice<T> = {name:string; value:T};
type Subtitle = File | Report;
type Video = File | string;

function Choices<T>({title, options, selected, onSelect}: {
  title:string; options:Choice<T>[]; selected?:T; onSelect:(value:T)=>void;
}) {
  return <fieldset>
    <legend>{title}</legend>
    {!options.length && <p>未選択</p>}
    {options.map(({name,value},i)=><label key={i}>
      <input type="radio" name={title} checked={value===selected} onChange={()=>onSelect(value)}/>
      <span>{name}</span>
    </label>)}
  </fieldset>;
}

export function MeetingPicker({report,video,previous,getEditorFiles,onOpen,onClose}:{
  getEditorFiles:()=>File[];
  report?:Report; video?:Video; previous?:File;
  onOpen:(caption:Subtitle,video:Video)=>Promise<void>; onClose:()=>void;
}) {
  const [editor] = useState(()=>{
    try {return {files:getEditorFiles(),error:''};}
    catch {return {files:[],error:'カット編集の字幕を取得できませんでした。'};}
  });
  const [options,setOptions] = useState<File[]>([]);
  const [subtitle,setSubtitle] = useState<Subtitle>();
  const [movie,setMovie] = useState<Video>();
  const [error,setError] = useState(editor.error);
  const [loading,setLoading] = useState(false);
  const subtitles:Choice<Subtitle>[] = options.filter(f=>/\.vtt$/i.test(f.name)).map(f=>({name:f.name,value:f}));
  const videos:Choice<Video>[] = options.filter(f=>/\.mp4$/i.test(f.name)).map(f=>({name:f.name,value:f}));
  for (const file of editor.files) {
    const item = {name:'カット編集 · '+file.name,value:file};
    if (/\.vtt$/i.test(file.name)) subtitles.push(item);
    if (/\.mp4$/i.test(file.name) && file!==video && file!==previous) videos.push(item);
  }
  if (report) subtitles.push({name:/\.vtt$/i.test(report.title)
    ? '現在の字幕 · '+report.title : '現在の字幕（'+report.rows.length+'件）',value:report});
  if (video) videos.push({name:'現在の動画 · '+(typeof video==='string'?video:video.name),value:video});
  if (previous && previous!==video) videos.push({name:'前回の動画 · '+previous.name,value:previous});

  function add(input:File[]) {
    if (loading) return;
    const added = meetingFiles([],input);
    if (!added.length) {setError('VTTまたはMP4ファイルを追加してください。');return;}
    setError('');
    setOptions(old => meetingFiles(old,added));
    const captions = added.filter(f=>/\.vtt$/i.test(f.name));
    const movies = added.filter(f=>/\.mp4$/i.test(f.name));
    if (captions.length) setSubtitle(captions.length===1 ? captions[0] : undefined);
    if (movies.length) setMovie(movies.length===1 ? movies[0] : undefined);
  }
  async function submit() {
    if (!subtitle || !movie || loading) return;
    setLoading(true);
    setError('');
    try {await onOpen(subtitle,movie);}
    catch (e) {setError(e instanceof Error ? e.message : String(e));setLoading(false);}
  }
  return <div className="meeting-picker"
    onDragOver={e=>e.preventDefault()}
    onDrop={e=>{e.preventDefault();e.stopPropagation();add(Array.from(e.dataTransfer.files));}}
    onPaste={e=>{e.preventDefault();e.stopPropagation();add(Array.from(e.clipboardData.files));}}>
    <Modal title="VTTとMP4を選択" onClose={onClose} footer={<>
      <button onClick={onClose}>キャンセル</button>
      <button className="meeting-generate" disabled={!subtitle || !movie || loading} onClick={submit}>
        {loading?'読込中…':'読み込む'}
      </button>
    </>}>
      <div className="meeting-files" tabIndex={0}><Files size={20}/>ファイルをドロップ・貼り付け（Ctrl+V）</div>
      <Choices title="字幕（VTT）" options={subtitles} selected={subtitle} onSelect={setSubtitle}/>
      <Choices title="動画（MP4）" options={videos} selected={movie} onSelect={setMovie}/>
      {error && <p role="alert">{error}</p>}
    </Modal>
  </div>;
}
