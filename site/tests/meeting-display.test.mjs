import test from 'node:test';
import assert from 'node:assert/strict';
import {readMediaBlob,progressLabel} from '../src/lib/meeting-progress.ts';
import {meetingFromSegments,reportContent,meetingText,sourceSpeakers} from '../src/lib/meeting.ts';
import {meetingHtml} from '../src/lib/meeting-html.ts';

test('all summary sections include unique overlapping voices, excluding abutting turns',()=>{
  const r=meetingFromSegments('試験',[
    {start:0,end:2,speaker:'前',text:'準備'},
    {start:2,end:7,speaker:'合成',speakerIntervals:[{start:2,end:4,speaker:'甲'},{start:5,end:7,speaker:'乙'}],text:'本文'},
    {start:3,end:5,speaker:'甲 / A&B',text:'重なり'},
    {start:7,end:8,speaker:'後',text:'続き'}
  ]);
  const note={source:1,title:'記録',detail:'内容'};
  r.summary={notes:[note],tasks:[{...note,owner:'担当',due:'未定'}],custom:[note]};
  assert.equal(sourceSpeakers(r.rows)(1),'甲、A&B、乙');
  const view=reportContent(r);
  for(const s of view.sections)assert.equal(s.entries[0].voices,'甲、A&B、乙');
  assert.equal(meetingHtml(view).split('甲、A&amp;B、乙').length,4);
  assert.ok(meetingText(r).includes('00:00:02　甲、A&amp;B、乙'));
});
test('transfer progress counts bytes for known and unknown lengths and preserves type',async()=>{
  const signal=new AbortController().signal;
  for(const size of [null,4096]){
    const updates=[],headers={'content-type':'video/mp4'};
    if(size)headers['content-length']=String(size);
    const blob=await readMediaBlob(new Response(new Uint8Array(4096),{headers}),signal,p=>updates.push(p));
    assert.equal(blob.size,4096);
    assert.equal(blob.type,'video/mp4');
    assert.equal(updates[0].received,0);
    assert.equal(updates.at(-1).received,4096);
    assert.equal(progressLabel(updates.at(-1)).includes('100%'),!!size);
  }
  await assert.rejects(readMediaBlob(new Response('abc',{headers:{'content-length':'8'}}),signal,()=>{}),/完了/);
  await assert.rejects(readMediaBlob(new Response('data'),AbortSignal.abort(),()=>{}),{name:'AbortError'});
});
