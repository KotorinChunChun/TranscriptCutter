import test from 'node:test';
import assert from 'node:assert/strict';
import {meetingFromSegments,readMeeting,speakerStats} from '../src/lib/meeting.ts';
import {newEditing,readMeetingProject} from '../src/lib/meeting-project.ts';
import {pendingTurns,reviewTurn} from '../src/lib/meeting-review.ts';
import {prioritizeSpeakers,assignLights} from '../src/lib/meeting-lights.ts';

const range={start:0,end:6};
const raw=[{id:1,start:0,end:2,text:'確認',speaker:'A',speakerNeedsReview:true,speakerReviewReason:'候補が拮抗'},
  {id:2,start:2,end:4,text:'応答',speaker:'B',speakerNeedsReview:true,speakerCoverage:.25},
  {id:3,start:4,end:6,text:'合成',speaker:'A'}];
const restore=report=>readMeeting(JSON.stringify(report));
const project=report=>readMeetingProject({format:'tc-meeting-project-1',report,media:null,editing:newEditing(report)}).report;
test('review flags, reasons and confirmations survive both JSON paths, preserving old rows',()=>{
 const report=meetingFromSegments('試験',raw);
 assert.deepEqual(pendingTurns(report.rows).map(x=>x.row.speakerReviewReason),['候補が拮抗','話者の判定区間が短い']);
 const updated=reviewTurn(report,0);
 assert.equal(updated.rows[0].speakerReviewed,true);
 assert.equal(updated.rows[0].speakerNeedsReview,false);
 assert.equal(updated.rows[0].speakerReviewReason,'候補が拮抗');
 assert.equal(report.rows[0].speakerNeedsReview,true);
 assert.deepEqual(restore(updated),updated);
 assert.deepEqual(project(updated),updated);
 assert.deepEqual(pendingTurns(updated.rows).map(x=>x.index),[1]);
 assert.ok(!Object.hasOwn(updated.rows[2],'speakerNeedsReview'));
});
test('source review is consistent for shared subtitles and recognition, correction affects only one interval',()=>{
 const result={sources:[{tree:false,name:'会議室',voices:[{speaker:'A',start:0,end:1.5},{speaker:'B',start:1,end:2}]}],
   ambiguous:[{start:3,end:3.3}]};
 const base=raw.map(({id,start,end,text})=>({id,start,end,text}));
 const rows=prioritizeSpeakers(base,{range,result,labels:[],lights:[]});
 const report=restore(meetingFromSegments('試験',rows));
 const shared=assignLights(meetingFromSegments('試験',base),[],new Map(),range,result).next;
 assert.deepEqual(shared,report);
 assert.deepEqual(report.rows.map(r=>r.speakerReviewReason),['同時発話','名札の同時点灯','発言元別の音声判定なし']);
 const corrected=reviewTurn(report,0,{name:'C',interval:1});
 assert.equal(corrected.rows[0].speaker,'A / C');
 assert.equal(corrected.rows[0].intervals[0],report.rows[0].intervals[0]);
 assert.equal(corrected.rows[1],report.rows[1]);
 assert.equal(speakerStats(corrected.rows).speakers.find(s=>s.name==='C').seconds,1);
 assert.deepEqual(restore(corrected),corrected);
 assert.throws(()=>reviewTurn(report,1,{name:'A / B'}));
 assert.throws(()=>reviewTurn(report,1,{name:'A',interval:4}));
});

test('recognizer review remains actionable even when local voice recognition is confident',()=>{
 const result={sources:[{name:'A',tree:false,voices:[{start:0,end:2,speaker:'A'}]}],ambiguous:[]};
 const rows=prioritizeSpeakers(raw,{range,result,labels:[],lights:[]});
 assert.equal(rows[0].speakerNeedsReview,true);
 assert.equal(rows[0].speakerReviewReason,'候補が拮抗');
 assert.equal(rows[1].speakerReviewReason,'話者の判定区間が短い・発言元別の音声判定なし');
});
