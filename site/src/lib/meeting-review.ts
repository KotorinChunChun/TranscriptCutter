import type {Report,Span,Utterance} from './meeting';

export type Review={speakerNeedsReview?:boolean;speakerReviewReason?:string;speakerReviewed?:boolean};

export function reviewFields(data:Record<string,unknown>):Review {
  const reason=typeof data.speakerReviewReason==='string'?data.speakerReviewReason.trim():'';
  const confirmed=data.speakerReviewed===true;
  const pending=!confirmed&&data.speakerNeedsReview===true;
  const fallback=typeof data.speakerCoverage==='number'&&data.speakerCoverage<.5?'話者の判定区間が短い':
    !data.speaker||data.speaker==='話者不明'?'話者不明':'話者の判定が不確実';
  return {
    ...(confirmed?{speakerReviewed:true}:{}),
    ...(confirmed||typeof data.speakerNeedsReview==='boolean'?{speakerNeedsReview:pending}:{}),
    ...(reason||pending?{speakerReviewReason:reason||fallback}:{})
  };
}

export function combineReview(raw:Record<string,unknown>,local:Review):Review {
  const previous=reviewFields(raw);
  if(!previous.speakerNeedsReview)return local;
  const reasons=new Set([previous.speakerReviewReason,local.speakerReviewReason].filter(Boolean));
  return {speakerNeedsReview:true,speakerReviewReason:[...reasons].join('・')};
}

export function localReview(intervals:Span[]) {
  const reasons=new Set<string>();
  if(!intervals.length)reasons.add('発言元別の音声判定なし');
  let latest:Span|undefined;
  for(const s of intervals) {
    if(s.speaker.endsWith('話者不明'))reasons.add('話者不明');
    if(s.speaker==='同時点灯・要確認')reasons.add('名札の同時点灯');
    if(latest&&s.start<latest.end&&s.speaker!==latest.speaker)reasons.add('同時発話');
    if(!latest||latest.end<s.end)latest=s;
  }
  return {speakerNeedsReview:!!reasons.size,...(reasons.size?{speakerReviewReason:[...reasons].join('・')}:{})};
}

export function reviewTurn(report:Report,index:number,correction?:{name:string;interval?:number}):Report {
  const row=report.rows[index];
  if(!row)throw Error('発言を確認してください。');
  let {speaker,intervals}=row;
  if(correction) {
    const name=correction.name.trim();
    if(!name||name.length>100||/\s\/\s|[\r\n\u0000-\u001f]/u.test(name))throw Error('話者名を確認してください。');
    const target=correction.interval;
    if(target!==undefined&&!intervals[target])throw Error('発言区間を確認してください。');
    intervals=intervals.map((s,i)=>target===undefined||i===target?{...s,speaker:name}:s);
    speaker=intervals.length?[...new Set(intervals.map(s=>s.speaker))].join(' / '):name;
  }
  const rows=report.rows.slice();
  rows[index]={...row,speaker,intervals,speakerNeedsReview:false,speakerReviewed:true};
  return {...report,rows};
}

export function pendingTurns(rows:readonly Utterance[]){
  return rows.flatMap((row,index)=>row.speakerNeedsReview?[{row,index}]:[]);
}
