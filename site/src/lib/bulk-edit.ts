import {addCut,getEffectiveCuts,normalizeCuts,textSpansForTime,type EditorDocument,type EditorState,type TextSpan} from './editor';
import {trimRanges,type Interval,type TrimAction} from './chapters';

export type Target = Interval & {word?:TextSpan};

export function bulkEdit(doc:EditorDocument,state:EditorState,duration:number,action:TrimAction,at:Target) {
  const ranges=trimRanges(action,at,duration);
  const next=ranges.reduce((s,r)=>{
    let spans=textSpansForTime(doc,r.start,r.end);
    // For a word selected by the user, use the exact UTF-16 offsets even if its time was estimated.
    const word=at.word;
    if (word) {
      const cue=doc.cueById.get(word.cueId)!;
      spans=spans.filter(span=>span.cueId!==word.cueId);
      const from=action==='before'?0:action==='after'?word.to:word.from;
      const to=action==='after'?cue.text.length:action==='before'?word.from:word.to;
      if (to>from) spans.push({cueId:word.cueId,from,to});
    }
    return addCut(s,{...r,kind:'manual',precision:'manual',text:'一括カット',
      sourceCueIds:spans.map(span=>span.cueId),spans});
  },state);
  return {next,ranges,...cutImpact(doc,state,next,duration,ranges)};
}

export function cutImpact(doc:EditorDocument,state:EditorState,next:EditorState,duration:number,ranges:Interval[]) {
  const removed=(s:EditorState)=>normalizeCuts(getEffectiveCuts(doc,s,duration),duration)
    .reduce((sum,r)=>sum+r.durationMs,0);
  const after=removed(next);
  if (after>=duration) throw Error('全区間が削除されます。残す範囲を指定してください。');
  const added=after-removed(state);
  const count=doc.cues.filter(c=>ranges.some(r=>c.start<r.end&&r.start<c.end)).length;
  return {added,count,remaining:duration-after};
}
