import {useState} from 'react';
import {Modal} from './components/editor-ui';
import type {Report} from './src/lib/meeting';
import {reviewTurn} from './src/lib/meeting-review';
import {meetingSpeakers} from './src/lib/meeting-speakers';
import {formatTime} from './src/lib/vtt';

export function TurnSpeakerDialog({report,index,close,save}:{
  report:Report;index:number;close:()=>void;save:(next:Report)=>void;
}) {
  const row=report.rows[index];
  const multiple=row.intervals.length>1;
  const [target,setTarget]=useState(multiple?0:-1);
  const [name,setName]=useState(multiple?row.intervals[0].speaker:row.speaker);
  const [error,setError]=useState('');
  const stamp=(s:number)=>formatTime(Math.round(s*1000),true);
  function apply(){
    try {save(reviewTurn(report,index,{name,interval:target<0?undefined:target}));}
    catch(e){setError((e as Error).message);}
  }
  return <Modal title="この発言の話者を訂正" onClose={close} footer={<>
    <button onClick={close}>キャンセル</button>
    <button className="meeting-generate" disabled={!name.trim()} onClick={apply}>訂正して確認済みにする</button>
  </>}>
    <div className="turn-edit">
      <strong>{stamp(row.start)} ～ {stamp(row.end)}</strong>
      <p>{row.text}</p>
      {multiple&&<label>訂正する区間
        <select value={target} onChange={e=>{
          const i=Number(e.target.value);
          setTarget(i);setName(i<0?'':row.intervals[i].speaker);
        }}>
          {row.intervals.map((s,i)=><option value={i} key={i}>{stamp(s.start)} ～ {stamp(s.end)}　{s.speaker}</option>)}
          <option value={-1}>この発言の全区間</option>
        </select>
      </label>}
      <label>話者名<input value={name} maxLength={100} onChange={e=>setName(e.target.value)}/></label>
      <div>{[...meetingSpeakers(report).keys()].map(s=><button key={s} aria-pressed={name===s} onClick={()=>setName(s)}>{s}</button>)}</div>
      {error&&<p role="alert">{error}</p>}
    </div>
  </Modal>;
}
