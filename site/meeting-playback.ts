import {everyone,speakerGain,soloPosition,scheduleGain,toggleSpeaker,type Selection,type Speakers} from './src/lib/meeting-audio';
import {useEffect,useLayoutEffect,useMemo,useRef,useState,type RefObject} from 'react';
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

type Output={context:AudioContext;gain:GainNode};

export function useSpeakerAudio(player:RefObject<HTMLVideoElement|null>,speakers:Speakers) {
  const output=useRef<Output|null>(null);
  const [filter,setFilter]=useState({speakers,selection:everyone});
  const [error,setError]=useState('');
  // Name changes, merges and undo replace the timeline. Never mute a stale identity.
  const selection=filter.speakers===speakers?filter.selection:everyone;
  const changes=useMemo(()=>speakerGain(speakers,selection),[speakers,selection]);
  function select(next:Selection) {
    const video=player.current;
    if(!video)return;
    setError('');
    if(!output.current) {
      let context:AudioContext|undefined;
      try {
        context=new AudioContext();
        const gain=context.createGain();
        gain.connect(context.destination);
        context.createMediaElementSource(video).connect(gain);
        output.current={context,gain};
      } catch {
        void context?.close();
        setError('この環境では話者別の音声再生を利用できません。');
        return;
      }
    }
    const {context}=output.current;
    if(context.state!=='running')void context.resume().catch(()=>setError('音声を再開できませんでした。'));
    setFilter({speakers,selection:next});
  }
  useLayoutEffect(()=>{
    const video=player.current;
    const graph=output.current;
    if(!video||!graph)return;
    const {context,gain}=graph;
    let timer:number|undefined;
    const sync=()=>{
      window.clearTimeout(timer);
      const playing=!video.paused&&!video.seeking&&!video.ended&&video.readyState>=2;
      const now=video.currentTime;
      scheduleGain(gain.gain,changes,context.currentTime,now,playing?video.playbackRate:0);
      if(!playing||selection.solo===null||video.playbackRate<=0)return;
      const step=soloPosition(changes,now);
      if(step.action==='pause'||(step.action==='seek'&&step.start>=video.duration)) {
        video.pause();
      } else if(step.action==='seek') {
        // Seek only while playing; a paused scrub must stay at the chosen time.
        video.currentTime=step.start;
      } else if(step.end!==undefined) {
        timer=window.setTimeout(sync,Math.max(12,(step.end-now)*1000/video.playbackRate));
      }
    };
    sync();
    if(selection===everyone)return;
    const events=['play','playing','pause','waiting','seeking','seeked','ratechange','timeupdate','ended'];
    events.forEach(event=>video.addEventListener(event,sync));
    return ()=>{
      window.clearTimeout(timer);
      events.forEach(event=>video.removeEventListener(event,sync));
    };
  },[changes,player,selection]);
  useEffect(()=>()=>{
    const graph=output.current;
    output.current=null;
    if(graph)void graph.context.close();
  },[]);
  return {selection,error,reset:()=>select(everyone),
    toggle:(name:string,mode:'solo'|'mute')=>select(toggleSpeaker(selection,name,mode))};
}
