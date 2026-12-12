/** Exercise actual browser streams, OPFS, locks and saved archives on loopback.
 * This harness does not claim to load the extension or test the downloads API. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright';

const source=process.env.MFGX_EXTENSION_DIR||path.resolve(import.meta.dirname,'..');
const scripts=['vendor/zipjs/zip-core.min.js','src/zip-stream.js'];
const blobs=new Map(await Promise.all(scripts.map(async name=>['/'+name,await fs.readFile(path.join(source,name))])));
const media=Buffer.from('verified original media fixture');
const temp=await fs.mkdtemp(path.join(process.env.MFGX_TEMP_ROOT||os.tmpdir(),'mfgx-opfs-'));
const server=http.createServer((req,res)=>{
 if(req.url==='/'){res.setHeader('Content-Type','text/html');return res.end(scripts.map(s=>`<script src="/${s}"></script>`).join(''));}
 if(blobs.has(req.url)){res.setHeader('Content-Type','text/javascript');return res.end(blobs.get(req.url));}
 if(req.url==='/media'){res.setHeader('Content-Length',media.length);return res.end(media);}
 if(req.url==='/chunked'){res.write(media.subarray(0,7));return res.end(media.subarray(7));}
 if(req.url==='/fragment'){res.writeHead(206,{'Content-Range':`bytes 0-2/${media.length}`});return res.end(media.subarray(0,3));}
 res.writeHead(404);res.end();
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try{
 browser=await chromium.launch(process.env.CHROMIUM?{executablePath:process.env.CHROMIUM}:{});
 const page=await browser.newPage({acceptDownloads:true});
 const url=`http://127.0.0.1:${server.address().port}/`;
 await page.route('**/*',route=>route.request().url().startsWith(url)?route.continue():route.abort());
 await page.goto(url);
 await page.evaluate(async()=>{
  const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('mediaforge-zip-v1',{create:true});
  const stale='11111111-1111-1111-1111-111111111111.zip',active='22222222-2222-2222-2222-222222222222.zip';
  await dir.getFileHandle(stale,{create:true});await dir.getFileHandle(active,{create:true});
  await new Promise(resolve=>{navigator.locks.request('mediaforge-zip-v1:'+active,()=>new Promise(release=>{window.releaseFixture=release;resolve();}));});
  const records=['/media','/chunked'];
  const batch={records,names:['first.bin','second.bin'],fetchRecord:(name,signal)=>fetch(name,{signal}),progress(){}};
  window.archiveFixture=MediaForgeZipStream.withArchive({...batch,consume:blob=>{
    const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='streamed.zip';document.body.append(a);
    window.saveFixture=()=>a.click();
    return new Promise(resolve=>{window.finishFixture=()=>{URL.revokeObjectURL(a.href);resolve();};});
  }});
 });
 await page.waitForFunction(()=>!!window.saveFixture);
 const downloadEvent=page.waitForEvent('download');
 await page.evaluate(()=>window.saveFixture());
 const download=await downloadEvent;
 const file=path.join(temp,'streamed.zip');
 await download.saveAs(file);
 assert.equal(await download.failure(),null);
 execFileSync('unzip',['-tqq',file]);
 assert.equal(execFileSync('unzip',['-Z1',file],{encoding:'utf8'}),'first.bin\nsecond.bin\n');
 for(const name of ['first.bin','second.bin'])assert.deepEqual(execFileSync('unzip',['-p',file,name]),media);
 const result=await page.evaluate(async()=>{
  window.finishFixture();
  const saved=await window.archiveFixture;
  const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('mediaforge-zip-v1');
  const retained=[];for await(const name of dir.keys())retained.push(name);
  window.releaseFixture();
  await navigator.locks.request('mediaforge-zip-v1:22222222-2222-2222-2222-222222222222.zip',()=>{});
  let rejected=false,consumed=false;
  try{await MediaForgeZipStream.withArchive({records:['/fragment'],names:['fragment.bin'],
    fetchRecord:(name,signal)=>fetch(name,{signal}),progress(){},consume(){consumed=true;}});}
  catch(error){rejected=/partial response/.test(String(error));}
  const remaining=[];for await(const name of dir.keys())remaining.push(name);
  return {saved,retained,rejected,consumed,remaining};
 });
 assert.deepEqual(result,{saved:true,retained:['22222222-2222-2222-2222-222222222222.zip'],rejected:true,consumed:false,remaining:[]});
 console.log('Chromium: private-file archive downloaded, original bytes and ZIP CRCs verified; partial blocked, active lock honored, orphan cleared.');
}finally{
 await browser?.close();
 server.closeAllConnections();
 await new Promise(resolve=>server.close(resolve));
 await fs.rm(temp,{recursive:true,force:true});
}
