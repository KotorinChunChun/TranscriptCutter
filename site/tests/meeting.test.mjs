import {test} from 'node:test';
import assert from 'node:assert/strict';
import {meetingFromSegments, meetingFromVtt, readMeeting, speakerStats, meetingText} from '../src/lib/meeting.ts';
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

test('VTT speaker and timestamp survive report export', () => {
  const report = meetingFromVtt('test', 'WEBVTT\n\n00:00:02.000 --> 00:00:05.000\n<v A>hello</v>\n');
  assert.match(meetingText(report), /00:00:02–00:00:05 A　hello/);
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
