import {useEffect,useMemo,useState,type RefObject} from 'react';
import {findActiveTimedItems} from './src/lib/transcript-playback';
import {speakerIndex} from './src/lib/meeting-speakers';
import type {speakerStats} from './src/lib/meeting';

export function useSpeakingNames(player:RefObject<HTMLVideoElement|null>,url:string,active:boolean,
    speakers:ReturnType<typeof speakerStats>['speakers']) {
  const index=useMemo(()=>speakerIndex(speakers),[speakers]);
  const [names,setNames]=useState<ReadonlySet<string>>(()=>new Set());
  useEffect(()=>{
    const video=player.current;
    if(!video||!url||!active) {
      setNames(new Set());
      return;
    }
    const media=video;
    let current=new Set<string>();
    let frame=0;
    function clear() {
      cancelAnimationFrame(frame);
      frame=0;
      if(current.size) {
        current=new Set();
        setNames(current);
      }
    }
    function refresh() {
      if(media.paused||media.ended||media.seeking||media.readyState<2){clear();return;}
      const found=findActiveTimedItems(index,media.currentTime*1000);
      if(found.length!==current.size||found.some(r=>!current.has(r.speaker))) {
        current=new Set(found.map(r=>r.speaker));
        setNames(current);
      }
    }
    // At 4x, timeupdate alone can skip short turns. Only re-render when the active set changes.
    function update() {
      if(frame)refresh();
    }
    function tick() {
      refresh();
      if(frame)frame=requestAnimationFrame(tick);
    }
    function start() {
      if(!frame)frame=requestAnimationFrame(tick);
      refresh();
    }
    const stops=['pause','ended','waiting','seeking','emptied','error'];
    const starts=['playing','seeked'];
    stops.forEach(event=>video.addEventListener(event,clear));
    starts.forEach(event=>video.addEventListener(event,start));
    video.addEventListener('timeupdate',update);
    setNames(current);
    if(!video.paused)start();
    return ()=>{
      cancelAnimationFrame(frame);
      stops.forEach(event=>video.removeEventListener(event,clear));
      starts.forEach(event=>video.removeEventListener(event,start));
      video.removeEventListener('timeupdate',update);
    };
  },[player,url,active,index]);
  return names;
}
