import {mkdir,writeFile,cp} from 'node:fs/promises';
import {build} from 'esbuild';
await mkdir('dist-web',{recursive:true});
await build({entryPoints:['site/entry.tsx'],bundle:true,format:'esm',platform:'browser',target:'es2022',jsx:'automatic',tsconfig:'tsconfig.site.json',outfile:'dist-web/app.js',minify:true});
await build({entryPoints:['site/browser-whisper-worker.ts'],bundle:true,format:'esm',platform:'browser',target:'es2022',outfile:'dist-web/browser-whisper-worker.js',minify:true});
await build({entryPoints:['site/source-voice-worker.ts'],bundle:true,format:'esm',platform:'browser',target:'es2022',outfile:'dist-web/source-voice-worker.js',minify:true});
await build({entryPoints:['site/browser-haas-worker.ts'],bundle:true,format:'esm',platform:'browser',target:'es2022',outfile:'dist-web/browser-haas-worker.js',minify:true});
await cp('site/licenses/local-asr','dist-web/licenses/local-asr',{recursive:true});
await writeFile('dist-web/index.html','<!doctype html><html lang="ja"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>カット編集 - TranscriptCutter - v0.1.1</title><link rel="stylesheet" href="app.css"></head><body><div id="root"></div><script type="module" src="app.js"></script></body></html>');

// Same-origin OCR assets are loaded only when the scan finds a candidate.
await mkdir('dist-web/ocr',{recursive:true});
for(const file of ['worker.min.js','worker.min.js.LICENSE.txt'])
  await cp('node_modules/tesseract.js/dist/'+file,'dist-web/ocr/'+file);
const core='tesseract-core-lstm.wasm.js';
await cp('node_modules/tesseract.js-core/'+core,'dist-web/ocr/'+core);
for(const lang of ['jpn','eng']) {
  const data=lang+'.traineddata.gz';
  await cp('node_modules/@tesseract.js-data/'+lang+'/4.0.0_best_int/'+data,'dist-web/ocr/'+data);
}
await cp('node_modules/tesseract.js/LICENSE.md','dist-web/ocr/tesseract.js-LICENSE.txt');
await cp('node_modules/tesseract.js-core/LICENSE','dist-web/ocr/tesseract.js-core-LICENSE.txt');
await writeFile('dist-web/ocr/NOTICE.txt',[
  'Tesseract.js and Tesseract.js-core (Apache-2.0) https://github.com/naptha/tesseract.js',
  'Japanese and English Tesseract models (Apache-2.0) https://github.com/tesseract-ocr/tessdata_best',
  'Packaged by @tesseract.js-data/jpn and eng (MIT) https://github.com/naptha/tessdata'
].join('\n'));
