import test from 'node:test';
import assert from 'node:assert/strict';
import {chapterExcerpt,buildDocument,createEditorState,buildEditedCues,exportProjectJson,importProjectJson,exportCutJson,timelineCuts,getDeletedSpans} from '../src/lib/editor.ts';
import {resetHistory,pushHistory,undoHistory,redoHistory} from '../src/lib/editor-history.ts';
import {buildMediaCutPlan} from '../src/lib/media-plan.ts';
import {removedReviewCues} from '../src/lib/removed-review.ts';
import {bulkEdit} from '../src/lib/bulk-edit.ts';
import {chapterBoundaries,fitChapters,splitChapter,joinChapter,setExcluded,readChapters,trimRanges} from '../src/lib/chapters.ts';

const doc=buildDocument(['abc','def','ghi'].map((text,i)=>({id:String(i),start:i*4000+1000,end:i*4000+4000,text,speaker:null,sourceIds:[String(i)],sourceCount:1})));
const state=createEditorState();
const edited=s=>buildEditedCues(doc,s,{merge:false,timeline:'edited'});
const initial=fitChapters(undefined,14000);
const rows=splitChapter(splitChapter(initial,5000),9000);

test('keep a range removes both ends, including silence, in one reversible operation',()=>{
  const p=bulkEdit(doc,state,14000,'keep',{start:5000,end:9000});
  assert.equal(p.count,2);
  assert.equal(p.remaining,4000);
  assert.deepEqual(edited(p.next).map(c=>[c.text,c.start,c.end]),[['def',0,3000]]);
  const h=pushHistory(resetHistory(state),()=>p.next);
  assert.equal(undoHistory(h).present,state);
  assert.deepEqual(redoHistory(undoHistory(h)).present,p.next);
  assert.equal(bulkEdit(doc,p.next,14000,'before',{start:5000,end:5000}).added,0);
  assert.throws(()=>bulkEdit(doc,p.next,14000,'remove',{start:5000,end:9000}));
});
test('word offsets survive cuts on both sides and within a cue',()=>{
  const target={start:1800,end:3200,word:{cueId:'0',from:1,to:2}};
  for(const [action,expected] of [['before','bc'],['after','ab'],['remove','ac']]){
    const result=bulkEdit(doc,state,14000,action,target);
    assert.equal(edited(result.next).map(c=>c.text).join('').slice(0,2),expected);
  }
  assert.throws(()=>trimRanges('keep',{start:5,end:1},10000));
  assert.throws(()=>trimRanges('remove',{start:5,end:5},10000));
});
test('chapter exclusions are reversible without losing fine edits and survive project reload',()=>{
  const fine=bulkEdit(doc,state,14000,'remove',{start:5000,end:6000}).next;
  const s={...fine,chapters:setExcluded(rows,new Set([5000]),true)};
  const opts={sourceFile:'demo.vtt',mediaDurationMs:14000};
  const restored=importProjectJson(exportProjectJson(doc,s,opts)).state;
  assert.deepEqual(restored.chapters,s.chapters);
  assert.deepEqual(edited(restored).map(c=>c.text),['abc','ghi']);
  assert.equal(buildMediaCutPlan(timelineCuts(doc,s),14000).cutDurationMs,4000);
  assert.equal(JSON.parse(exportCutJson(doc,s,opts)).totalCutDurationMs,4000);
  assert.equal(removedReviewCues(doc,s,14000).map(c=>c.text).join(''),'def');
  assert.deepEqual(getDeletedSpans(doc,{...restored,chapters:setExcluded(rows,new Set([5000]),false)}),getDeletedSpans(doc,fine));
});
test('a chapter split inside a cue shares neither text nor half of a Unicode character',()=>{
  const cue={...doc.cues[0],text:'a😀b'};
  assert.equal(chapterExcerpt(cue,{start:0,end:3000}),'a😀');
  assert.equal(chapterExcerpt(cue,{start:3000,end:4500}),'b');
});

test('boundary operations protect the last kept chapter and avoid implicit cuts to new media',()=>{
  assert.throws(()=>splitChapter(rows,5000));
  assert.throws(()=>readChapters(rows,10000));
  assert.throws(()=>setExcluded(rows,new Set([0,5000,9000]),true));
  const s=setExcluded(rows,new Set([0,9000]),true);
  assert.equal(fitChapters(s,16000).at(-1).excluded,false);
  assert.throws(()=>joinChapter(s,1));
  assert.equal(joinChapter(rows,1).length,2);
  assert.deepEqual(edited({...state,chapters:s}).map(c=>c.text),['def']);
});

test('chapter boundaries exclude leading and trailing gaps and toggle without duplicate default names',()=>{
  const b=chapterBoundaries(initial,doc.cues);
  for(const at of [0,500,1000,12000,13000,14000])assert.equal(b.action(at),null);
  assert.throws(()=>b.toggle(500));
  for(const at of [4000,4500,5000]) {
    const pair=b.toggle(at),next=chapterBoundaries(pair,doc.cues);
    assert.deepEqual(next.blocks.map(block=>block.items.length),[1,2]);
    assert.equal(next.action(2000),null);
    assert.equal(next.action(at),'join');
    assert.deepEqual(next.toggle(at),initial);
  }
  assert.deepEqual(chapterBoundaries(rows,doc.cues).toggle(5000),splitChapter(initial,9000));
});
test('one-cue chapters can join at either edge but cannot be split or silently change exclusions',()=>{
  const b=chapterBoundaries(rows,doc.cues);
  for(const at of [500,1000,2000,4000,6500,10500])assert.equal(b.action(at),null);
  assert.equal(b.action(5000),'join');
  assert.equal(b.action(9000),'join');
  const excluded=setExcluded(rows,new Set([5000]),true);
  const guarded=chapterBoundaries(excluded,doc.cues);
  assert.equal(guarded.action(5000),null);
  assert.throws(()=>guarded.toggle(9000));
  assert.equal(fitChapters(rows,16000,doc.cues).length,3);
  assert.equal(fitChapters(rows,16000,doc.cues).at(-1).end,16000);
  assert.equal(fitChapters(setExcluded(rows,new Set([9000]),true),16000,doc.cues).at(-1).end,14000);
});
