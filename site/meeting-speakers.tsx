import {useMemo,useState,useEffect,useRef} from 'react';
import {Modal} from './components/editor-ui';
import {meetingSpeakers,renameMeetingSpeakers} from './src/lib/meeting-speakers';
import type {Report} from './src/lib/meeting';

export function SpeakerDialog({report,initialName,close,save}:{report:Report;initialName:string;close:()=>void;save:(next:Report)=>void}) {
  const names=useMemo(()=>meetingSpeakers(report),[report]);
  // The shared lane for unidentified compound voices has no individual name to preselect.
  const initial=names.has(initialName)?initialName:'';
  const [selected,setSelected]=useState(()=>new Set(initial?[initial]:[]));
  const [value,setValue]=useState(initial);
  const input=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    if(!initial)return;
    input.current?.focus();
    input.current?.select();
    input.current?.closest('.modal-body')?.querySelector('input:checked')?.scrollIntoView({block:'nearest'});
  },[initial]);
  const [error,setError]=useState('');
  const name=value.trim();
  const merging=selected.size>1 || (!!name&&names.has(name)&&!selected.has(name));
  const changed=[...selected].some(s=>s!==name);
  function toggle(s:string) {
    const next=new Set(selected);
    if(next.has(s))next.delete(s);else next.add(s);
    if(!next.size)setValue('');
    else if(!value||!selected.size||value===s&&!next.has(s))setValue([...next][0]);
    setSelected(next);
    setError('');
  }
  function apply() {
    try {save(renameMeetingSpeakers(report,selected,name));}
    catch(e){setError((e as Error).message);}
  }
  return <div className="meeting-names" onDrop={e=>{e.stopPropagation();e.preventDefault();}}>
    <Modal title="話者名の変更・統合" onClose={close} footer={<>
      <button onClick={close}>キャンセル</button>
      <button className="meeting-generate" disabled={!changed||!name} onClick={apply}>{merging?'統合する':'一括変更'}</button>
    </>}>
      <div className="meeting-name-list">
        {[...names].map(([s,n])=><label key={s}>
          <input type="checkbox" aria-label={s} checked={selected.has(s)} onChange={()=>toggle(s)}/>
          <strong>{s}</strong><span>{n}件</span>
        </label>)}
      </div>
      <label className="meeting-new-name">変更後の話者名
        <input ref={input} value={value} maxLength={100} onChange={e=>{setValue(e.target.value);setError('');}}/>
      </label>
      {name&&changed&&<p className="meeting-name-preview">{merging?'統合':'変更'}　{[...new Set([...selected,...(names.has(name)?[name]:[])])].join('、')} → <strong>{name}</strong></p>}
      {error&&<p role="alert">{error}</p>}
    </Modal>
  </div>;
}
