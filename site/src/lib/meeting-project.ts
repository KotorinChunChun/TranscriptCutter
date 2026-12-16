import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {meetingVtt,readMeeting,type Report} from './meeting';
import {parseVtt,type Cue} from './vtt';
import {buildDocument,createEditorState,exportProjectJson,importProjectJson} from './editor';
import {exportComparisonJson,importComparisonJson} from './comparison';

export type MeetingLink={key:string;voices:string[]};
export type Editing={project:string;comparison:string|null};
export type Movie={name:string;size:number|null};
export type MeetingProject={format:'tc-meeting-project-1';report:Report;media:Movie|null;editing:Editing};
export type EditorBridge={
  file:File|null;occupied:boolean;busy:boolean;link?:MeetingLink;editing:Editing;
  checkpoint:()=>Promise<void>;
  install:(editing:Editing,file:File|null,link:MeetingLink)=>void;
  bind:(link:MeetingLink)=>void;
};

export function linkMeeting(report:Report):MeetingLink {
  // Names and generated summaries may change without changing the source recording.
  const identity=[report.title,report.rows.map(r=>[r.start,r.end,r.text])];
  return {key:bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(identity)))),
    voices:report.rows.map(r=>r.speaker)};
}

export function matchesMovie(expected:Movie|null,actual:Movie|null) {
  if(!expected||!actual)return expected===actual;
  return expected.name===actual.name&&(expected.size===null||actual.size===null||expected.size===actual.size);
}

export function newEditing(report:Report):Editing {
  const doc=buildDocument(parseVtt(meetingVtt(report)).cues);
  const sourceFile=report.title.replace(/\.[^.]+$/,'')+'.vtt';
  return {project:exportProjectJson(doc,createEditorState(),{sourceFile}),comparison:null};
}

// Update only matching source turns. Never regenerate the edited text, cuts, or chapter clock.
export function syncVoices(editing:Editing,link:MeetingLink,report:Report):Editing {
  if(link.key!==linkMeeting(report).key)throw Error('会議と編集中の字幕が一致しません。');
  if(report.rows.every((row,i)=>row.speaker===link.voices[i]))return editing;
  const updates=new Map<string,string|null>();
  for(const [i,row] of report.rows.entries()) {
    const start=Math.round(row.start*1000),end=Math.max(start+1,Math.round(row.end*1000));
    const key=JSON.stringify([start,end,link.voices[i]]);
    updates.set(key,updates.has(key)&&updates.get(key)!==row.speaker?null:row.speaker);
  }
  function update<T extends Cue>(cue:T):T {
    const speaker=updates.get(JSON.stringify([cue.start,cue.end,cue.speaker]));
    return speaker&&speaker!==cue.speaker?{...cue,speaker}:cue;
  }
  const {doc,state,sourceFile,mediaDurationMs}=importProjectJson(editing.project);
  const project=exportProjectJson(buildDocument(doc.cues.map(update),{fillerTerms:doc.fillerTerms}),state,{sourceFile,mediaDurationMs});
  let comparison=editing.comparison;
  if(comparison) {
    const session=importComparisonJson(comparison);
    const source=session.sources.find(s=>s.fileName===sourceFile);
    if(source)source.cues=source.cues.map(update);
    comparison=exportComparisonJson(session);
  }
  return {project,comparison};
}

export function readMeetingProject(value:unknown):MeetingProject {
  const p=value as MeetingProject;
  if(p?.format!=='tc-meeting-project-1'||typeof p.editing?.project!=='string'||
     !(p.editing.comparison===null||typeof p.editing.comparison==='string'))throw Error('会議プロジェクトの形式を確認してください。');
  if(p.media!==null&&(!p.media||typeof p.media.name!=='string'||!p.media.name||
    (p.media.size!==null&&(!Number.isSafeInteger(p.media.size)||p.media.size<0))))throw Error('元動画の情報が不正です。');
  const report=readMeeting(JSON.stringify(p.report));
  importProjectJson(p.editing.project);
  if(p.editing.comparison!==null)importComparisonJson(p.editing.comparison);
  return {format:p.format,report,media:p.media,editing:p.editing};
}
