'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {chromium}=require('playwright');

(async()=>{
 const parent=await fs.realpath(process.env.MFGX_TEMP_ROOT||os.tmpdir());
 const temp=await fs.mkdtemp(path.join(parent,'mfgx-download-receipt-'));
 const extension=process.env.MFGX_EXTENSION_DIR || path.resolve(__dirname,'..');
 const exact=Buffer.from('verified media fixture bytes');
 let context,server,held=null,denied=0,missing=0,renewed=0,retryAvailable=false;
 try{
  server=http.createServer((req,res)=>{
   if(req.url==='/single')return res.writeHead(200,{'Content-Type':'text/html'}).end(
    '<title>Single download fixture</title><main><video preload="none" src="/single-ok.mp4"></video><video preload="none" src="/single-fail.mp4"></video><video preload="none" src="/single-stale.mp4"></video><video preload="none" src="/single-html.mp4"></video><video preload="none" src="/single-json.mp4"></video><video preload="none" src="/single-reopen.mp4"></video></main>');
   if(req.url==='/aged-media'||req.url==='/renewed-media'){
    const src=req.url==='/aged-media'?'<video preload="none" src="/gone-old.mp4"></video><video preload="none" src="/access-refused.mp4"></video>':'<video preload="none" src="/renewed-original.mp4"></video>';
    return res.writeHead(200,{'Content-Type':'text/html'}).end('<title>Expiring media fixture</title><main>'+src+'</main>');
   }
   if(req.url==='/gone-old.mp4'){missing++;return res.writeHead(404,{'Content-Type':'text/plain'}).end('not available');}
   if(req.url==='/access-refused.mp4'){denied++;return res.writeHead(403,{'Content-Type':'text/plain'}).end('no access');}
   if(req.url==='/renewed-original.mp4'){renewed++;return res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':exact.length}).end(exact);}
   if(req.url==='/single-html.mp4')return res.writeHead(200,{'Content-Type':'text/html; charset=UTF-8'}).end('<title>Media unavailable</title>');
   if(req.url==='/single-json.mp4')return res.writeHead(200,{'Content-Type':'application/json; charset=UTF-8'}).end('{"error":"expired"}');
   if(req.url==='/single-fail.mp4'&&retryAvailable)
    return res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':exact.length}).end(exact);
   if(req.url==='/never.mp4'||req.url==='/single-fail.mp4'||req.url==='/single-stale.mp4'||req.url==='/single-reopen.mp4'){
    held=res;
    res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':2048}).write('incomplete transfer');
    return;
   }
   if(req.url==='/saved.mp4'||req.url==='/single-ok.mp4')return res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':exact.length}).end(exact);
   res.writeHead(404).end();
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const source='http://127.0.0.1:'+server.address().port;
  context=await chromium.launchPersistentContext(path.join(temp,'profile'),{
   channel:'chromium',headless:true,executablePath:process.env.CHROMIUM||undefined,
   ignoreDefaultArgs:['--disable-extensions'],acceptDownloads:true,downloadsPath:path.join(temp,'downloads'),
   args:['--disable-extensions-except='+extension,'--load-extension='+extension]
  });
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:18000});
  const url=worker.url().split('/').slice(0,3).join('/')+'/sidepanel.html';
  const panel=await context.newPage();
  await panel.goto(url);
  const r=await panel.evaluate(async source=>chrome.runtime.sendMessage({
   type:'mfgx:trackSelectionBatch',
   records:['saved.mp4','never.mp4','saved.mp4'].map(name=>({url:source+'/'+name,type:'video'})),
   skipped:1,pageLocal:2
  }),source);
  assert.equal(r.ok,true,JSON.stringify(r));
  assert.equal(r.receipt.duplicate,1);
  assert.equal(r.receipt.items.length,2);
  const row=panel.locator('#downloadReceiptMessage');
  await panel.waitForFunction(pattern=>new RegExp(pattern).test(document.querySelector('#downloadReceiptMessage').textContent),'1 saved.*1 in progress.*2 page-local.*1 skipped.*1 duplicate',{timeout:12000});
  const [saved,pending]=r.receipt.items;
  assert.ok(held);
  const actual=await panel.evaluate(async id=>(await chrome.downloads.search({id}))[0],saved.id);
  assert.equal(actual.state,'complete');
  assert.deepEqual(await fs.readFile(actual.filename),exact);
  await panel.reload();
  await panel.waitForFunction(pattern=>new RegExp(pattern).test(document.querySelector('#downloadReceiptMessage').textContent),'1 saved.*1 in progress',{timeout:12000});
  await panel.evaluate(id=>chrome.downloads.cancel(id),pending.id);
  await panel.waitForFunction(pattern=>new RegExp(pattern).test(document.querySelector('#downloadReceiptMessage').textContent),'1 saved.*1 failed',{timeout:12000});
  await panel.getByText('View download issues').click();
  await panel.getByText(/never\.mp4: user canceled/).waitFor({timeout:12000});
  assert.doesNotMatch(await row.innerText(),/2 saved/);
  // Simulate the exact session snapshot left before the worker received its
  // next browser ID. Use the real saved file and verify no new download starts.
  await panel.evaluate(async id=>chrome.storage.session.set({
    mfgxDownloadBatchLast:{phase:'queueing',journal:1,settled:1,attempting:true,planned:3,
      skipped:0,pageLocal:0,duplicate:0,failedToStart:0,items:[]},
    mfgxDownloadBatchLastChunk0:[{id,name:'saved.mp4',state:'pending'}]
  }),saved.id);
  await panel.reload();
  await panel.waitForFunction(pattern=>new RegExp(pattern).test(document.querySelector('#downloadReceiptMessage').textContent),
    '1 saved.*1 start unconfirmed.*1 not attempted',{timeout:12000});
  const retained=await panel.evaluate(async()=>Object.keys(await chrome.storage.session.get(null)));
  assert.ok(!retained.includes('mfgxDownloadBatchLastChunk0'));
  assert.equal(await panel.evaluate(async()=> (await chrome.downloads.search({})).length),2);
  await panel.getByRole('button',{name:'Dismiss',exact:true}).click();
  await panel.reload();
  await panel.locator('#downloadReceipt').waitFor({state:'hidden',timeout:12000});
  const sourceTab=await context.newPage();
  await sourceTab.goto(source+'/single');
  await sourceTab.bringToFront();
  await panel.getByText('Single download fixture',{exact:true}).waitFor({timeout:12000});
  const single=panel.locator('#singleDownloadStatus');
  const button=name=>panel.locator('.media-card')
   .filter({has:panel.getByText(name,{exact:true})}).getByRole('button',{name:'Download',exact:true});
  await button('single-fail.mp4').click({timeout:12000});
  await panel.getByText(/single-fail\.mp4: Download started/).waitFor({timeout:12000});
  const [failed]=await panel.evaluate(url=>chrome.downloads.search({url}),source+'/single-fail.mp4');
  assert.ok(failed?.id);
  await panel.evaluate(id=>chrome.downloads.cancel(id),failed.id);
  await panel.getByText(/single-fail\.mp4: Download canceled.*retry/).waitFor({timeout:12000});
  const retry=panel.getByRole('button',{name:'Retry download',exact:true});
  await retry.waitFor({timeout:12000});
  const idsFor=url=>panel.evaluate(async url=>(await chrome.downloads.search({url})).map(item=>item.id),url);
  const failedUrl=source+'/single-fail.mp4';
  assert.deepEqual(await idsFor(failedUrl),[failed.id]);
  await retry.evaluate(node=>node.click());
  assert.deepEqual(await idsFor(failedUrl),[failed.id],'no retry from a synthetic click');
  assert.equal(await retry.isVisible(),true);
  retryAvailable=true;
  await retry.focus();
  await panel.keyboard.press('Enter');
  await panel.getByText(/single-fail\.mp4: Saved\./).waitFor({timeout:12000});
  const retried=await panel.evaluate(async url=>(await chrome.downloads.search({url,state:'complete'})),failedUrl);
  assert.equal(retried.length,1);
  assert.notEqual(retried[0].id,failed.id);
  assert.deepEqual(await fs.readFile(retried[0].filename),exact);
  await retry.waitFor({state:'hidden'});
  console.log('Direct download retry: one explicit keyboard retry of the canceled original saved its exact bytes.');

  await button('single-html.mp4').click({timeout:12000});
  await panel.waitForFunction(()=>!/Requesting download|Download started/.test(document.querySelector('#singleDownloadStatus').textContent),null,{timeout:12000});
  assert.match(await single.innerText(),/server returned a web page instead of media/i);
  assert.doesNotMatch(await single.innerText(),/Saved\./);
  const [unexpected]=await panel.evaluate(url=>chrome.downloads.search({url}),source+'/single-html.mp4');
  assert.equal(unexpected.state,'complete');
  assert.match(unexpected.mime,/text\/html/i);
  assert.equal(await fs.readFile(unexpected.filename,'utf8'),'<title>Media unavailable</title>');
  await button('single-json.mp4').click({timeout:12000});
  await panel.getByText(/single-json\.mp4: The server returned a JSON document instead of media/).waitFor({timeout:12000});
  const [unexpectedJson]=await panel.evaluate(url=>chrome.downloads.search({url}),source+'/single-json.mp4');
  assert.equal(unexpectedJson.state,'complete');
  assert.equal(await fs.readFile(unexpectedJson.filename,'utf8'),'{"error":"expired"}');
  await retry.waitFor({state:'hidden'});
  await panel.reload();
  await panel.getByText(/^Earlier download: The server returned a JSON document instead of media/).waitFor({timeout:12000});
  assert.equal(await retry.isVisible(),false);
  console.log('Direct media receipt: a successful browser save of JSON is reported as not media and never offers a retry.');
  await button('single-ok.mp4').click({timeout:12000});
  await panel.getByText(/single-ok\.mp4: Saved\./).waitFor({timeout:12000});
  const [completed]=await panel.evaluate(url=>chrome.downloads.search({url}),source+'/single-ok.mp4');
  assert.equal(completed.state,'complete');
  assert.deepEqual(await fs.readFile(completed.filename),exact);
  await panel.reload();
  await panel.getByText('Earlier download: Saved.',{exact:true}).waitFor({timeout:12000});
  const previous=await panel.evaluate(async()=> (await chrome.storage.session.get('mfgxDownloadSingleLast')).mfgxDownloadSingleLast);
  assert.deepEqual(Object.keys(previous).sort(),['expectedMedia','id','tabId']);
  assert.equal(previous.id,completed.id);
  assert.deepEqual(await idsFor(source+'/single-ok.mp4'),[completed.id]);
  const otherTab=await context.newPage();
  await otherTab.goto(source+'/aged-media');
  await otherTab.bringToFront();
  await panel.locator('#singleDownloadReceipt').waitFor({state:'hidden',timeout:12000});
  await panel.reload();
  await panel.getByText('Expiring media fixture',{exact:true}).waitFor({timeout:12000});
  assert.equal(await panel.locator('#singleDownloadReceipt').isVisible(),false);
  await otherTab.close();
  await sourceTab.bringToFront();
  await panel.getByText('Single download fixture',{exact:true}).waitFor({timeout:12000});
  await button('single-reopen.mp4').click({timeout:12000});
  await panel.getByText(/single-reopen\.mp4: Download started/).waitFor({timeout:12000});
  const resumedUrl=source+'/single-reopen.mp4';
  const [resumed]=await idsFor(resumedUrl);
  await panel.reload();
  await panel.getByText('Earlier download: Checking browser status.',{exact:true}).waitFor({timeout:12000});
  await panel.evaluate(id=>chrome.downloads.cancel(id),resumed);
  await panel.getByText(/^Earlier download: Download canceled/).waitFor({timeout:12000});
  assert.deepEqual(await idsFor(resumedUrl),[resumed],'opening the sidebar never replays a request');
  assert.equal(await retry.isVisible(),false);
  await panel.getByRole('button',{name:'Dismiss file status',exact:true}).click();
  await panel.waitForFunction(async()=>!(await chrome.storage.session.get('mfgxDownloadSingleLast')).mfgxDownloadSingleLast);
  await panel.reload();
  await panel.getByText('Single download fixture',{exact:true}).waitFor({timeout:12000});
  assert.equal(await panel.locator('#singleDownloadReceipt').isVisible(),false);
  console.log('Direct download reopening: existing complete and pending browser IDs were recovered for the source tab, cancellation did not replay, and dismissal persisted.');
  await button('single-stale.mp4').click({timeout:12000});
  await panel.getByText(/single-stale\.mp4: Download started/).waitFor({timeout:12000});
  const staleUrl=source+'/single-stale.mp4';
  const [stale]=await idsFor(staleUrl);
  await panel.evaluate(id=>chrome.downloads.cancel(id),stale);
  await retry.waitFor({timeout:12000});
  await sourceTab.reload();
  await sourceTab.bringToFront();
  await panel.getByText('Single download fixture',{exact:true}).waitFor({timeout:12000});
  await retry.waitFor({state:'hidden',timeout:12000});
  assert.deepEqual(await idsFor(staleUrl),[stale]);
  console.log('Direct download retry isolation: reloading the same URL revokes the old retry without another save.');
  await panel.getByRole('button',{name:'Dismiss file status'}).click();
  await single.waitFor({state:'hidden'});
  await sourceTab.goto(source+'/aged-media');
  await sourceTab.bringToFront();
  await panel.getByText('Expiring media fixture',{exact:true}).waitFor({timeout:12000});
  await button('access-refused.mp4').click({timeout:12000});
  await panel.getByText(/access-refused\.mp4: The site denied this download/).waitFor({timeout:12000});
  const [refused]=await panel.evaluate(url=>chrome.downloads.search({url}),source+'/access-refused.mp4');
  assert.equal(refused?.state,'interrupted');
  assert.equal(refused.error,'SERVER_FORBIDDEN');
  await retry.waitFor({state:'hidden'});
  await button('gone-old.mp4').click({timeout:12000});
  await panel.getByText(/gone-old\.mp4: The site could not deliver this file/).waitFor({timeout:12000});
  const [gone]=await panel.evaluate(url=>chrome.downloads.search({url}),source+'/gone-old.mp4');
  assert.equal(gone?.state,'interrupted');
  assert.equal(gone.error,'SERVER_BAD_CONTENT');
  await retry.waitFor({state:'hidden'});
  assert.ok(denied>=1&&missing>=1);
  assert.equal(renewed,0);
  const interruptedIds=await panel.evaluate(async()=> (await chrome.downloads.search({})).map(item=>item.id).sort());
  await sourceTab.goto(source+'/renewed-media');
  await sourceTab.bringToFront();
  await panel.getByText('renewed-original.mp4',{exact:true}).waitFor({timeout:12000});
  // Ordinary media discovery may probe a newly visible file's headers. A
  // browser download ID is the appropriate proof of a new save attempt.
  const afterDiscoveryIds=await panel.evaluate(async()=> (await chrome.downloads.search({})).map(item=>item.id).sort());
  assert.deepEqual(afterDiscoveryIds,interruptedIds,'Source refresh did not retry a download or save the new source automatically');
  await button('renewed-original.mp4').click({timeout:12000});
  await panel.getByText(/renewed-original\.mp4: Saved\./).waitFor({timeout:12000});
  const [fresh]=await panel.evaluate(url=>chrome.downloads.search({url}),source+'/renewed-original.mp4');
  assert.equal(fresh.state,'complete');
  assert.deepEqual(await fs.readFile(fresh.filename),exact);
  console.log('Direct download receipts: denied and unavailable URLs explain next steps; the explicit new source saved exact bytes.');
  await sourceTab.goto(source+'/single');
  await sourceTab.bringToFront();
  await panel.getByText('Single download fixture',{exact:true}).waitFor({timeout:12000});
  await panel.evaluate(()=>chrome.storage.local.set({saveAs:true}));
  await panel.reload();
  await panel.getByText('Single download fixture',{exact:true}).waitFor({timeout:12000});
  await worker.evaluate(id=>{
   globalThis.chosenSavePrompt=[];
   chrome.downloads.download=async options=>{globalThis.chosenSavePrompt.push(options.saveAs);return id;};
  },completed.id);
  await button('single-ok.mp4').click();
  for(let i=0;i<75&&!await worker.evaluate(()=>globalThis.chosenSavePrompt.length);i++)
   await new Promise(resolve=>setTimeout(resolve,40));
  assert.deepEqual(await worker.evaluate(()=>globalThis.chosenSavePrompt),[true]);
  console.log(JSON.stringify({singleSaved:true,singleUnexpectedDocumentVisible:true,singleCanceledVisible:true,normalDownloadHonorsSavePrompt:true,savedBytes:exact.length,failedAfterCancel:true,retainedAcrossReload:true,recoveredInterruptedQueue:true,duplicatesSkipped:1,dismissed:true}));
 }finally{
  held?.destroy();
  await context?.close();
  if(server){
   server.closeAllConnections();
   await new Promise(r=>server.close(r));
  }
  assert.equal(path.dirname(await fs.realpath(temp)),parent,'only clean the owned receipt fixture');
  await fs.rm(temp,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
