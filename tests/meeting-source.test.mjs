import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {createWebServer} from '../scripts/serve-web.mjs';

test('startup meeting is loopback-only and supports same-origin media seeking',async t=>{
  const file = fileURLToPath(new URL('../package.json',import.meta.url));
  for(const lan of [false,true]){
    const server = createWebServer({network:{lan},codexEnv:{TC_MEETING_FILE:file,TC_MEETING_MEDIA:file}});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>server.close());
    const base = 'http://127.0.0.1:'+server.address().port+'/meeting/';
    const report = await fetch(base+'report',{headers:{'X-TC-Meeting':'1'}});
    assert.equal(report.status,lan?403:200);
    if(lan) continue;
    assert.equal((await fetch(base+'report')).status,404);
    assert.equal((await fetch(base+'media')).status,404);
    const response=await fetch(base+'media',{headers:{'Sec-Fetch-Site':'same-origin','Range':'bytes=0-9'}});
    assert.equal(response.status,206);
    assert.equal((await response.arrayBuffer()).byteLength,10);
    assert.equal((await fetch(base+'media',{headers:{'Sec-Fetch-Site':'same-origin','Range':'bytes=99999999-'}})).status,416);
  }
});
