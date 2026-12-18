import {reviewFields,type Review} from './meeting-review';
import type {Segment} from '../../speech-client';
import {parseVtt,serializeVtt} from './vtt';

export type Span = {start: number; end: number; speaker: string};
export type Utterance = Span & Review & {text: string; intervals: Span[]};
export type Note = {title: string; detail: string; source: number};
export type Task = {title: string; owner: string; due: string; source: number};
export type Summary = {notes: Note[]; tasks: Task[]; custom: Note[]};
export type Report = {
  format: 'tc-meeting-1';
  title: string;
  duration: number;
  rows: Utterance[];
  instruction: string;
  summary?: Summary;
  speakerParents?:Record<string,string>;
};

function span(value: Span): Span {
  if (!Number.isFinite(value?.start) || !Number.isFinite(value.end) ||
      value.start < 0 || value.end <= value.start || value.end > 1e7) {
    throw Error('発言の開始・終了時刻を確認してください。');
  }
  return {start: value.start, end: value.end, speaker: value.speaker?.trim() || '話者不明'};
}

function utterance(value: Utterance): Utterance {
  const row = span(value);
  if (typeof value.text !== 'string' || !value.text.trim()) throw Error('発言本文がありません。');
  const intervals = value.intervals.map(span).map(item => ({
    ...item, start: Math.max(item.start, row.start), end: Math.min(item.end, row.end)
  })).filter(item => item.end > item.start);
  return {...row, text: value.text, intervals,...reviewFields(value)};
}

export function meetingFromSegments(title: string, segments: readonly Segment[], duration = 0): Report {
  const rows = segments.filter(s => s.text?.trim()).map(s => utterance({
    start: s.start, end: s.end, text: s.text, speaker: s.speaker || '話者不明',
    ...reviewFields(s),intervals: Array.isArray(s.speakerIntervals) ? s.speakerIntervals : []
  })).sort((a, b) => a.start - b.start);
  if (!rows.length) throw Error('文字起こし結果が空です。');
  return {format: 'tc-meeting-1', title, instruction: '', rows,
    duration: rows.reduce((last, row) => Math.max(last, row.end), duration)};
}

export function meetingFromVtt(name: string, raw: string) {
  const cues = parseVtt(raw).cues;
  return meetingFromSegments(name, cues.map((cue, i) => ({
    id: i, speaker: cue.speaker ?? undefined, text: cue.text,
    start: cue.start / 1000, end: cue.end / 1000
  })));
}

export function readMeeting(raw: string): Report {
  const value = JSON.parse(raw);
  if (value?.format !== 'tc-meeting-1' || typeof value.title !== 'string' ||
      !Number.isFinite(value.duration) || value.duration <= 0 ||
      typeof value.instruction !== 'string' || !Array.isArray(value.rows) || !value.rows.length) {
    throw Error('会議レポートの形式を確認してください。');
  }
  const rows: Utterance[] = value.rows.map(utterance);
  if (rows.some((row, i) => row.end > value.duration || (i > 0 && row.start < rows[i - 1].start))) {
    throw Error('発言の時刻と会議の長さを確認してください。');
  }
  if(value.speakerParents!==undefined&&(!value.speakerParents||Array.isArray(value.speakerParents)||
    typeof value.speakerParents!=='object'||Object.values(value.speakerParents).some(p=>typeof p!=='string'||!p.trim()||p.length>100))){
    throw Error('話者の発言元を確認してください。');
  }
  const summary: Summary | undefined = value.summary;
  if (summary) {
    for (const list of [summary.notes, summary.tasks, summary.custom]) {
      if (!Array.isArray(list) || list.some(item => !Number.isInteger(item?.source) ||
        !rows[item.source] || typeof item.title !== 'string')) throw Error('要約の出典を確認してください。');
    }
    if ([...summary.notes, ...summary.custom].some(n => typeof n.detail !== 'string') ||
        summary.tasks.some(t => typeof t.owner !== 'string' || typeof t.due !== 'string')) {
      throw Error('会議メモ・タスクの形式を確認してください。');
    }
  }
  return {...value, rows};
}

export function speakerStats(rows: readonly Utterance[]) {
  const groups = new Map<string, Span[]>();
  let estimated = 0;
  for (const row of rows) {
    if (!row.intervals.length) estimated++;
    for (const item of row.intervals.length ? row.intervals : [row]) {
      const speaker = !row.intervals.length && /\s\/\s/.test(item.speaker) ? '複数話者（内訳不明）' : item.speaker;
      if (!groups.has(speaker)) groups.set(speaker, []);
      groups.get(speaker)!.push({start:item.start, end:item.end, speaker});
    }
  }
  const speakers = Array.from(groups, ([name, spans]) => {
    const ranges: Span[] = [];
    for (const item of spans.sort((a,b) => a.start - b.start)) {
      const last = ranges.at(-1);
      if (last && item.start <= last.end) last.end = Math.max(last.end, item.end);
      else ranges.push(item);
    }
    const seconds = ranges.reduce((sum, item) => sum + item.end - item.start, 0);
    return {name, ranges, seconds};
  }).sort((a, b) => b.seconds - a.seconds);
  const total = speakers.reduce((sum, s) => sum + s.seconds, 0);
  return {estimated, total, speakers: speakers.map(s => ({...s, percent: 100 * s.seconds / total}))};
}

export function clock(seconds: number) {
  const n = Math.floor(seconds);
  return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60]
    .map(x => String(x).padStart(2, '0')).join(':');
}

// Only the transcript export receives the body of each utterance.
export function reportContent(report:Report) {
  const {rows,summary}=report;
  const stats=speakerStats(rows);
  const names=sourceSpeakers(rows);
  const stamp=(index:number)=>({time:clock(rows[index].start),voices:names(index)});
  const note=(n:Note)=>({title:n.title,detail:n.detail,...stamp(n.source)});
  const sections=[
    {title:'会議のメモ',entries:summary?.notes.map(note)??[],empty:summary?'メモはありません。':'要約は未作成です。'},
    {title:'今後のタスク',entries:summary?.tasks.map(t=>({
      title:t.title,detail:'担当　'+(t.owner||'未定')+'　　期限　'+(t.due||'未定'),...stamp(t.source)
    }))??[],empty:summary?'明示されたタスクはありません。':'タスクは未抽出です。'}
  ];
  if(summary&&(report.instruction||summary.custom.length)) {
    sections.push({title:'カスタム要約',entries:summary.custom.map(note),empty:'該当する内容はありません。'});
  }
  const speakers=stats.speakers.map(s=>({name:s.name,duration:clock(s.seconds),percent:s.percent.toFixed(1)}));
  return {title:report.title.replace(/\.(mp4|m4a|wav|webm|mp3|vtt|mov|mkv|ogg)$/i,''),
    meta:'収録時間　'+clock(report.duration)+'　　話者別　'+speakers.length+'行　　延べ発言時間　'+clock(stats.total),
    sections,speakers,instruction:report.instruction,
    legend:'比率は延べ発言時間に対する割合です。同時発話は各話者に計上します。'+
      (stats.estimated?stats.estimated+'件は字幕の表示時間から推定しました。':'')};
}

export type ReportContent=ReturnType<typeof reportContent>;

function md(text:string) {
  return text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/([\\*_[\]~|])/g,'\\$1').replace(/\x60/g,'\\\x60').replace(/\r?\n/g,'  \n  ');
}

export function meetingText(report:Report) {
  const view=reportContent(report);
  const lines=['# '+md(view.title)+'　会議レポート','',view.meta];
  view.sections.forEach((section,i)=>{
    lines.push('','## '+section.title,'');
    if(i===2&&view.instruction)lines.push('> '+md(view.instruction),'');
    if(!section.entries.length)lines.push(section.empty);
    for(const e of section.entries)lines.push((i===1?'- [ ] ':'- ')+e.time+'　'+md(e.voices)+' **'+md(e.title)+'**　'+md(e.detail),'');
  });
  lines.push('','## 話者別の発言時間','','| 話者 | 発言時間 | 比率 |','| --- | ---: | ---: |');
  for(const s of view.speakers)lines.push('| '+md(s.name)+' | '+s.duration+' | '+s.percent+'% |');
  return [...lines,'',view.legend,''].join('\n');
}

export function transcriptText(report:Report) {
  return ['# '+md(report.title)+'　文字起こし','',...report.rows.map(row=>
    '- '+clock(row.start)+'–'+clock(row.end)+' '+md(row.speaker)+'　'+md(row.text)),''].join('\n');
}

// VTT has one outer clock per utterance. Keep its text once, even for a shared turn.
export function meetingVtt(report:Report) {
  return serializeVtt(report.rows.map((row,i)=>{
    const start=Math.round(row.start*1000),id=String(i+1);
    return {id,sourceIds:[id],sourceCount:1,start,end:Math.max(start+1,Math.round(row.end*1000)),
      speaker:row.speaker,text:row.text};
  }),{speakerFormat:'voice'});
}

// A summary points to one subtitle, but another microphone may overlap it.
export function sourceSpeakers(rows:readonly Utterance[]) {
  const spans=rows.flatMap(row=>row.intervals.length?row.intervals:[row]).sort((a,b)=>a.start-b.start);
  const ends:number[]=[];
  for(const span of spans)ends.push(Math.max(ends.at(-1)??0,span.end));
  return (index:number)=>{
    const row=rows[index];
    let low=0,high=spans.length;
    while(low<high) {
      const mid=(low+high)>>>1;
      if(ends[mid]<=row.start)low=mid+1;else high=mid;
    }
    const names=new Set<string>();
    for(let i=low;i<spans.length&&spans[i].start<row.end;i++) {
      const span=spans[i];
      if(span.end>row.start)for(const name of span.speaker.split(/\s+\/\s+/))names.add(name);
    }
    return [...names].join('、');
  };
}
