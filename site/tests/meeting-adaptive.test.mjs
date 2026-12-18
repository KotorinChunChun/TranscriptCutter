import test from 'node:test';
import assert from 'node:assert/strict';
import {adaptiveBadgeDetector,badgeDetector,confirmedName,readWithRetry,sampleSlot,sameBadge} from '../src/lib/meeting-lights.ts';
import {sourcePlans,sourceVoices} from '../src/lib/source-voices.ts';

test('OCR retries use distant frames, keep the original three first and stop on conflict',async()=>{
  const samples=[0];
  for(let count=1;count<50000;count++){
    const slot=sampleSlot(count);
    if(slot>=0)samples[slot+1]=count;
  }
  assert.equal(samples.length,11);
  assert.equal(new Set(samples).size,samples.length);
  assert.deepEqual(samples.slice(0,3),[0,1,32768]);
  assert.ok(samples.slice(3).every(n=>n>=5));
  const read=items=>readWithRetry(items,async name=>name);
  assert.deepEqual(await read(['甲','甲','乙','甲']),['甲','甲','乙']);
  assert.deepEqual(await read(['甲','甲','','乙']),['甲','甲','']);
  assert.equal(confirmedName(await read(['','','','乙','乙'])),'乙');
  assert.equal(confirmedName(await read(['甲','','','乙','甲'])),'');
  assert.equal(confirmedName(await read(['甲'])),'');
  await assert.rejects(readWithRetry([1],async()=>{throw Error('cancelled');}),/cancelled/);
});

function frame(count,tint='blue',alternate=false) {
  const pixels=new Uint8ClampedArray(320*180*4);
  for(const x of [11,191].slice(0,count))for(let v=0;v<16;v++)for(let u=0;u<68;u++){
    const ink=v>3&&v<12&&u>3&&u<64&&(alternate?v%4<2:u%10<3);
    pixels.set(ink?[245,245,245,255]:tint==='blue'?[90,94,167,255]:[32,175,45,255],((20+v)*320+x+u)*4);
  }
  return pixels;
}

test('detailed scans run at 2 Hz while stable and catch even a single extra 100 ms tile',()=>{
  for(const tint of ['blue','green']){
    const scan=adaptiveBadgeDetector(320,180,tint);
    let full=0;
    const one=frame(1,tint),two=frame(2,tint);
    for(let i=0;i<100;i++){
      const flash=i===13||i>=48&&i<52;
      assert.equal(scan(flash?two:one).length,flash?2:1);
      if(scan.detailed)full++;
    }
    assert.ok(full>=20&&full<32);
    const [first]=scan(one);
    const [changed]=scan(frame(1,tint,true));
    assert.ok(!sameBadge(first,changed));
    assert.equal(scan(frame(0)).length,0);
    assert.equal(scan(two).length,2);
    assert.throws(()=>scan(one.subarray(0,100)));
  }
});

test('sparse striped decorations without a coloured rim do not interrupt a room turn',()=>{
  const pixels=frame(2);
  for(let v=0;v<16;v++)for(let u=0;u<68;u++){
    if((v===0||v===15)&&u%4!==0||v>0&&v<15&&u%4===2&&v!==3)
      pixels.fill(0,((v+20)*320+191+u)*4,((v+20)*320+192+u)*4);
  }
  assert.equal(badgeDetector(320,180,'blue')(pixels).length,1);
});

test('only a supported dip in the same room voice can bridge a longer gap',()=>{
  function infer(score,other=0,length=28,name='会議室'){
    const [plan]=sourcePlans([{id:0,start:0,end:3}],new Map([[0,name]]));
    const data=new Float32Array(plan.samples/160*8);
    for(let k=0;k<280;k++){
      const inside=k>=100&&k<100+length;
      const i=(k+plan.pieces[0].offset/160)*8;
      data[i]=inside?score:.9;
      data[i+1]=inside?other:0;
    }
    return sourceVoices(plan,data).voices;
  }
  assert.equal(infer(.29).length,1);
  assert.equal(infer(.29,0,45).length,1);
  assert.equal(infer(.29,0,46).length,2);
  assert.equal(infer(.29,.25).length,2);
  assert.equal(infer(.29,.90).length,2);
  assert.equal(infer(0).length,2);
  assert.equal(infer(.29,0,28,'個人').length,2);
  assert.equal(infer(0,0,10,'個人').length,1);
});
