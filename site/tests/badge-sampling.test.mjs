import test from 'node:test';
import assert from 'node:assert/strict';
import {badgeDetector,recordingWindows,sampleWindows} from '../src/lib/meeting-lights.ts';
import {sourceMatcher} from '../src/lib/source-voices.ts';

function frame(double) {
  const pixels=new Uint8ClampedArray(320*180*4);
  for(const x of double?[15,194]:[15]){
    for(let v=0;v<16;v++)for(let u=0;u<68;u++) {
      const ink=v>3&&v<12&&u>3&&u<64&&u%10<3;
      pixels.set(ink?[245,245,245,255]:[90,94,167,255],((20+v)*320+x+u)*4);
    }
  }
  return pixels;
}
const one=frame(false),two=frame(true);
const range={start:0,end:10};
const detect=badgeDetector(320,180,'blue');
const old=sampleWindows([range],0,10);
const fine=recordingWindows(range);
function scan(windows,start,end) {
  return windows.filter(w=>{
    const t=(w.start+w.end)/2;
    return detect(t>=start&&t<end?two:one).length>1;
  });
}
test('preflight sees a second tile from 4.8 to 5.2 even when adjacent coarse samples are identical',()=>{
  assert.equal(scan(old,4.8,5.2).length,0);
  const hit=scan(fine,4.8,5.2);
  assert.deepEqual(hit.map(w=>w.start),[4.8,4.9,5,5.1]);
  assert.equal(hit.at(-1).end,5.2);
  assert.equal(scan(fine,0,0).length,0);
  const match=sourceMatcher({sources:[],ambiguous:[{start:4.8,end:4.9}]},range);
  assert.equal(match({start:4,end:6},'A').speaker,'同時点灯・要確認');
});
test('100 ms sampling covers nonzero fractional ranges without duplicates or gaps',()=>{
  const w=recordingWindows({start:2.137,end:9.52});
  assert.equal(w[0].start,2.137);
  assert.equal(w.at(-1).end,9.52);
  assert.ok(w.every((s,i)=>s.end>s.start&&s.end-s.start<=.100001&&(!i||w[i-1].end===s.start)));
  assert.throws(()=>recordingWindows({start:0,end:1e7}));
});
test('short simultaneous lights at different offsets, time spent in pixel detection only',()=>{
  const events=Array.from({length:10},(_,i)=>({start:.1+i*.85,end:.1+i*.85+[.12,.2,.3,.4,.45][i%5]}));
  function measure(windows){
    const begin=performance.now(),found=new Set();
    let falseAlarms=0;
    for(const w of windows){
      const t=(w.start+w.end)/2;
      const event=events.find(e=>t>=e.start&&t<e.end);
      if(detect(event?two:one).length>1) {
        if(event)found.add(event);else falseAlarms++;
      }
    }
    return {ms:performance.now()-begin,found:found.size,falseAlarms};
  }
  for(const w of [old,fine])measure(w);
  for(const w of [old,fine]){
    const runs=Array.from({length:7},()=>measure(w)).sort((a,b)=>a.ms-b.ms);
    const result=runs[3];
    console.log(w.length,'frames',result.found,'/10',result.ms.toFixed(2),'ms');
    assert.equal(result.falseAlarms,0);
    if(w===fine)assert.equal(result.found,10);
    else assert.ok(result.found<10);
  }
});
