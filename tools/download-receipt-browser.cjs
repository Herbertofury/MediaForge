'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {chromium}=require('playwright');

(async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mfgx-download-receipt-'));
 const extension=process.env.MFGX_EXTENSION_DIR || path.resolve(__dirname,'..');
 const exact=Buffer.from('verified media fixture bytes');
 let context,server,held=null;
 try{
  server=http.createServer((req,res)=>{
   if(req.url==='/never.mp4'){
    held=res;
    res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':2048}).write('incomplete transfer');
    return;
   }
   if(req.url==='/saved.mp4')return res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':exact.length}).end(exact);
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
  console.log(JSON.stringify({savedBytes:exact.length,failedAfterCancel:true,retainedAcrossReload:true,recoveredInterruptedQueue:true,duplicatesSkipped:1,dismissed:true}));
 }finally{
  held?.destroy();
  await context?.close();
  if(server){
   server.closeAllConnections();
   await new Promise(r=>server.close(r));
  }
  await fs.rm(temp,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
