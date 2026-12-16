import {serveMeeting} from './serve-meeting.mjs';
import {createServer} from 'node:http';
import http from 'node:http';
import https from 'node:https';
import {readFile,stat} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {connectSpeech,serverUrl,ConnectionError,networkConnectionError} from './speech-connection.mjs';
import {createCodexCleanup} from './codex-cleanup.mjs';
import {createSpeakerSeparation} from './speaker-separation.mjs';
const allowed=/^\/(?:api\/(?:health|jobs(?:\/[a-fA-F0-9]{32}(?:\/(?:segments|cancel|delete))?)?)|v1\/models)$/;
export const localPeer=address=>['127.0.0.1','::1','::ffff:127.0.0.1'].includes(address);
export function lanPeer(address){const ip=String(address).replace(/^::ffff:/,'');return localPeer(ip)||/^10\./.test(ip)||/^192\.168\./.test(ip)||/^172\.(?:1[6-9]|2\d|3[01])\./.test(ip);}
export function createWebServer({directory=fileURLToPath(new URL('../dist-web/',import.meta.url)),assets,speechUrl='http://127.0.0.1:8769',speechToken='',launcherInfo,codexWorkDir,codexEnv,codexCleanup,network,management=false}={}){
 const root=resolve(directory),initial=serverUrl(speechUrl),sessions=new Map();
 const ai=codexCleanup??createCodexCleanup({workDir:codexWorkDir??resolve(root,'../runtime/codex-work'),env:codexEnv??process.env});
 const separation=createSpeakerSeparation();
 const json=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));};
 const fail=(res,error)=>json(res,error instanceof ConnectionError?error.status:502,{error:error instanceof ConnectionError?error.message:'接続操作に失敗しました。',code:error instanceof ConnectionError?error.code:'connection_failed'});
 const sessionFor=req=>{
  const id=req.headers['x-tc-client']??'legacy-default';
  if(typeof id!=='string'||id!=='legacy-default'&&!/^[a-zA-Z0-9-]{16,64}$/.test(id))throw new ConnectionError('接続セッションが不正です。',400);
  if(!sessions.has(id)){if(sessions.size>=256)sessions.delete(sessions.keys().next().value);sessions.set(id,{url:initial.href,key:speechToken,connection:null,pending:null,revision:0});}
  return sessions.get(id);
 };
 const handshake=async(session,refresh=false)=>{
  if(refresh&&session.connection){const previous=session.connection;session.key=previous.health.authMode==='bearer'&&previous.target.href===session.url?previous.headers.Authorization.slice(7):'';session.connection=null;}
  if(session.connection)return session.connection;
  if(!session.pending){const revision=session.revision;session.pending=connectSpeech(session.url,session.key).then(connection=>{if(revision!==session.revision)throw new ConnectionError('接続先が変更されました。再接続してください。',409);session.connection=connection;session.key='';return connection;}).finally(()=>{if(revision===session.revision)session.pending=null;});}
  return session.pending;
 };
 const handler=async(req,res)=>{
  const port=server.address()?.port,scheme=network?.tls?'https':'http';const hosts=[`127.0.0.1:${port}`,`localhost:${port}`,...(network?.hosts??[])];const host=req.headers.host??'';
  if(!hosts.includes(host)||network?.lan&&!lanPeer(req.socket.remoteAddress)||req.headers.origin&&req.headers.origin!==`${scheme}://${host}`){res.writeHead(403).end('接続元を確認してください。');return;}
  const url=new URL(req.url,`http://${host}`);
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Cache-Control','no-store');
  if(url.pathname.startsWith('/meeting/')){
   if(network?.lan||!localPeer(req.socket.remoteAddress)){res.writeHead(403).end();return;}
   const env=codexEnv??process.env;
   return serveMeeting(req,res,url.pathname,env.TC_MEETING_FILE,env.TC_MEETING_MEDIA);
  }
  if(await separation.handle(req,res))return;
  if(url.pathname.startsWith('/ai/')){
   try{
    const owner=req.headers['x-tc-client'];if(typeof owner!=='string'||!/^[a-f0-9-]{36}$/i.test(owner))throw Error('整理セッションを確認してください。');
    if(url.pathname==='/ai/status'&&req.method==='GET'){json(res,200,await ai.status());return;}
    if(req.method==='POST'&&!(req.headers['content-type']??'').startsWith('application/json'))throw Error('JSON形式で送信してください。');
    if(url.pathname==='/ai/jobs'&&req.method==='POST'){
     req.setEncoding('utf8');let body='',bytes=0;for await(const chunk of req){bytes+=Buffer.byteLength(chunk);if(bytes>8*1024*1024)throw Error('字幕が大きすぎます。');body+=chunk;}
     json(res,202,ai.start(owner,JSON.parse(body)));return;
    }
    const match=/^\/ai\/jobs\/([a-f0-9-]{36})(\/cancel)?$/.exec(url.pathname);
    if(match&&req.method==='GET'&&!match[2]){json(res,200,ai.get(match[1],owner));return;}
    if(match&&req.method==='POST'&&match[2]){req.resume();json(res,200,ai.cancel(match[1],owner));return;}
    json(res,404,{error:'整理操作が見つかりません。'});
   }catch(error){json(res,400,{error:String(error.message??error)});}return;
  }
  if(url.pathname==='/launcher'&&launcherInfo&&req.method==='GET'){json(res,200,{...launcherInfo,setupUrl:localPeer(req.socket.remoteAddress)?launcherInfo.setupUrl:undefined});return;}
  if(management&&(url.pathname==='/server/'||url.pathname.startsWith('/api/')||url.pathname.startsWith('/v1/')||/^\/(?:management(?:-model-(?:list|state))?\.(?:html|mjs|css)|model-guidance\.mjs|model-metadata\.json)$/.test(url.pathname))){
   if(url.pathname.startsWith('/api/admin/')||url.pathname.startsWith('/api/updates')&&req.method!=='GET'){json(res,403,{error:'内包サーバーの更新・停止はTranscriptCutter本体から行います。'});return;}
   const path=url.pathname==='/server/'?'/':url.pathname;
   const headers={host:initial.host};for(const name of ['content-type','content-length','x-local-token','range'])if(req.headers[name])headers[name]=req.headers[name];
   if(req.headers.origin)headers.origin=initial.origin;
   const upstream=http.request(new URL(path+url.search,initial),{method:req.method,headers},reply=>{
    if(reply.statusCode>=300&&reply.statusCode<400){reply.resume();json(res,502,{error:'管理画面の転送先を確認してください。'});return;}
    const responseHeaders={};for(const name of ['content-type','content-length','content-range','accept-ranges'])if(reply.headers[name])responseHeaders[name]=reply.headers[name];
    res.writeHead(reply.statusCode??502,responseHeaders);reply.pipe(res);
   });
   upstream.on('error',error=>{if(!res.headersSent)fail(res,networkConnectionError(error));else res.destroy();});
   req.on('aborted',()=>upstream.destroy());res.on('close',()=>{if(!res.writableEnded)upstream.destroy();});req.pipe(upstream);return;
  }
  if(url.pathname==='/connection'){
   try{
    const session=sessionFor(req);
    if(req.method==='GET'){json(res,200,{url:session.url,authMode:session.connection?.health.authMode??null,managementUrl:management&&session.url===initial.href?'/server/':undefined});return;}
    if(req.method!=='POST'){res.writeHead(405).end();return;}
    if(!(req.headers['content-type']??'').startsWith('application/json'))throw new ConnectionError('接続設定の形式が不正です。',400);
    let text='';for await(const chunk of req){text+=chunk;if(text.length>16384)throw new ConnectionError('接続設定が大きすぎます。',413);}
    session.revision++;session.url='';session.key='';session.connection=null;session.pending=null;
    let config;try{config=JSON.parse(text);}catch{throw new ConnectionError('接続設定の形式が不正です。',400);}
    const target=serverUrl(config.url);
    if(typeof config.key!=='string')throw new ConnectionError('接続キーの形式が不正です。',400);
    session.url=target.href;session.key=config.key;
    const connection=await handshake(session);json(res,200,{url:session.url,...connection.health});
   }catch(error){fail(res,error);}return;
  }
  if(url.pathname.startsWith('/speech/')){
   const path=url.pathname.slice(7);if(!allowed.test(path)||!['GET','POST','PATCH'].includes(req.method)||path.endsWith('/delete')&&req.method!=='POST'){res.writeHead(404).end();return;}
   let session,connection;try{session=sessionFor(req);connection=await handshake(session,path==='/api/health');}catch(error){fail(res,error);return;}
   if(path.endsWith('/delete')&&connection.health.capabilities?.jobDeletion!==true){fail(res,new ConnectionError('この接続先は履歴削除に未対応です。',409,'job_deletion_unsupported'));return;}
   if(path==='/api/health'){json(res,200,{...connection.health,url:session.url});return;}
   const target=connection.target;
   const headers={host:target.host,...connection.headers};for(const name of ['content-type','content-length'])if(req.headers[name])headers[name]=req.headers[name];
   const transport=target.protocol==='https:'?https:http;
   const upstream=transport.request(new URL(path+url.search,target),{method:req.method,headers},reply=>{
    if(reply.statusCode>=300&&reply.statusCode<400){reply.resume();fail(res,new ConnectionError('サーバーが別URLを返しました。接続先を確認してください。',502,'redirect_refused'));return;}
    if(reply.statusCode===401){reply.resume();if(session.connection===connection)session.connection=null;fail(res,connection.health.authMode==='bearer'?new ConnectionError('サーバー接続キーを確認し、接続設定から再接続してください。',401,'bearer_key_invalid'):new ConnectionError('LAN/このPCの一時操作トークンが無効になりました。「再接続」で取り直してください。接続キーの入力は不要です。',401,'operation_token_expired'));return;}
    res.writeHead(reply.statusCode??502,{'Content-Type':reply.headers['content-type']??'application/json',...(typeof reply.headers['retry-after']==='string'?{'Retry-After':reply.headers['retry-after']}:{})});reply.pipe(res);
   });
   upstream.on('error',error=>{if(!res.headersSent)fail(res,networkConnectionError(error));else res.destroy();});
   req.on('aborted',()=>upstream.destroy());res.on('close',()=>{if(!res.writableEnded)upstream.destroy();});req.pipe(upstream);return;
  }
  if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405).end();return;}
  try{
   const requested=decodeURIComponent(url.pathname);let path,body;
   if(assets){path=requested==='/'?'/index.html':requested;if(!assets.has(path))throw Error();body=assets.get(path);}
   else{path=resolve(root,'.'+requested);if(path!==root&&!path.startsWith(root+sep))throw Error();if((await stat(path)).isDirectory())path=resolve(path,'index.html');body=await readFile(path);}
   const type={'.html':'text/html; charset=utf-8','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.ico':'image/x-icon','.wasm':'application/wasm'}[extname(path)]??'application/octet-stream';
   res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' blob: 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' blob: https://cdn.jsdelivr.net https://huggingface.co https://*.huggingface.co https://*.hf.co https://raw.githubusercontent.com/snakers4/silero-vad/; worker-src 'self' blob:; object-src 'none'; frame-src 'none'; base-uri 'self'");
   res.writeHead(200,{'Content-Type':type});res.end(req.method==='HEAD'?undefined:body);
  }catch{res.writeHead(404).end('見つかりません。');}
 };
 const server=network?.tls?https.createServer({...network.tls,minVersion:'TLSv1.2'},handler):createServer(handler);
 server.once('close',()=>{ai.close();separation.close();});
 return server;
}
async function main(){
 const {startStandalone}=await import('./standalone-web.mjs');
 const server=await startStandalone({directory:fileURLToPath(new URL('../dist-web/',import.meta.url)),version:'0.1.1',args:['--no-open']});
 const close=()=>server.close(()=>process.exit(0));process.on('SIGTERM',close);process.on('SIGINT',close);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(error=>{console.error(error.message);process.exitCode=1;});
