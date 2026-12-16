import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import {pipeline} from 'node:stream/promises';

// Only fixed files selected on local startup can be read. No paths come from the browser.
export async function serveMeeting(req, res, pathname, report, media) {
  const isReport = pathname === '/meeting/report';
  if (req.method !== 'GET' || !report || !media || (!isReport && pathname !== '/meeting/media') ||
      (isReport ? req.headers['x-tc-meeting'] !== '1' : req.headers['sec-fetch-site'] !== 'same-origin')) {
    res.writeHead(404).end();
    return;
  }
  try {
    const file = isReport ? report : media;
    const {size} = await stat(file);
    const headers = {
      'Content-Type': isReport ? 'application/json; charset=utf-8' : 'video/mp4',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Accept-Ranges': 'bytes'
    };
    const range = req.headers.range;
    const match = range && /^bytes=(\d+)-(\d*)$/.exec(range);
    const start = match ? Number(match[1]) : 0;
    const end = match?.[2] ? Math.min(size-1, Number(match[2])) : size-1;
    if ((range && !match) || start > end || start >= size) {
      res.writeHead(416, {'Content-Range': 'bytes */'+size}).end();
      return;
    }
    if (match) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    res.writeHead(match ? 206 : 200, {...headers, 'Content-Length': end-start+1});
    await pipeline(createReadStream(file,{start,end}),res);
  } catch {
    if (!res.headersSent) res.writeHead(404).end();
    else res.destroy();
  }
}
