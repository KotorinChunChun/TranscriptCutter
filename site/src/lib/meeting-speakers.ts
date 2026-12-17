import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {buildTimedItemIndex} from './transcript-playback';
import {voiceParts} from './source-voices';
import type {Speakers} from './meeting-audio';
import type {Report,Note} from './meeting';

export type LocalReport = Report & {originalKey?:string};

// Bind local edits to the original recording and captions, not the edited display names.
export function originalKey(report:Report) {
  return bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([report.title,report.duration,report.rows]))));
}

export function restoreLocal(report:Report,cached?:LocalReport|null) {
  const key=originalKey(report);
  if (cached && (cached.originalKey??originalKey(cached))===key) {
    const {originalKey:_,...saved}=cached;
    return {report:saved,originalKey:key};
  }
  return {report,originalKey:key};
}

const parts=(s:string)=>s.split(/\s+\/\s+/u).map(name=>name.trim()).filter(Boolean);

export function meetingSpeakers(report:Report) {
  const names=new Map<string,number>();
  for (const row of report.rows) {
    const found=new Set([row.speaker,...row.intervals.map(s=>s.speaker)].flatMap(parts));
    for (const name of found) names.set(name,(names.get(name)??0)+1);
  }
  return names;
}

function parentOf(name:string,parents?:Record<string,string>){
  return parents&&Object.hasOwn(parents,name)?parents[name]:voiceParts(name)?.parent;
}

export function speakerTree(speakers:Speakers,parents?:Record<string,string>) {
  type Member={speaker:Speakers[number];index:number;label:string};
  type Group={parent?:string;members:Member[];seconds:number;percent:number};
  const groups=new Map<string,Group>();
  speakers.forEach((speaker,index)=>{
    const parent=parentOf(speaker.name,parents);
    const key=parent?'group:'+parent:'single:'+speaker.name;
    const group=groups.get(key)??{parent,members:[] as Member[],seconds:0,percent:0};
    const label=parent&&speaker.name.startsWith(parent+'-')?speaker.name.slice(parent.length+1):speaker.name;
    group.members.push({speaker,index,label});
    group.seconds+=speaker.seconds;
    group.percent+=speaker.percent;
    groups.set(key,group);
  });
  const list=[...groups.values()].sort((a,b)=>b.seconds-a.seconds);
  for(const group of list)if(group.parent)group.members.sort((a,b)=>a.label.localeCompare(b.label,'ja',{numeric:true}));
  return list;
}

export function renameMeetingSpeakers(report:Report,selected:ReadonlySet<string>,value:string):Report {
  const name=value.trim();
  if (!name || name.length>100 || /\s\/\s|[\r\n\u0000-\u001f]/u.test(name)) throw Error('話者名を確認してください。');
  const names=meetingSpeakers(report);
  if (!selected.size || [...selected].some(s=>!names.has(s))) throw Error('変更する話者を選択してください。');
  const label=(s:string)=>[...new Set(parts(s).map(part=>selected.has(part)?name:part))].join(' / ');
  const rows=report.rows.map(row=>({...row,speaker:label(row.speaker),
    intervals:row.intervals.map(item=>({...item,speaker:label(item.speaker)}))}));
  // Manual labels need an explicit parent once the numbered suffix is removed.
  const speakerParents=new Map(Object.entries(report.speakerParents??{}));
  const from=new Set([...selected].map(s=>parentOf(s,report.speakerParents)));
  const parent=parentOf(name,report.speakerParents)??(from.size===1&&!names.has(name)?[...from][0]:undefined);
  for(const s of selected)speakerParents.delete(s);
  if(parent&&parent!==name&&!voiceParts(name))speakerParents.set(name,parent);
  const renamed={...report,rows};
  if(speakerParents.size)renamed.speakerParents=Object.fromEntries(speakerParents);
  else delete renamed.speakerParents;
  if (!report.summary) return renamed;
  // Match the longest known label first. Never replace fragments of an unrelated word or the transcript.
  const labels=[...names.keys()].sort((a,b)=>b.length-a.length).map(s=>s.replace(/[.*+?^$()|[\]\\]/g,'\\$&'));
  const pattern=new RegExp('(?<![a-zA-Z0-9_])(?:'+labels.join('|')+')(?![a-zA-Z0-9_])','gu');
  const reference=(s:string)=>s.replace(pattern, (match,offset:number)=>
    selected.has(match) && (match.length>1 || s===match || /[\s、（「]/.test(s[offset-1]??' ') && /[\s、）」はがのをにと]/.test(s[offset+1]??' ')) ? name : match);
  const note=(n:Note)=>({...n,title:reference(n.title),detail:reference(n.detail)});
  const {notes,tasks,custom}=report.summary;
  return {...renamed,summary:{notes:notes.map(note),custom:custom.map(note),
    tasks:tasks.map(t=>({...t,title:reference(t.title),owner:parts(t.owner).every(part=>names.has(part))?label(t.owner):reference(t.owner)}))}};
}

// Use the same merged intervals that are drawn on the speaker lanes.
export function speakerIndex(speakers:readonly {name:string;ranges:readonly {start:number;end:number}[]}[]) {
  return buildTimedItemIndex(speakers.flatMap(s=>s.ranges.map(r=>({
    speaker:s.name,start:r.start*1000,end:r.end*1000
  }))));
}
