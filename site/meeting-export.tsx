import {useEffect,useRef,useState} from 'react';
import {ChevronDown,Download,FileText,FileCode2,FileDown,MessageSquareText,Subtitles} from 'lucide-react';
import {meetingVtt,meetingText,reportContent,transcriptText,type Report} from './src/lib/meeting';
import {meetingHtml} from './src/lib/meeting-html';
import {meetingPdf} from './src/lib/meeting-pdf';

export function download(name:string,data:string|Blob,type:string) {
  const href=URL.createObjectURL(typeof data==='string'?new Blob([data],{type}):data);
  const link=document.createElement('a');
  link.href=href;link.download=name;link.click();
  setTimeout(()=>URL.revokeObjectURL(href),60000);
}

const options=[
  ['レポートをMarkdownで出力',FileText],
  ['レポートをHTMLで出力',FileCode2],
  ['レポートをPDFで出力',FileDown],
  ['文字起こしをMarkdownで出力',MessageSquareText],
  ['文字起こしをVTTで出力',Subtitles],
  ['会議のみの再開用JSON',FileDown]
] as const;

export function ReportMenu({report,active,onError}:{report:Report;active:boolean;onError:(s:string)=>void}) {
  const [open,setOpen]=useState(false);
  const [busy,setBusy]=useState(false);
  const [right,setRight]=useState(0);
  function show(){
    const edge=trigger.current?.getBoundingClientRect().right??0;
    setRight(Math.min(0,edge-Math.min(innerWidth-12,320)));
    setOpen(true);
  }
  const root=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null);
  useEffect(()=>{if(!active)setOpen(false);},[active]);
  useEffect(()=>{
    if(!open)return;
    const outside=(e:PointerEvent)=>{if(!root.current?.contains(e.target as Node))setOpen(false);};
    window.addEventListener('pointerdown',outside);
    root.current?.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus();
    return ()=>window.removeEventListener('pointerdown',outside);
  },[open]);
  function close(){setOpen(false);trigger.current?.focus();}
  async function run(i:number) {
    close();onError('');
    try {
      const view=reportContent(report);
      const base=view.title.replace(/[\\/:*?"<>|]/g,'_')||'会議';
      const name=base+'-レポート';
      if(i===0)download(name+'.md',meetingText(report),'text/markdown;charset=utf-8');
      if(i===1)download(name+'.html',meetingHtml(view),'text/html;charset=utf-8');
      if(i===2){
        setBusy(true);
        download(name+'.pdf',await meetingPdf(view),'application/pdf');
      }
      if(i===5)download(base+'.meeting.json',JSON.stringify(report),'application/json');
      if(i===4)download(base+'-文字起こし.vtt',meetingVtt(report),'text/vtt;charset=utf-8');
      if(i===3)download(base+'-文字起こし.md',transcriptText(report),'text/markdown;charset=utf-8');
    } catch(e){onError(e instanceof Error?e.message:'出力できませんでした。');}
    finally {setBusy(false);}
  }
  return <div ref={root} className="meeting-export" onBlur={e=>{
    if(!e.currentTarget.contains(e.relatedTarget as Node|null))setOpen(false);
  }} onKeyDown={e=>{
    if(e.key==='Escape'&&open){e.preventDefault();close();return;}
    if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
    e.preventDefault();
    if(!open){show();return;}
    const items=Array.from(root.current!.querySelectorAll<HTMLButtonElement>('[role=menuitem]'));
    const at=items.indexOf(document.activeElement as HTMLButtonElement);
    items[e.key==='Home'?0:e.key==='End'?items.length-1:(at+(e.key==='ArrowUp'?-1:1)+items.length)%items.length].focus();
  }}>
    <button ref={trigger} aria-haspopup="menu" aria-expanded={open} disabled={busy} onClick={()=>open?close():show()}>
      <Download size={17}/>{busy?'PDF作成中…':'レポート'}<ChevronDown size={16}/>
    </button>
    {open&&<div role="menu" style={{right}} aria-label="レポート出力">
      {options.map(([label,Icon],i)=><div role="none" key={label}>
        {(i===3||i===5)&&<hr role="separator"/>}
        <button role="menuitem" tabIndex={-1} onClick={()=>void run(i)}><Icon size={18}/>{label}</button>
      </div>)}
    </div>}
  </div>;
}
