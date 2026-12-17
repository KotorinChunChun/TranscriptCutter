import test from 'node:test';
import assert from 'node:assert/strict';
import {everyone,toggleSpeaker,speakerGain,soloPosition,scheduleGain} from '../src/lib/meeting-audio.ts';

const speakers=[
  {name:'甲',ranges:[{start:0,end:4},{start:7,end:9}]},
  {name:'乙',ranges:[{start:2,end:5}]},
  {name:'丙',ranges:[{start:5,end:6}]}
];
const solo=toggleSpeaker(everyone,'甲','solo');
const mute=toggleSpeaker(everyone,'乙','mute');
function values(selection,positions) {
  const changes=speakerGain(speakers,selection);
  return positions.map(t=>changes.findLast(c=>c.time<=t).gain);
}
test('solo excludes gaps and overlaps and resumes at exact boundaries',()=>{
  assert.deepEqual(values(solo,[0,1.99,2,4,5.1,6,7,9]),[1,1,0,0,0,0,1,0]);
  assert.deepEqual(toggleSpeaker(solo,'甲','solo'),everyone);
  assert.deepEqual(values(toggleSpeaker(solo,'乙','solo'),[0,2,4,5]),[0,0,1,0]);
});
test('mute covers overlapping voices, joins adjacent muted turns and preserves gaps',()=>{
  const two=toggleSpeaker(mute,'丙','mute');
  assert.deepEqual(values(two,[0,2,4,5,6,8]),[1,0,0,0,1,1]);
  assert.deepEqual(values(toggleSpeaker(two,'乙','mute'),[2,5,6]),[1,0,1]);
  assert.deepEqual(toggleSpeaker(solo,'乙','mute'),mute);
  assert.deepEqual(toggleSpeaker(mute,'甲','solo'),solo);
  assert.deepEqual(values(everyone,[0,2,4,6,9]),[1,1,1,1,1]);
});
test('audio clock reschedules gain on seek, pause, rate change and reset',()=>{
  let calls=[];
  const param={cancelScheduledValues(t){calls=[t];},setValueAtTime(g,t){calls.push([g,t]);}};
  const changes=speakerGain(speakers,solo);
  scheduleGain(param,changes,10,1,4);
  assert.deepEqual(calls,[10,[1,10],[0,10.25],[1,11.5],[0,12]]);
  scheduleGain(param,changes,11,2,0);
  assert.deepEqual(calls,[11,[0,11]]);
  scheduleGain(param,changes,12,7,1);
  assert.deepEqual(calls,[12,[1,12],[0,14]]);
  scheduleGain(param,speakerGain(speakers,everyone),13,5,2);
  assert.deepEqual(calls,[13,[1,13]]);
});

test('solo jumps over silence and other voices, respects overlap and stops at the final end',()=>{
 const changes=speakerGain(speakers,solo);
 assert.deepEqual(soloPosition(changes,1),{action:'play',end:2});
 for(const pos of [2,3,4,6.99])assert.deepEqual(soloPosition(changes,pos),{action:'seek',start:7});
 assert.deepEqual(soloPosition(changes,7),{action:'play',end:9});
 assert.deepEqual(soloPosition(changes,9),{action:'pause'});
 const joined=speakerGain([{name:'甲',ranges:[{start:1,end:2},{start:2,end:3}]}],solo);
 assert.deepEqual(soloPosition(joined,0),{action:'seek',start:1});
 assert.deepEqual(soloPosition(joined,2),{action:'play',end:3});
 assert.deepEqual(soloPosition(speakerGain([],solo),1),{action:'pause'});
});
