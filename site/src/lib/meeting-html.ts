import type {ReportContent} from './meeting';

function escape(s:string) {
  return s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    .replaceAll('"','&quot;').replaceAll("'","&#39;");
}

// Standalone HTML, including the print layout. Nothing is fetched when it is opened.
export function meetingHtml(view:ReportContent) {
  const title=escape(view.title);
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${title}　会議レポート</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#eff4f3;color:#20333a;font:16px/1.8 "Yu Gothic","Meiryo",sans-serif;overflow-wrap:anywhere}
main{max-width:900px;background:white;margin:32px auto;padding:clamp(20px,5vw,60px);border-top:6px solid #096754;box-shadow:0 8px 32px #1c4f4212}
header{border-bottom:1px solid #b6d4ca;padding-bottom:20px}header strong{letter-spacing:.14em;color:#08715d}
h1,h2,h3,p{margin:0}h1{font-size:clamp(23px,4vw,32px);margin:6px 0 12px;line-height:1.4}
header p,footer{color:#47615e;font-variant-numeric:tabular-nums}section{margin-top:30px}
h2{font-size:21px;line-height:1.5;margin-bottom:10px;color:#075744;display:flex;align-items:center;gap:12px;break-after:avoid}
h2 b{font-size:16px;color:#167667;letter-spacing:.06em}article{padding:14px 0;border-bottom:1px solid #dee9e6;break-inside:avoid}
h3{font-size:18px;line-height:1.6}article p,blockquote{white-space:pre-wrap;margin-top:6px}
.source{color:#276297;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.tasks article{border:0;border-left:4px solid #d79e43;background:#fff8ea;margin:10px 0;padding:12px 16px}
blockquote{margin:0;padding:8px 14px;background:#eef5f7;border-left:4px solid #97bdcb}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{padding:8px 6px;text-align:right;border-bottom:1px solid #dceae5}th{background:#edf5f1;color:#154f42}
th:first-child,td:first-child{text-align:left}td:nth-child(2){width:32%}tr{break-inside:avoid}
.track{display:block;height:9px;background:#e6efed;border-radius:4px;overflow:hidden}.track i{display:block;background:#18826b;height:100%}
footer{margin-top:12px}@media(max-width:600px){main{margin:0;padding:16px}td:nth-child(2),th:nth-child(2){display:none}time{float:none;display:block;margin:0}}
@page{size:A4;margin:16mm}@media print{body{background:white}main{margin:0;padding:0;box-shadow:none}*{print-color-adjust:exact}}
</style></head><body><main>
<header><strong>会議レポート</strong><h1>${title}</h1><p>${escape(view.meta)}</p></header>
<section><h2><b>01</b>話者別の発言時間</h2>
<table><thead><tr><th>話者</th><th></th><th>発言時間</th><th>比率</th></tr></thead>
<tbody>${view.speakers.map(s=>`<tr><td>${escape(s.name)}</td><td><span class="track"><i style="width:${s.percent}%"></i></span></td><td>${s.duration}</td><td>${s.percent}%</td></tr>`).join('')}</tbody></table>
<footer>${escape(view.legend)}</footer></section>
${view.sections.map((s,i)=>`<section class="${i===1?'tasks':'notes'}"><h2><b>0${i+2}</b>${s.title}</h2>
${i===2&&view.instruction?'<blockquote>'+escape(view.instruction)+'</blockquote>':''}
${s.entries.map(e=>`<article><div class="source"><time>${e.time}</time>　${escape(e.voices)}</div><h3>${escape(e.title)}</h3><p>${escape(e.detail)}</p></article>`).join('')||'<p>'+s.empty+'</p>'}
</section>`).join('')}</main></body></html>`;
}
