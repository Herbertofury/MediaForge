'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {chromium} = require('playwright');

(async()=>{
 const parent=path.resolve(process.env.MFGX_TEMP_ROOT||require('node:os').tmpdir());
 const temp=await fs.mkdtemp(path.join(parent,'mfgx-mime-oracle-'));
 const html=Buffer.from('<!doctype html><title>Sign in</title><p>Log in to see this movie</p>');
 const json=Buffer.from('{"error":"expired"}');
 const problem=Buffer.from('<problem xmlns="urn:ietf:rfc:9457"><title>Expired</title></problem>');
 let server, context;
 try{
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=160x90:rate=30:duration=1',
    '-c:v','libx264','-threads','1','-pix_fmt','yuv420p','original.mp4'],{cwd:temp,timeout:15000});
  const mp4=await fs.readFile(path.join(temp,'original.mp4'));
  const hits=[];
  server=http.createServer((req,res)=>{
   hits.push(req.url);
   const mime={'/signed-out.mp4':'text/html','/error-json.mp4':'application/json',
    '/error-problem.mp4':'application/problem+xml','/actual.mp4':'video/mp4','/generic.mp4':'application/octet-stream'}[req.url];
   if(!mime)return res.writeHead(404).end();
   const bytes=mime==='text/html'?html:mime==='application/json'?json:mime==='application/problem+xml'?problem:mp4;
   res.writeHead(200,{'Content-Type':mime,'Content-Length':bytes.length,'Cache-Control':'no-store'}).end(bytes);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const extension=process.env.MFGX_EXTENSION_DIR||path.resolve(__dirname,'..');
  context=await chromium.launchPersistentContext(path.join(temp,'profile'),{channel:'chromium',headless:true,
    executablePath:process.env.CHROMIUM||undefined,ignoreDefaultArgs:['--disable-extensions'],acceptDownloads:true,
    downloadsPath:path.join(temp,'downloads'),args:['--disable-extensions-except='+extension,'--load-extension='+extension]});
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:18000});
  const panel=await context.newPage();
  await panel.goto(worker.url().split('/').slice(0,3).join('/')+'/sidepanel.html');
  const cdp=await context.newCDPSession(panel);
  await cdp.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:path.join(temp,'downloads')});
  const records=['signed-out.mp4','error-json.mp4','error-problem.mp4','actual.mp4','generic.mp4'].map(file=>({type:'video',url:base+'/'+file}));
  const call=(type,extra)=>panel.evaluate(payload=>chrome.runtime.sendMessage(payload),{type,...extra});
  assert.equal((await call('mfgx:trackSelectionBatch',{records})).ok,true);
  await panel.waitForFunction(()=>/2 saved.*3 non-media response/.test(document.querySelector('#downloadReceiptMessage')?.textContent),null,{timeout:12000});
  await panel.getByText('View download issues').click();
  await panel.getByText(/signed-out\.mp4: the browser saved a web page instead of media/).waitFor({timeout:8000});
  await panel.getByText(/error-json\.mp4: the browser saved a JSON document instead of media/).waitFor({timeout:8000});
  await panel.getByText(/error-problem\.mp4: the browser saved a problem document instead of media/).waitFor({timeout:8000});
  const beforeZip=await worker.evaluate(()=>chrome.downloads.search({state:'complete'}));
  const auth=beforeZip.find(item=>item.url.endsWith('/signed-out.mp4'));assert.equal(auth.mime,'text/html');
  async function material(item){
    for(let n=0;n<40;n++){
      try{return await fs.readFile(item.filename)}catch(e){if(e.code!=='ENOENT')throw e;}
      await new Promise(r=>setTimeout(r,50));
    }
    throw new Error('Missing completed '+path.basename(item.filename));
  }
  assert.deepEqual(await material(auth),html,'unexpected file is not deleted or changed');
  assert.deepEqual(await material(beforeZip.find(item=>item.url.endsWith('/error-json.mp4'))),json);
  assert.deepEqual(await material(beforeZip.find(item=>item.url.endsWith('/error-problem.mp4'))),problem);
  for(const name of ['actual.mp4','generic.mp4'])assert.deepEqual(await material(beforeZip.find(item=>item.url.endsWith('/'+name))),mp4);
  assert.deepEqual([...hits].sort(),['/actual.mp4','/error-json.mp4','/error-problem.mp4','/generic.mp4','/signed-out.mp4']);
  await panel.evaluate(()=>{
    window.__mimeZipEvents=[];
    chrome.runtime.onMessage.addListener(m=>{if(m.type==='mfgx:zipDone')window.__mimeZipEvents.push(m);});
  });
  for(const [i,label] of ['web page','JSON document','problem document'].entries()){
    const mixed=await call('mfgx:queueZip',{records:[records[i],records[3]],options:{pageTitle:'must-not-save'}});
    assert.equal(mixed.ok,true);
    await panel.waitForFunction(job=>window.__mimeZipEvents.some(e=>e.jobId===job&&e.ok===false),mixed.jobId,{timeout:15000});
    const refused=await panel.evaluate(job=>window.__mimeZipEvents.find(e=>e.jobId===job),mixed.jobId);
    assert.ok(refused.error.includes(label)&&refused.error.includes('No archive'),refused.error);
    assert.equal((await worker.evaluate(()=>chrome.downloads.search({}))).length,5);
  }
  const direct=await call('mfgx:queueZip',{records:records.slice(3),options:{pageTitle:'valid-mime-controls'}});
  assert.equal(direct.ok,true);
  await panel.waitForFunction(job=>window.__mimeZipEvents.some(e=>e.jobId===job&&e.ok===true),direct.jobId,{timeout:15000});
  const done=await panel.evaluate(job=>window.__mimeZipEvents.find(e=>e.jobId===job),direct.jobId);
  const saved=await worker.evaluate(async id=>(await chrome.downloads.search({id}))[0],done.downloadId);
  await material(saved);
  for(const name of ['actual.mp4','generic.mp4']){
    const copied=execFileSync('python',['-c',
      'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); sys.stdout.buffer.write(z.read(sys.argv[2]))',saved.filename,name]);
    assert.deepEqual(copied,mp4);
  }
  console.log('Media document responses: HTML, JSON and RFC 9457 problem responses are not counted as media or archived; original and generic video bytes remain exact.');
  console.log(JSON.stringify({separateReceipt:true,unexpectedFileLeftIntact:true,htmlRejectedFromZip:true,genuineAndGenericByteExact:true,zipMode:done.mode}));
 }finally{
  await context?.close();
  if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  assert.equal(path.dirname(await fs.realpath(temp)),await fs.realpath(parent));
  await fs.rm(temp,{recursive:true,force:true});
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
