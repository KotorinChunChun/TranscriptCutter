import {meetingFromVtt,readMeeting} from './meeting';

export function meetingFiles(previous:File[], input:File[]) {
  return [...new Set([...previous,...input.filter(f=>/\.(mp4|vtt|json)$/i.test(f.name))])];
}

export async function readMeetingFile(file:File) {
  if (file.size > 32*1024*1024) throw Error('字幕・会議データは32 MB以下で開いてください。');
  const text = await file.text();
  return /\.vtt$/i.test(file.name) ? meetingFromVtt(file.name,text) : readMeeting(text);
}

export async function checkMeetingVideo(file:File) {
  const video = document.createElement('video');
  const url = URL.createObjectURL(file);
  let timeout:number|undefined;
  try {
    await new Promise<void>((resolve,reject)=>{
      const fail = ()=>reject(Error('MP4動画を読み込めません。ファイルの内容を確認してください。'));
      timeout = window.setTimeout(fail,15000);
      video.onloadedmetadata = ()=>video.videoWidth>0 ? resolve() : fail();
      video.onerror = fail;
      video.preload = 'metadata';
      video.src = url;
    });
  } finally {
    window.clearTimeout(timeout);
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}
