import test from 'node:test';
import assert from 'node:assert/strict';
import {sourcePlans,copySource,collective,sourceVoices,voiceParts} from '../src/lib/source-voices.ts';
import {assignLights,prioritizeSpeakers} from '../src/lib/meeting-lights.ts';
import {meetingFromSegments,meetingVtt,meetingFromVtt,speakerStats} from '../src/lib/meeting.ts';
import {segmentsToVtt} from '../segments-vtt.ts';

const room='第2会議室（東）',person='参加者A';
const names=new Map([[1,room],[2,person],[3,room]]);
const lights=[{start:1,end:5,id:1},{start:4,end:7,id:2},{start:8,end:11,id:3}];
const range={start:0,end:12};
const labels=[...names].map(([id,name])=>({id,name}));
test('source assembly removes mixed windows, joins matching labels and is sample accurate across decode chunks',()=>{
 const [a,b]=sourcePlans(lights,names);
 assert.deepEqual(a.pieces.map(p=>[p.start,p.end]),[[1,4],[8,11]]);
 assert.deepEqual(b.pieces.map(p=>[p.start,p.end]),[[5,7]]);
 const pcm=new Float32Array(12*16000);
 pcm.fill(1,16000,64000);pcm.fill(9,64000,80000);pcm.fill(2,80000,112000);pcm.fill(3,128000,176000);
 for(const plan of [a,b]){
   const track=new Float32Array(plan.samples);
   copySource(plan,track,pcm.subarray(0,40000),0);
   copySource(plan,track,pcm.subarray(40000),2.5);
   assert.ok(!track.includes(9));
   assert.equal(track[0],0);
   assert.deepEqual([...new Set(track)],plan===a?[0,1,3]:[0,2]);
 }
});
function infer(plan,runs) {
 const data=new Float32Array(Math.floor(plan.samples/160)*8);
 for(const [piece,channel,from,to,score=.99] of runs){
  const offset=plan.pieces[piece].offset/160;
  for(let i=from;i<to;i++)data[(offset+i)*8+channel]=score;
 }
 return sourceVoices(plan,data);
}
const a=sourcePlans(lights,names)[0];
const local=infer(a,[[0,5,0,230],[0,2,160,300],[1,2,0,200]]);
const result={sources:[local],ambiguous:[{start:4,end:5}]};
test('room numbers follow first appearance and overlap survives restoration across a splice',()=>{
 assert.ok(collective(room)&&collective('設計部 '));
 assert.ok(!collective('部長')&&!collective(person));
 assert.deepEqual(local.voices.map(s=>[s.speaker,s.start,s.end]),[
 [room+'-話者1',1,3.3],[room+'-話者2',2.6,4],[room+'-話者2',8,10]]);
 assert.deepEqual(voiceParts('事業-本部-話者1'),{parent:'事業-本部',child:'話者1'});
 assert.equal(voiceParts('事業-本部'),null);
});
test('personal tiles remain flat unless a second independent voice is sustained',()=>{
 const plan=sourcePlans([{start:0,end:25,id:2}],names)[0];
 const base=[[0,0,0,700],[0,0,1200,1900]];
 for(const extra of [[[0,1,300,600]],[[0,1,800,900]],[[0,1,700,1200,.6]]]){
   const v=infer(plan,[...base,...extra]);
   assert.ok(!v.tree&&v.voices.every(s=>s.speaker===person));
 }
 assert.ok(!infer(plan,[[0,0,0,1200],[0,1,1200,2500]]).tree);
 const voices=infer(plan,[...base,[0,1,700,1200],[0,1,1900,2400]]);
 assert.ok(voices.tree&&voices.voices.some(v=>v.speaker===person+'-話者2'));
});
test('local voices override mixed audio, shared VTT follows them and simultaneous labels are flagged',()=>{
 const rows=[{id:1,text:'冒頭',start:1,end:2,speaker:'話者8'},{id:2,text:'重なり',start:2.6,end:3.2,speaker:'話者8'},
 {id:3,text:'複数点灯',start:4,end:5},{id:4,text:'次',start:8,end:10}];
 const out=prioritizeSpeakers(rows,{lights,labels,range,result});
 assert.equal(out[0].speaker,room+'-話者1');
 assert.equal(out[1].speakerIntervals.length,2);
 assert.equal(out[1].speakerNeedsReview,true);
 assert.equal(out[2].speaker,'同時点灯・要確認');
 assert.equal(out[3].speaker,room+'-話者2');
 assert.equal(rows[0].speaker,'話者8');
 const shared=assignLights(meetingFromSegments('会議',rows),lights,names,range,result).next;
 assert.deepEqual(shared.rows,meetingFromSegments('会議',out).rows);
 assert.equal(meetingVtt(shared),segmentsToVtt(out));
 assert.equal(meetingFromVtt('会議',meetingVtt(shared)).rows[0].speaker,room+'-話者1');
 assert.equal(speakerStats(shared.rows).speakers.length,3);
});

import {speakerTree,renameMeetingSpeakers} from '../src/lib/meeting-speakers.ts';
import {readMeeting} from '../src/lib/meeting.ts';
test('tree groups only numbered child names and retains a renamed child across JSON restore',()=>{
 const input=meetingFromSegments('会議',['会議室A-話者2','会議室A-話者1','営業部-話者1','個人-A']
   .map((speaker,i)=>({start:i,end:i+1,text:'メモ',speaker})));
 const group=r=>speakerTree(speakerStats(r.rows).speakers,r.speakerParents);
 const tree=group(input);
 assert.equal(tree.length,3);
 assert.equal(tree[0].seconds,2);
 assert.equal(tree[0].percent,50);
 assert.deepEqual(tree[0].members.map(m=>m.label),['話者1','話者2']);
 const renamed=renameMeetingSpeakers(input,new Set(['会議室A-話者1']),'進行役');
 const saved=readMeeting(JSON.stringify(renamed));
 assert.ok(group(saved).find(g=>g.parent==='会議室A').members.some(m=>m.label==='進行役'));
 assert.ok(!group(saved).find(g=>g.parent==='個人'));
});

test('short simultaneous lights and uncertain speech never inherit a global voice number',()=>{
 const input=[{id:1,start:4.1,end:4.16,text:'短い発言',speaker:'話者8'},
   {id:2,start:8,end:9,text:'不確実',speaker:'話者8'},
   {id:3,start:15,end:16,text:'範囲外',speaker:'既存'}];
 const prior={lights,labels,range,result:{sources:[{...local,voices:[]}],ambiguous:[{start:9,end:10},{start:4,end:5}]}};
 const rows=prioritizeSpeakers(input,prior);
 assert.deepEqual(rows.map(r=>r.speaker),['同時点灯・要確認',room+'-話者不明','既存']);
 assert.equal(rows[1].speakerNeedsReview,true);
 assert.equal(rows[2],input[2]);
});
