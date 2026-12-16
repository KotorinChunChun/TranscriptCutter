import {test} from 'node:test';
import assert from 'node:assert/strict';
import {meetingVtt, meetingFromSegments, meetingFromVtt, readMeeting, speakerStats, meetingText} from '../src/lib/meeting.ts';
import {createCodexCleanup} from '../../scripts/codex-cleanup.mjs';

test('speech shares union overlaps per speaker, clip to cues and retain simultaneous speakers', () => {
  const report = meetingFromSegments('sample', [
    {id:1, start:1, end:6, text:'test', speaker:'A / B', speakerIntervals:[
      {start:0,end:4,speaker:'A'}, {start:3,end:5,speaker:'A'}, {start:4,end:9,speaker:'B'}
    ]},
    {id:2, start:7, end:9, text:'unknown'}
  ], 12);
  const stats = speakerStats(report.rows);
  assert.deepEqual(stats.speakers.map(s => [s.name,s.seconds,s.percent]), [['A',4,50],['B',2,25],['話者不明',2,25]]);
  assert.equal(stats.estimated,1);
  assert.deepEqual(readMeeting(JSON.stringify(report)),report);
  assert.throws(() => readMeeting(JSON.stringify({...report,summary:{notes:[{source:2}],tasks:[],custom:[]}})));
});

test('VTT speaker and timestamp survive transcript export', () => {
  const report = meetingFromVtt('test', 'WEBVTT\n\n00:00:02.000 --> 00:00:05.000\n<v A>hello</v>\n');
  assert.match(transcriptText(report), /00:00:02–00:00:05 A　hello/);
});

test('meeting summaries retain task evidence and reject unknown sources',async () => {
  let source = 0;
  const rpc = {
    request: async method => method === 'thread/start' ? {thread:{id:'test'}} : {},
    turn: async (_id, prompt, _signal, schema) => {
      assert.ok(schema.properties.tasks);
      assert.equal(JSON.parse(prompt).instruction,'期限順');
      return JSON.stringify({notes:[{source,title:'会議',detail:'案内を送る'}],custom:[],
        tasks:[{source,title:'送付',owner:'',due:'明日'}]});
    }
  };
  const provider = createCodexCleanup({workDir:'.',connect:async()=>rpc});
  const make = async () => {
    const job = provider.start('test',{kind:'meeting',instruction:'期限順',rows:[{text:'明日送ります',speaker:'A'}]});
    await new Promise(resolve => setImmediate(resolve));
    return provider.get(job.id,'test');
  };
  assert.equal((await make()).result.tasks[0].due,'明日');
  source = 7;
  assert.equal((await make()).status,'error');
  provider.close();
});

test('meeting picker accepts either order and multiple distinct pairs',async()=>{
  const {meetingFiles,readMeetingFile}=await import('../src/lib/meeting-files.ts');
  const a=new File(['WEBVTT\n\n00:00:00.000 --> 00:00:03.000\n<v 話者1>こんにちは</v>'],'a.VTT');
  const b=new File(['bad'],'b.vtt');
  const clip=new File(['video'],'a.MP4');
  const extra=new File(['video'],'b.mp4');
  const files=meetingFiles([clip],[a,b,extra,clip,new File([''],'other.txt')]);
  assert.deepEqual(files.map(f=>f.name),['a.MP4','a.VTT','b.vtt','b.mp4']);
  const report=await readMeetingFile(a);
  assert.equal(report.rows[0].speaker,'話者1');
  assert.equal(report.rows[0].end,3);
  await assert.rejects(readMeetingFile(b),/WEBVTT/);
  await assert.rejects(readMeetingFile({size:32*1024*1024+1}),/32 MB/);
  assert.deepEqual(await readMeetingFile(new File([JSON.stringify(report)],'a.json')),report);
});

import {meetingSpeakers,renameMeetingSpeakers,restoreLocal} from '../src/lib/meeting-speakers.ts';

test('bulk speaker edits cover compound rows, overlapping intervals, owner and references without changing source text',()=>{
  const report=meetingFromSegments('fixture',[
    {id:1,start:0,end:8,speaker:'話者1 / 話者2',text:'話者1の原文',speakerIntervals:[
      {start:0,end:5,speaker:'話者1'},{start:3,end:8,speaker:'話者2'}]},
    {id:2,start:8,end:10,speaker:'話者10',text:'非対象'}]);
  report.summary={notes:[{title:'話者1',detail:'話者1が話者10に依頼',source:0}],tasks:[{title:'確認',owner:'話者2',due:'',source:1}],custom:[]};
  const start=restoreLocal(report);
  assert.deepEqual([...meetingSpeakers(report).keys()],['話者1','話者2','話者10']);
  const next=renameMeetingSpeakers(report,new Set(['話者1','話者2']),'  司会  ');
  assert.equal(next.rows[0].speaker,'司会');
  assert.equal(next.rows[0].text,'話者1の原文');
  assert.equal(next.summary.notes[0].detail,'司会が話者10に依頼');
  assert.equal(next.summary.tasks[0].owner,'司会');
  assert.equal(next.summary.tasks[0].source,1);
  assert.deepEqual(speakerStats(next.rows).speakers.map(s=>[s.name,s.seconds,s.percent]),[['司会',8,80],['話者10',2,20]]);
  assert.deepEqual(readMeeting(JSON.stringify(next)),next);
  const cache={...next,originalKey:start.originalKey};
  assert.deepEqual(restoreLocal(report,cache).report,next);
  const other=structuredClone(report);other.rows[0].text='別の会議';
  assert.deepEqual(restoreLocal(other,cache).report,other);
  assert.equal(report.rows[0].speaker,'話者1 / 話者2');
  for(const bad of ['','  ','A / B'])assert.throws(()=>renameMeetingSpeakers(report,new Set(['話者1']),bad));
  assert.equal(renameMeetingSpeakers(report,new Set(['話者2']),'話者1').rows[0].speaker,'話者1');
});

import {reportContent,transcriptText} from '../src/lib/meeting.ts';
import {meetingHtml} from '../src/lib/meeting-html.ts';

test('reports exclude transcript and escape dynamic content even with markup in the title or notes',()=>{
  const r=meetingFromSegments('<b>週次</b>.mp4',[{start:3,end:8,speaker:'話者甲',text:'本文のみの識別子'}],12);
  r.instruction='確認事項を抽出';
  r.summary={notes:[{source:0,title:'メモ',detail:'<script>test()</script>'}],
    tasks:[{source:0,title:'検証',owner:'話者甲',due:'金曜'}],custom:[{source:0,title:'確認事項',detail:'会場の予約'}]};
  const view=reportContent(r);
  const html=meetingHtml(view);
  assert.doesNotMatch(JSON.stringify(view),/本文のみの識別子|文字起こし/);
  for(const out of [meetingText(r),html]){
    assert.doesNotMatch(out,/本文のみの識別子|文字起こし/);
    assert.doesNotMatch(out,/<script>|<b>週次<\/b>/);
    for(const term of ['会場の予約','確認事項','金曜','話者甲','00:00:03','100.0'])assert.ok(out.includes(term));
  }
  assert.match(html,/&lt;script&gt;/);
  assert.match(transcriptText(r),/本文のみの識別子/);
  assert.doesNotMatch(transcriptText(r),/会場の予約|金曜/);
  delete r.summary;
  assert.match(meetingHtml(reportContent(r)),/要約は未作成/);
});

test('report text and transcript stay separate after speaker merge and after reopening JSON',()=>{
  const report=meetingFromSegments('定例会.mp4',[
    {start:0,end:5,text:'発言その一',speaker:'司会'},
    {start:3,end:7,text:'発言その二',speaker:'進行役'}]);
  const merged=renameMeetingSpeakers(report,new Set(['進行役']),'司会');
  const saved=readMeeting(JSON.stringify(merged));
  const transcript=transcriptText(saved);
  assert.equal((transcript.match(/司会/g)??[]).length,2);
  assert.match(transcript,/発言その一/);
  assert.doesNotMatch(transcript,/進行役/);
  assert.match(meetingText(saved),/司会 \| 00:00:07 \| 100.0%/);
  assert.doesNotMatch(meetingHtml(reportContent(saved)),/発言その|進行役/);
});

import {speakerIndex} from '../src/lib/meeting-speakers.ts';
import {findActiveTimedItems} from '../src/lib/transcript-playback.ts';

test('timeline shows simultaneous speakers, exact boundaries, silence and merged names',()=>{
  const report=meetingFromSegments('再生試験',[
    {start:0,end:7,speaker:'甲 / 乙',text:'重なり',speakerIntervals:[
      {start:0.5,end:4,speaker:'甲'},{start:2,end:5,speaker:'乙'}]},
    {start:6,end:6.25,speaker:'甲',text:'短い発言'}]);
  const active=(r,ms)=>findActiveTimedItems(speakerIndex(speakerStats(r.rows).speakers),ms).map(a=>a.speaker);
  assert.deepEqual(active(report,499),[]);
  assert.deepEqual(active(report,500),['甲']);
  assert.deepEqual(active(report,2000),['甲','乙']);
  assert.deepEqual(active(report,4000),['乙']);
  assert.deepEqual(active(report,5000),[]);
  assert.deepEqual(active(report,6200),['甲']);
  assert.deepEqual(active(report,6250),[]);
  const merged=renameMeetingSpeakers(report,new Set(['甲','乙']),'司会');
  assert.deepEqual(active(merged,2000),['司会']);
});

test('HTML opens with speaker times and numbers the following sections consecutively',()=>{
  const report=meetingFromSegments('会議',[{start:0,end:7,speaker:'司会',text:'発言'}]);
  const headings=()=>[...meetingHtml(reportContent(report)).matchAll(/<h2><b>(\d+)<\/b>([^<]+)<\/h2>/g)]
    .map(m=>m[1]+' '+m[2]);
  const expected=['01 話者別の発言時間','02 会議のメモ','03 今後のタスク'];
  assert.deepEqual(headings(),expected);
  report.summary={notes:[],tasks:[],custom:[{title:'確認',detail:'結果',source:0}]};
  assert.deepEqual(headings(),[...expected,'04 カスタム要約']);
  const html=meetingHtml(reportContent(report));
  assert.match(html,/<\/header>\s*<section><h2><b>01<\/b>話者別の発言時間<\/h2>\s*<table>/);
  assert.match(html,/<td>司会<\/td>.*<td>00:00:07<\/td><td>100.0%<\/td>/);
});

test('meeting VTT carries corrected voices and millisecond times without the report',()=>{
  const report=meetingFromSegments('試験',[
    {start:1.234,end:2.789,speaker:'甲',text:'<確認> & 続き'},
    {start:3,end:4,speaker:'甲 / 乙',text:'同時発言'}
  ]);
  report.summary={notes:[{title:'要約のみ',detail:'記録',source:0}],tasks:[],custom:[]};
  const changed=renameMeetingSpeakers(report,new Set(['甲']),'会場＆A');
  const vtt=meetingVtt(changed);
  assert.match(vtt,/00:00:01\.234 --> 00:00:02\.789/);
  assert.doesNotMatch(vtt,/要約のみ/);
  assert.deepEqual(meetingFromVtt('試験',vtt).rows,changed.rows);
});
