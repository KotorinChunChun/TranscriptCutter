import type {ReportContent} from './meeting';

const width=595, height=842, left=40, right=width-left, bottom=height-49;
const ink='#1b3336', teal='#0a6855', muted='#425f64';
type Page={image:Blob; text:string};
type Line={value:string;size:number;bold:boolean;color:string;step:number};

// Use the browser's own Japanese fonts without embedding or distributing a system font.
// Each marked line also carries its UTF-16 text for readers supporting PDF ActualText.
function hexText(s:string) {
  let hex='FEFF';
  for(let i=0;i<s.length;i++)hex+=s.charCodeAt(i).toString(16).padStart(4,'0');
  return hex;
}

function pdfFile(pages:Page[],scale:number) {
  const chunks:BlobPart[]=[], offsets=[0];
  let size=0;
  function put(value:string|Blob) {
    chunks.push(value);
    size+=typeof value==='string'?value.length:value.size; // all syntax and hex strings are ASCII
  }
  function obj(id:number,content:string,data?:Blob|string) {
    offsets[id]=size;
    put(id+' 0 obj\n<< '+content);
    if(data===undefined)put(' >>\n');
    else {
      put(' /Length '+(typeof data==='string'?data.length:data.size)+' >>\nstream\n');
      put(data);
      put('\nendstream\n');
    }
    put('endobj\n');
  }
  put('%PDF-1.7\n');
  obj(1,'/Type /Catalog /Pages 2 0 R /Lang (ja-JP)');
  obj(2,'/Type /Pages /Count '+pages.length+' /Kids ['+pages.map((_,i)=>(4+3*i)+' 0 R').join(' ')+']');
  obj(3,'/Type /Font /Subtype /Type1 /BaseFont /Helvetica');
  pages.forEach((page,i)=>{
    const id=4+3*i;
    obj(id,'/Type /Page /Parent 2 0 R /MediaBox [0 0 '+width+' '+height+'] /Resources << /XObject << /Im '+(id+1)+' 0 R >> /Font << /F 3 0 R >> >> /Contents '+(id+2)+' 0 R');
    obj(id+1,'/Type /XObject /Subtype /Image /Width '+width*scale+' /Height '+height*scale+' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode',page.image);
    obj(id+2,'','q '+width+' 0 0 '+height+' 0 0 cm /Im Do Q\n'+page.text);
  });
  const start=size;
  put('xref\n0 '+offsets.length+'\n0000000000 65535 f \n');
  for(const n of offsets.slice(1))put(String(n).padStart(10,'0')+' 00000 n \n');
  put('trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF\n');
  return new Blob(chunks,{type:'application/pdf'});
}

export async function meetingPdf(view:ReportContent):Promise<Blob> {
  await document.fonts.ready;
  const scale=3;
  const canvas=document.createElement('canvas');
  canvas.width=width*scale;canvas.height=height*scale;
  const ctx=canvas.getContext('2d',{alpha:false});
  if(!ctx)throw Error('PDFの描画を開始できませんでした。');
  const c=ctx;
  c.scale(scale,scale);
  const pages:Page[]=[];
  let y=0, text='';
  function font(size:number,bold:boolean) {
    c.font=(bold?'bold ':'')+size+'px "Yu Gothic","Meiryo",sans-serif';
  }
  function rect(x:number,top:number,w:number,h:number,color:string) {
    c.fillStyle=color;c.fillRect(x,top,w,h);
  }
  function draw(s:string,x:number,baseline:number,size:number,bold=false,color=ink) {
    font(size,bold); c.fillStyle=color;c.fillText(s,x,baseline);
    if(!s.trim())return;
    const stretch=(c.measureText(s).width/(size*.5)).toFixed(3);
    text+='/Span << /ActualText <'+hexText(s)+'> >> BDC BT /F '+size+' Tf 3 Tr '+stretch+' 0 0 1 '+x+' '+(height-baseline)+' Tm (x) Tj ET EMC\n';
  }
  function start() {
    text='';rect(0,0,width,height,'white');
    rect(left,29,4,14,teal);draw('会議レポート',left+11,40,11,true,teal);
    rect(left,52,right-left,0.8,'#b5d4ca');
    y=65;
  }
  async function finish() {
    rect(left,height-37,right-left,.7,'#b5d4ca');
    draw('会議レポート',left,height-20,9,false,muted);
    draw(String(pages.length+1).padStart(2,'0'),right-16,height-20,10,true,teal);
    const image=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(blob=>{
      if(blob?.type==='image/jpeg')resolve(blob);else reject(Error('PDFのページを作成できませんでした。'));
    },'image/jpeg',.95));
    pages.push({image,text});
  }
  async function room(h:number) {
    if(y+h>bottom&&y>65){await finish();start();}
  }
  function wrap(s:string,max:number,size=11,bold=false,color=ink,step=Math.ceil(size*1.64)):Line[] {
    font(size,bold);
    const lines:Line[]=[];
    const push=(value:string)=>lines.push({value,size,bold,color,step});
    for(const p of s.split(/\r\n?|\n/)){
      let line='';
      for(const ch of p) {
        if(line&&c.measureText(line+ch).width>max){
          if(/[、。）」』！？]/u.test(ch)&&line.length>1){
            const chars=Array.from(line),last=chars.pop()!;
            push(chars.join(''));line=last;
          }else {push(line);line='';}
        }
        line+=ch;
      }
      push(line);
    }
    return lines;
  }
  const length=(lines:Line[])=>lines.reduce((sum,l)=>sum+l.step,0);
  async function print(lines:Line[],x=left) {
    for(const [i,l] of lines.entries()) {
      await room(i===lines.length-2?l.step+lines[i+1].step:l.step);
      draw(l.value,x,y+l.size,l.size,l.bold,l.color);y+=l.step;
    }
  }
  async function heading(n:number,title:string,first=60) {
    await room(35+first);
    y+=10;
    draw(String(n).padStart(2,'0'),left,y+14,11,true,teal);
    draw(title,left+26,y+14,15,true,teal);
    y+=25;
  }

  start();
  await print(wrap(view.title,right-left,20,true,ink,29));
  await print(wrap(view.meta,right-left,10,false,muted,18));
  for(const [index,section] of view.sections.entries()) {
    const instruction=index===2&&view.instruction?wrap(view.instruction,right-left-10,10,false,muted):[];
    const entries=section.entries.map(entry=>({
      lines:[...wrap(entry.title,right-left-14,12,true),
        ...wrap(entry.time+'　'+entry.voices,right-left-14,10,false,'#255b86'),...wrap(entry.detail,right-left-14)]
    }));
    // Avoid an orphaned heading when the first item moves to the next page.
    const first=length(instruction)+(instruction.length?4:0)+(entries.length?length(entries[0].lines)+15:20);
    const keepTogether=first<=(bottom-65)/2;
    await heading(index+1,section.title,keepTogether?first:60);
    if(instruction.length) {
      await print(instruction,left+8);y+=4;
    }
    if(!entries.length)await print(wrap(section.empty,right-left,11,false,muted));
    for(const [item,entry] of entries.entries()) {
      const lines=entry.lines;
      const block=length(lines)+15;
      // Long notes flow across pages instead of leaving most of a page empty.
      await room(block<=(bottom-65)/2&&(item>0||keepTogether)?block:80);
      rect(left,y+4,3,12,index===1?'#c58731':teal);
      await print(lines,left+10);
      rect(left,y+4,right-left,.6,'#d8e5e2');y+=13;
    }
  }
  await heading(view.sections.length+1,'話者別の発言時間');
  for(const s of view.speakers) {
    const lines=wrap(s.name,175,11,true);
    await room(length(lines)+8<=bottom-100?length(lines)+8:36);
    rect(left+185,y+6,168,6,'#dfede9');
    rect(left+185,y+6,168*Number(s.percent)/100,6,teal);
    draw(s.duration,right-137,y+12,11);
    draw(s.percent+'%',right-47,y+12,11,true,teal);
    await print(lines);y+=6;
  }
  await print(wrap(view.legend,right-left,10,false,muted));
  await finish();
  return pdfFile(pages,scale);
}
