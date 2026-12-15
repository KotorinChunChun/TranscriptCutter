import type {Segment} from '../../speech-client';
import {parseVtt} from './vtt';

export type Span = {start: number; end: number; speaker: string};
export type Utterance = Span & {text: string; intervals: Span[]};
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
  return {...row, text: value.text, intervals};
}

export function meetingFromSegments(title: string, segments: readonly Segment[], duration = 0): Report {
  const rows = segments.filter(s => s.text?.trim()).map(s => utterance({
    start: s.start, end: s.end, text: s.text, speaker: s.speaker || '話者不明',
    intervals: Array.isArray(s.speakerIntervals) ? s.speakerIntervals : []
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

export function meetingText(report: Report) {
  const {summary, rows} = report;
  const lines = [`# ${report.title}`, '', '## 話者別の発言時間', ''];
  const stats = speakerStats(rows);
  for (const s of stats.speakers) lines.push(`- ${s.name}　${clock(s.seconds)}　${s.percent.toFixed(1)}%`);
  lines.push('', '比率は延べ発言時間に対する割合です。同時発話は各話者に計上します。');
  if (stats.estimated) lines.push(`${stats.estimated}件は字幕の表示時間から推定しました。`);
  const at = (i: number) => clock(rows[i].start);
  if (summary) {
    lines.push('', '## 会議のメモ', '');
    for (const n of summary.notes) lines.push(`- ${at(n.source)} **${n.title}**　${n.detail}`);
    lines.push('', '## 今後のタスク', '');
    if (!summary.tasks.length) lines.push('明示されたタスクはありません。');
    for (const t of summary.tasks) lines.push(`- [ ] ${at(t.source)} ${t.title}（担当 ${t.owner || '未定'}、期限 ${t.due || '未定'}）`);
    if (report.instruction) {
      lines.push('', '## 指示に基づく要約', '', report.instruction, '');
      for (const n of summary.custom) lines.push(`- ${at(n.source)} **${n.title}**　${n.detail}`);
    }
  }
  lines.push('', '## 文字起こし', '');
  for (const row of rows) lines.push(`- ${clock(row.start)}–${clock(row.end)} ${row.speaker}　${row.text}`);
  return lines.join('\n');
}
