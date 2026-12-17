import test from 'node:test';
import assert from 'node:assert/strict';
import {segmentsToVtt} from '../segments-vtt.ts';
import {badgeRaster,hasText,confirmedName,matchBadge,prioritizeSpeakers,agreedName,badgeName,badgeDetector,sameBadge,sampleWindows,assignLights} from '../src/lib/meeting-lights.ts';
import {meetingFromSegments,readMeeting,speakerStats,transcriptText,reportContent} from '../src/lib/meeting.ts';

const scan=badgeDetector(320,180,'blue');
function frame(tags) {
  const pixels=new Uint8ClampedArray(320*180*4);
  for(const [x,y,kind] of tags)for(let v=0;v<16;v++)for(let u=0;u<68;u++) {
    const ink=v>3&&v<12&&u>3&&u<64&&(kind==='A'?u%10<3:kind==='B'?v%4<2:false);
    pixels.set(ink?[245,245,245,255]:[90,94,167,255],((y+v)*320+x+u)*4);
  }
  return pixels;
}

test('highlight detection recognises moving labels, separates similar sizes and ignores a solid block',()=>{
  const [first]=scan(frame([[12,16,'A']]));
  const pair=scan(frame([[32,55,'A'],[194,129,'B']]));
  assert.equal(pair.length,2);
  assert.ok(sameBadge(first,pair[0]));
  assert.ok(!sameBadge(first,pair[1]));
  assert.equal(scan(frame([[45,90,'blank']])).length,0);
  assert.equal(badgeDetector(320,180,'green')(frame([[15,15,'A']])).length,0);
  assert.equal(scan(frame([])).length,0);
});
const report=meetingFromSegments('会議',[
  {start:1,end:4,text:'本文A',speaker:'音声1'},
  {start:4,end:8,text:'本文B',speaker:'音声2',speakerIntervals:[
    {speaker:'音声2',start:4,end:6},{speaker:'音声3',start:6,end:8}]},
  {start:10,end:11,text:'本文C',speaker:'音声3'}]);
const names=new Map([[0,'会議室'],[1,'司会']]);
test('visual assignment only changes confident speech, retaining source order and all fallback intervals',()=>{
  const hits=[{start:1,end:3,id:0},{start:3,end:4,id:1},{start:4,end:6,id:1},{start:6,end:7,id:1},{start:7,end:8,id:0}];
  const {next,changes}=assignLights(report,hits,names);
  assert.deepEqual(changes.map(c=>c.index),[0,1]);
  assert.deepEqual(next.rows.map(row=>row.speaker),['会議室','司会 / 音声3','音声3']);
  assert.deepEqual(next.rows.map(r=>r.text),report.rows.map(r=>r.text));
  assert.equal(report.rows[1].intervals[0].speaker,'音声2');
  assert.deepEqual(speakerStats(next.rows).speakers.map(s=>s.seconds),[3,3,2]);
  assert.match(transcriptText(next),/会議室/);
  assert.equal(reportContent(next).speakers[0].name,'会議室');
  assert.deepEqual(readMeeting(JSON.stringify(next)),next);
  assert.equal(assignLights(report,hits,new Map()).changes.length,0);
  assert.equal(assignLights(report,hits,names,{start:1.5,end:5.8}).changes.length,0);
  assert.equal(assignLights(report,[],names).changes.length,0);
});
test('sampling respects the media boundary, skips gaps and avoids duplicate votes',()=>{
  const rows=[...report.rows,{...report.rows.at(-1),start:10.1,end:11}];
  const windows=sampleWindows(rows,2,10.25);
  assert.equal(windows.length,13);
  assert.deepEqual(windows[0],{start:2,end:2.5});
  assert.deepEqual(windows.at(-1),{start:10,end:10.25});
  assert.ok(windows.every((w,i)=>!i||windows[i-1].end<=w.start));
  assert.throws(()=>sampleWindows([{start:0,end:1e7}],0,1e7));
});

test('automatic badge names normalize Japanese lettering and reject uncertain or unsafe text',()=>{
  assert.equal(badgeName(' 第 一 会 議 室\n',88),'第一会議室');
  assert.equal(badgeName('第 2 会議室',90),'第2会議室');
  assert.equal(badgeName('Room  A',85),'Room A');
  assert.equal(badgeName('司会',69),'');
  assert.equal(badgeName('会場',NaN),'');
  for(const value of ['','123','A / B','A\nB','<span>','A'.repeat(101)])assert.equal(badgeName(value,98),'');
});

test('a single plausible misread cannot override the acoustic speaker',()=>{
  assert.equal(agreedName(['別名','会議室','会議室']),'会議室');
  assert.equal(agreedName(['','会議室','']),'');
  assert.equal(agreedName(['甲','乙','丙']),'');
});

test('preflight works before subtitles exist and feeds partial VTT and final report without altering audio data',()=>{
  const range={start:0,end:8};
  const windows=sampleWindows([range],0,8);
  assert.equal(windows.length,16);
  const prior={range,labels:[{id:1,name:'本会場'},{id:2,name:'司会'}],lights:[
    {start:0,end:3,id:1},{start:4,end:6,id:2},{start:6,end:7,id:1}
  ]};
  const raw=[
    {id:8,start:0,end:4,text:'開始',words:[{start:1,end:2,word:'開始'}]},
    {id:9,start:4,end:8,text:'続き',speaker:'音声',speakerIntervals:[
      {speaker:'音声',start:4,end:6,confidence:0.8},{speaker:'音声2',start:6,end:8}
    ]},
    {id:10,start:8,end:9,text:'終了',speaker:'音声3'}
  ];
  const partial=prioritizeSpeakers(raw.slice(0,1),prior);
  assert.match(segmentsToVtt(partial),/<v 本会場>/);
  const final=prioritizeSpeakers(raw,JSON.parse(JSON.stringify(prior)));
  assert.deepEqual(final[0],partial[0]);
  assert.equal(final[0].words,raw[0].words);
  assert.equal(final[1].speakerIntervals[0].confidence,0.8);
  assert.equal(final[2],raw[2]);
  assert.deepEqual(meetingFromSegments('試験',final).rows.map(r=>r.speaker),['本会場','司会 / 音声2','音声3']);
  assert.equal(prioritizeSpeakers(raw,null),raw);
  assert.equal(raw[0].speaker,undefined);
  assert.equal(raw[1].speakerIntervals[0].speaker,'音声');
});

test('preflight respects range edges, unknown labels and the 60 percent threshold',()=>{
  const rows=[{id:1,start:1,end:6,text:'字幕',speaker:'声'}];
  const prior={labels:[{id:0,name:'司会'}],lights:[{id:0,start:1,end:4}],range:{start:1,end:6}};
  assert.equal(prioritizeSpeakers(rows,prior)[0].speaker,'司会');
  for(const change of [{range:{start:1,end:5}},{labels:[]},{lights:[{id:0,start:1,end:3.99}]}])
    assert.equal(prioritizeSpeakers(rows,{...prior,...change})[0],rows[0]);
});

test('ambiguous shapes and conflicting independent name readings keep the acoustic speaker',()=>{
 const [badge]=scan(frame([[12,16,'A']]));
 assert.equal(matchBadge([{badge}],badge),0);
 assert.equal(matchBadge([{badge},{badge}],badge),'ambiguous');
 assert.equal(confirmedName(['甲','甲','乙']),'');
 assert.equal(confirmedName(['甲','甲','']),'甲');
 assert.equal(confirmedName(['甲']),'');
});

test('coloured borders do not count as lettering and normalized OCR frames have white margins',()=>{
  assert.equal(hasText({w:120,h:32,white:90,inner:12}),false);
  const {data,width,height}=badgeRaster(new Uint8ClampedArray(4*20*10).fill(255),20,10,40);
  assert.deepEqual([width,height],[112,72]);
  assert.equal(data[0],255);
  assert.equal(data[(width*16+16)*4],0);
});
