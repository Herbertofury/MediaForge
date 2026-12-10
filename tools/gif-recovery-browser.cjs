'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {resolveGifRecoveryExtensionDir}=require('./gif-recovery-extension-dir.cjs');
const {timing}=require('./gif-file-timing.cjs');
(async()=>{
 const extension=await resolveGifRecoveryExtensionDir(path.resolve(__dirname,'..'));
 const {chromium}=require('playwright');
 const parent=await fs.realpath(process.env.MFGX_TEMP_ROOT||os.tmpdir());
 const dir=await fs.mkdtemp(path.join(parent,'mfgx-recovery-'));
 let browser,server,held=[],requests=0,closedRetryRequests=0,deniedReads=0,verifyResponse,sourceReads=0,sourceRecovered=false;
 let problemReads=0,problemClosed=false;
 const sourceRequests=[];
 const navigationReads={source:0,panel:0,saving:0},navigationReplies={source:[],saving:[]};
 let navigationReplacementReads=0;
 try{
  // Synthetic 15-frame clip: ffmpeg -f lavfi -i testsrc2=s=64x48:r=30:d=0.5 -c:v libvpx-vp9 -lossless 1 gif-recovery-motion.webm
  const input=await fs.readFile(path.join(__dirname,'../tests/fixtures/gif-recovery-motion.webm'));
  server=http.createServer((req,res)=>{
    if(req.url==='/navigation-replacement'){
      return res.writeHead(200,{'Content-Type':'text/html'}).end(
        '<!doctype html><title>Unrelated authored page</title><video preload="none" width="200" height="90" src="/navigation-replacement.webm"></video>');
    }
    const navPage=/^\/navigation\/(source|panel|saving)$/.exec(req.url);
    if(navPage)return res.writeHead(200,{'Content-Type':'text/html'}).end(
      '<!doctype html><title>Authored navigation source</title><video preload="none" width="300" height="140" src="/navigation/'+navPage[1]+'.webm"></video>');
    const navMedia=/^\/navigation\/(source|panel|saving)\.webm$/.exec(req.url);
    const isNavConversion=req.method==='GET'&&req.headers['sec-fetch-dest']!=='video'&&!req.headers.range;
    if(req.url==='/navigation-replacement.webm'){
      if(isNavConversion)navigationReplacementReads++;
      return res.writeHead(403).end();
    }
    if(navMedia){
      if(!isNavConversion)return res.writeHead(503).end();
      const mode=navMedia[1];
      navigationReads[mode]++;
      if(mode==='panel')return res.writeHead(503).end();
      navigationReplies[mode].push(res);
      held.push(res);return;
    }
    if(req.url==='/source-gif'||req.url==='/source-other')return res.writeHead(200,{'Content-Type':'text/html'})
      .end('<!doctype html><title>Page media fixture</title><video preload="none" width="300" height="140" src="/source-gif.webm"></video>');
    if(req.url==='/source-gif.webm'){
      const destination=req.headers['sec-fetch-dest']||'';
      const range=req.headers.range||'';
      sourceRequests.push([req.method,destination,range]);
      // Media discovery can try a bounded range probe after HEAD fails.
      const conversion=req.method==='GET'&&destination!=='video'&&!range;
      if(conversion)sourceReads++;
      if(!sourceRecovered||!conversion)return res.writeHead(503).end();
      return res.writeHead(200,{'Content-Type':'video/webm','Content-Length':input.length}).end(input);
    }
    if(req.url==='/hold.webm'){held.push(res);return;}
    if(req.url==='/denied.webm'){deniedReads++;return res.writeHead(403).end();}
    if(req.url==='/problem.webm'){
      problemReads++;
      res.on('close',()=>{problemClosed=true;});
      held.push(res);
      res.writeHead(200,{'Content-Type':'application/problem+json'}).write('{"title":"Not a video",');
      return; // Keep the response open until the actual converter cancels it.
    }
    if(req.url==='/clip-retry.webm')return res.writeHead(200,{'Content-Type':'video/webm','Content-Length':input.length}).end(input);
    if(req.url==='/retry-closed.webm'){
      if(++closedRetryRequests===1){held.push(res);return;}
      return res.writeHead(200,{'Content-Type':'video/webm','Content-Length':input.length}).end(input);
    }
    if(req.url==='/verify.webm'){verifyResponse=res;held.push(res);return;}
    if(req.url!=='/read.webm')return res.writeHead(404).end();
    if(++requests<=2)return res.writeHead(503).end();
    res.writeHead(200,{'Content-Type':'video/webm','Content-Length':input.length}).end(input);
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const root='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launchPersistentContext(path.join(dir,'profile'),{
    channel:'chromium',headless:true,ignoreDefaultArgs:['--disable-extensions'],executablePath:process.env.CHROMIUM||undefined,
    acceptDownloads:true,downloadsPath:path.join(dir,'downloads'),
    args:['--disable-extensions-except='+extension,'--load-extension='+extension,'--host-resolver-rules=MAP video.twimg.com ~NOTFOUND']
  });
  const sw=browser.serviceWorkers()[0]||await browser.waitForEvent('serviceworker',{timeout:15000});
  const prefix=new URL(sw.url()).origin==='null'?sw.url().split('/').slice(0,3).join('/'):new URL(sw.url()).origin;
  const panel=await browser.newPage();
  await panel.goto(prefix+'/sidepanel.html');
  const start=(url)=>panel.evaluate(url=>chrome.runtime.sendMessage({type:'mfgx:convertGif',record:{url,type:'video'},options:{quality:'clean',fps:30}}),url);
  const result=await start(root+'/read.webm');
  assert.equal(result.ok,true,JSON.stringify(result));
  async function workerFor(id){
    const url=prefix+'/converter.html#'+id;
    const existing=browser.pages().find(p=>p.url()===url);
    if(existing)return existing;
    const end=Date.now()+8000;
    while(Date.now()<end){
      const p=browser.pages().find(p=>p.url()===url);
      if(p)return p;
      await new Promise(r=>setTimeout(r,50));
    }
    throw Error('Missing native converter tab');
  }
  const converter=await workerFor(result.jobId);
  const retry=converter.getByRole('button',{name:'Retry conversion'});
  await retry.waitFor({timeout:14000});
  assert.match(await converter.locator('#status').innerText(),/503/);
  assert.equal(requests,2);
  await panel.locator('#gif-result').waitFor({state:'visible'});
  assert.match(await panel.locator('#gif-result-message').innerText(),/503/);
  await panel.reload();
  await panel.locator('#gif-result').waitFor({state:'visible'});
  assert.match(await panel.locator('#gif-result-message').innerText(),/503/);
  await retry.click();
  await converter.getByText('GIF saved.',{exact:true}).waitFor({timeout:30000});
  assert.equal(requests,3);
  await panel.getByText('GIF saved. Primary source: 64 × 48. GIF: 64 × 48.',{exact:true}).waitFor();
  const saved=await panel.evaluate(()=>chrome.downloads.search({state:'complete'}));
  assert.equal(saved.length,1);
  const gif=await fs.readFile(saved[0].filename);
  assert.equal(gif.subarray(0,6).toString(),'GIF89a');
  assert.equal(gif.at(-1),0x3b);
  const invalid=await start(root+'/problem.webm');
  const invalidConverter=await workerFor(invalid.jobId);
  await invalidConverter.getByText(/The source returned a problem document instead of a direct video/).waitFor({timeout:8000});
  const deadline=Date.now()+4000;
  while(!problemClosed&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(problemClosed,true,'rejection must cancel the ongoing response before tab closure');
  assert.equal(problemReads,1,'a response identified as an API error must not retry itself');
  assert.equal((await panel.evaluate(()=>chrome.downloads.search({state:'complete'}))).length,1);
  await invalidConverter.close();
  console.log('GIF problem response: canceled a live API error stream before reading or decoding it; no extra request or output.');
  const interrupted=await start(root+'/hold.webm');
  const hanging=await workerFor(interrupted.jobId);
  await hanging.getByText('Fetching the original video locally…',{exact:true}).waitFor();
  await hanging.close();
  await panel.locator('#gif-result').waitFor({state:'visible'});
  assert.match(await panel.locator('#gif-result-message').innerText(),/closed before a GIF was saved/);
  assert.equal(await panel.locator('#gif-result-open').isVisible(),false);
  const cancel=await start(root+'/hold.webm');
  const pending=await workerFor(cancel.jobId);
  const stop=pending.getByRole('button',{name:'Stop conversion'});
  await stop.click();
  await pending.getByText('GIF export canceled. Nothing was saved.',{exact:true}).waitFor({timeout:5000});
  assert.equal(await stop.isVisible(),false);
  assert.equal((await panel.evaluate(()=>chrome.downloads.search({state:'complete'}))).length,1);
  await panel.locator('#gif-result').waitFor({state:'hidden'});
  // Intercept same-attachment fixture renditions. DNS cannot reach the real host.
  const altData=await fs.readFile(path.join(__dirname,'../tests/fixtures/gif-tail-210.webm'));
  const pair='https://video.twimg.com/ext_tw_video/9876543210/pu/vid/';
  const primary=pair+'64x48/motion.mp4', alternate=pair+'16x16/motion.mp4';
  const reads=[];
  await browser.route(pair+'**',route=>{
   const url=route.request().url();reads.push(url);
   if(url===primary)return route.fulfill({status:404});
   if(url===alternate)return route.fulfill({status:200,contentType:'video/webm',body:altData});
   return route.abort();
  });
  const fallback=await panel.evaluate(({primary,alternate})=>chrome.runtime.sendMessage({
   type:'mfgx:convertGif',record:{url:primary,type:'video',variants:[{url:alternate}]},options:{quality:'clean',fps:30,maxWidth:8}
  }),{primary,alternate});
  assert.equal(fallback.ok,true);
  const blocked=await workerFor(fallback.jobId);
  const useAlternate=blocked.getByRole('button',{name:'Use alternate source'});
  await useAlternate.waitFor({timeout:14000});
  assert.deepEqual(reads,[primary]);
  assert.equal((await panel.evaluate(()=>chrome.downloads.search({state:'complete'}))).length,1);
  await useAlternate.click();
  const expected='GIF saved. Alternate source: 16 × 16. GIF: 8 × 8.';
  await panel.getByText(expected,{exact:true}).waitFor({timeout:30000});
  assert.deepEqual(reads,[primary,alternate]);
  assert.equal((await panel.evaluate(()=>chrome.downloads.search({state:'complete'}))).length,2);
  await panel.reload();
  await panel.getByText(expected,{exact:true}).waitFor();
  assert.equal(await panel.locator('#gif-result-open').isVisible(),false);
  const unverified=await start(root+'/verify.webm');
  assert.equal(unverified.ok,true);
  const verifying=await workerFor(unverified.jobId);
  for(let i=0;i<300&&!verifyResponse;i++)await new Promise(r=>setTimeout(r,20));
  assert.ok(verifyResponse,'second fixture fetch: '+await verifying.locator('#status').innerText());
  await verifying.evaluate(()=>{
   const realSearch=chrome.downloads.search.bind(chrome.downloads);
   chrome.downloads.search=async query=>(await realSearch(query)).map(item=>item.state==='complete'?
     {...item,fileSize:item.fileSize-1}:item);
  });
  verifyResponse.writeHead(200,{'Content-Type':'video/webm','Content-Length':input.length}).end(input);
  const verifiedError=verifying.getByText(/could not verify the full GIF file/);
  await verifiedError.or(verifying.getByText('GIF saved.',{exact:true})).waitFor({timeout:30000});
  assert.equal(await verifiedError.isVisible(),true,'a mismatched receipt must never show GIF saved');
  await panel.getByText(/could not verify the full GIF file/).waitFor();
  assert.equal(await verifying.locator('#retry-export').isVisible(),false);
  assert.equal(await verifying.getByText('GIF saved.',{exact:true}).isVisible(),false);
  const finalFiles=await panel.evaluate(()=>chrome.downloads.search({state:'complete'}));
  assert.equal(finalFiles.length,3,'no additional save starts after the unverified receipt');
  await verifying.close();
  await panel.getByText(/closed while saving/).waitFor();
  assert.equal(await panel.getByRole('button',{name:'Retry last GIF',exact:true}).isVisible(),false);
  const closed=await panel.evaluate(url=>chrome.runtime.sendMessage({type:'mfgx:convertGif',
    record:{url,type:'video'},options:{quality:'clean',fps:30,maxWidth:32}}),root+'/retry-closed.webm');
  const closedTab=await workerFor(closed.jobId);
  await closedTab.getByText(/^Fetching the original video locally/).waitFor({timeout:6000}).catch(async error=>{throw Error(JSON.stringify({status:await closedTab.locator('#status').innerText(),closedRetryRequests,closed})+' '+error.message);});
  for(let i=0;i<150&&!closedRetryRequests;i++)await new Promise(r=>setTimeout(r,20));
  assert.equal(closedRetryRequests,1);
  await closedTab.close();
  await panel.getByRole('button',{name:'Retry last GIF',exact:true}).waitFor();
  await panel.reload();
  const reopen=panel.getByRole('button',{name:'Retry last GIF',exact:true});
  await reopen.waitFor();
  assert.doesNotMatch(await panel.locator('#gif-result-message').innerText(),/127\.0\.0\.1|retry-closed\.webm/);
  const unrelated=await browser.newPage();
  await unrelated.goto(prefix+'/workshop.html');
  const refused=await unrelated.evaluate(jobId=>chrome.runtime.sendMessage({type:'mfgx:retryClosedGif',jobId}),closed.jobId);
  assert.equal(refused.ok,false,'an unrelated extension page cannot claim the retry');
  assert.equal(closedRetryRequests,1);
  await unrelated.close();
  await reopen.click();
  const duplicate=await panel.evaluate(jobId=>chrome.runtime.sendMessage({type:'mfgx:retryClosedGif',jobId}),closed.jobId);
  assert.equal(duplicate.ok,false);
  await panel.getByText('GIF saved. Primary source: 64 \u00d7 48. GIF: 32 \u00d7 24.',{exact:true}).waitFor({timeout:12000}).catch(async error=>{
    const tabs=await Promise.all(browser.pages().filter(p=>p.url().startsWith(prefix+'/converter.html')).map(p=>p.locator('#status').innerText()));
    const report=await panel.locator('#gif-result-message').innerText();
    throw Error(JSON.stringify({closedRetryRequests,duplicate,tabs,report})+' '+error.message);
  });
  assert.equal(closedRetryRequests,2,'one new attempt with the original input, not a duplicate');
  assert.equal(await reopen.isVisible(),false);
  assert.equal((await panel.evaluate(()=>chrome.downloads.search({state:'complete'}))).length,4);
  const denied=await start(root+'/denied.webm');
  const deniedTab=await workerFor(denied.jobId);
  await panel.locator('#gif-result-message').getByText(/403/).waitFor();
  await deniedTab.close();
  await panel.locator('#gif-result-message').getByText(/403.*converter was closed/i).waitFor();
  assert.equal(await reopen.isVisible(),false);
  assert.equal(deniedReads,1,'a source denial must not trigger another request');
  console.log('GIF sidebar retry: closed converter recovered once with original quality options; uncertain save and denied source refused.');
  const clipped=await panel.evaluate(url=>chrome.runtime.sendMessage({type:'mfgx:convertGif',
    record:{url,type:'video'},options:{quality:'clean',fps:30,maxWidth:32,reviewRange:true}}),root+'/clip-retry.webm');
  const edit=await workerFor(clipped.jobId);
  const startClip=edit.getByLabel('Start (seconds)',{exact:true});
  const endClip=edit.getByLabel('End (seconds)',{exact:true});
  await startClip.fill('0.1');
  await endClip.fill('0.35');
  await edit.evaluate(()=>{CanvasRenderingContext2D.prototype.getImageData=()=>{throw Error('Fixture read stopped after range confirmation.');};});
  await edit.getByRole('button',{name:'Export GIF',exact:true}).click();
  await edit.getByText('Fixture read stopped after range confirmation.',{exact:true}).waitFor();
  await edit.close();
  await reopen.waitFor();
  const [newEdit]=await Promise.all([
    browser.waitForEvent('page',{timeout:10000}),reopen.click()
  ]);
  await newEdit.getByText(/Previous range restored/).waitFor({timeout:15000});
  assert.equal(await newEdit.getByLabel('Start (seconds)',{exact:true}).inputValue(),'0.1');
  assert.equal(await newEdit.getByLabel('End (seconds)',{exact:true}).inputValue(),'0.35');
  const beforeClipSave=await panel.evaluate(async()=> (await chrome.downloads.search({state:'complete'})).map(row=>row.id));
  assert.equal(beforeClipSave.length,4,'no conversion starts until review');
  await newEdit.getByRole('button',{name:'Export GIF',exact:true}).click();
  await newEdit.getByText('GIF saved.',{exact:true}).waitFor({timeout:25000});
  const afterClipSave=await panel.evaluate(async ids=>(await chrome.downloads.search({state:'complete'}))
    .filter(row=>!ids.includes(row.id)),beforeClipSave);
  assert.equal(afterClipSave.length,1);
  const clipBytes=await fs.readFile(afterClipSave[0].filename);
  assert.deepEqual([clipBytes.readUInt16LE(6),clipBytes.readUInt16LE(8)],[32,24]);
  const decoded=timing(clipBytes);
  assert.equal(decoded.durationMs,250,'the exact 0.1 to 0.35 second interval must survive retry');
  assert.ok(decoded.frames>1&&decoded.delays.every(value=>value>=2));
  console.log('GIF saved timing receipt: retried 32x24 clip preserved exactly 250 ms and valid frame holds.');
  console.log('GIF clip retry: previous start and end restored, explicit review required before saving.');
  const sourcePage=await browser.newPage();
  await sourcePage.goto(root+'/source-gif');
  await sourcePage.locator('video').hover();
  const [pageConverter]=await Promise.all([
    browser.waitForEvent('page',{timeout:8000}),
    sourcePage.locator('#mfgx-hoverbar.mfgx-visible button[data-action="gif"]').click()
  ]);
  const openConverter=sourcePage.getByRole('button',{name:'Open GIF converter',exact:true});
  await sourcePage.locator('#mfgx-toast').getByText(/503/).waitFor({timeout:12000}).catch(async error=>{
    throw Error(JSON.stringify({sourceReads,sourceRequests,converter:await pageConverter.locator('#status').innerText({timeout:1500}).catch(()=>null),
      toast:await sourcePage.locator('#mfgx-toast').textContent({timeout:1500}).catch(()=>null),
      outcome:await panel.locator('#gif-result-message').textContent()})+' '+error.message);
  });
  await openConverter.waitFor();
  const active=()=>panel.evaluate(async()=>(await chrome.tabs.query({active:true,currentWindow:true}))[0]?.url);
  assert.equal(await active(),root+'/source-gif');
  await openConverter.evaluate(button=>button.click());
  assert.equal(await active(),root+'/source-gif','synthetic page clicks must not switch tabs');
  assert.equal(sourceReads,2,JSON.stringify(sourceRequests));
  const converterURL=pageConverter.url(), id=new URL(converterURL).hash.slice(1);
  const converterTabId=await panel.evaluate(async url=>(await chrome.tabs.query({})).find(tab=>tab.url===url)?.id,converterURL);
  assert(Number.isInteger(converterTabId));
  const tryFrom=async(page,url,jobId=id,workerTab=converterTabId)=>{
    const cdp=await browser.newCDPSession(page);
    let world;
    cdp.on('Runtime.executionContextCreated',({context})=>{
      if(context.name==='MediaForge GX'&&context.auxData?.type==='isolated')world=context.id;
    });
    try{
      await cdp.send('Runtime.enable');await page.goto(url);await page.waitForLoadState();
      assert(Number.isInteger(world),'the calling content script must be initialized');
      const {result,exceptionDetails}=await cdp.send('Runtime.evaluate',{contextId:world,returnByValue:true,awaitPromise:true,
        expression:'chrome.runtime.sendMessage('+JSON.stringify({type:'mfgx:openSourceGif',jobId,converterTabId:workerTab})+')'});
      assert.equal(exceptionDetails,undefined);
      return result.value;
    }finally{await cdp.detach();}
  };
  const foreign=await browser.newPage();
  assert.equal((await tryFrom(foreign,root+'/source-other')).ok,false,'a different page cannot open this job');
  await foreign.close();
  await sourcePage.bringToFront();
  await openConverter.focus();
  await sourcePage.keyboard.press('Enter');
  for(let i=0;i<75&&await active()!==converterURL;i++)await new Promise(r=>setTimeout(r,30));
  assert.equal(await active(),converterURL);
  assert.equal(sourceReads,2,'opening the existing converter does not refetch or duplicate it');
  assert.equal((await tryFrom(sourcePage,root+'/source-other')).ok,false,'a navigated source tab loses access to the job');
  sourceRecovered=true;
  await pageConverter.getByRole('button',{name:'Retry conversion',exact:true}).click();
  await pageConverter.getByText('GIF saved.',{exact:true}).waitFor({timeout:25000});
  assert.equal(sourceReads,3,'one explicit retry of the same original');
  console.log('GIF source recovery: keyboard opened the existing failed converter; synthetic, unrelated and navigated pages were refused; one explicit retry saved.');
  // Navigation recovery runs inside this exact packaged extension and existing
  // disposable browser, not in a mock worker or a user session. The only
  // sources added here are the authored loopback routes above.
  const replacement=root+'/navigation-replacement';
  const navStatus=panel.locator('#gif-result-message');
  const navRetry=panel.getByRole('button',{name:'Retry last GIF',exact:true});
  const navOpen=panel.locator('#gif-result-open');
  const navWait=async(fn,what)=>{
    for(let i=0;i<250;i++){
      const value=await fn();
      if(value)return value;
      await new Promise(r=>setTimeout(r,30));
    }
    throw Error('Authored conversion did not reach '+what);
  };
  const readJob=(jobId)=>panel.evaluate(async id=>{
    const jobKey='gifJob:'+id;
    const state=await chrome.storage.session.get([jobKey,'mfgxGifLast','mfgxGifClosedRetry']);
    return {job:state[jobKey],last:state.mfgxGifLast,retry:state.mfgxGifClosedRetry};
  },jobId);
  const completeIds=()=>panel.evaluate(async()=> (await chrome.downloads.search({state:'complete'})).map(x=>x.id));
  async function startNavigation(mode,saveAs=false){
    await panel.evaluate(opts=>chrome.storage.local.set(opts),
      {saveAs,gifFps:50,gifMaxWidth:32,gifQuality:'maximum'});
    const source=await browser.newPage();
    await source.goto(root+'/navigation/'+mode);
    await source.bringToFront();
    await source.locator('video').hover();
    const [converter]=await Promise.all([
      browser.waitForEvent('page',{timeout:8000}),
      source.locator('#mfgx-hoverbar.mfgx-visible button[data-action="gif"]').click()
    ]);
    const url=await navWait(()=>converter.url().startsWith(prefix+'/converter.html#')&&converter.url(),'worker URL');
    const jobId=new URL(url).hash.slice(1);
    const workerTab=await navWait(()=>panel.evaluate(async target=>(await chrome.tabs.query({})).find(tab=>tab.url===target)?.id,url),'worker tab ID');
    const info=await navWait(async()=> (await readJob(jobId)).job,'stored original request');
    assert.equal(info.sourceUrl,root+'/navigation/'+mode+'.webm');
    assert.deepEqual([info.saveAs,info.fps,info.maxWidth,info.quality],[saveAs,50,32,'maximum']);
    assert.equal(info.sourceFrameId,0);
    assert.equal(typeof info.sourceDocumentId,'string');
    const open=source.getByRole('button',{name:'Open GIF converter',exact:true});
    await open.waitFor({timeout:8000});
    return {source,converter,jobId,workerTab,info,open};
  }
  async function navigateTracked(task){
    await task.converter.goto(replacement);
    await navWait(()=>panel.evaluate(async({expected,id})=>{
      const tab=await chrome.tabs.get(id);
      return tab.url===expected&&tab.status==='complete'&&!tab.pendingUrl;
    },{expected:replacement,id:task.workerTab}),'committed unrelated web document');
    assert.equal(task.converter.url(),replacement);
  }
  async function sourceOpenNavigation(task){
    await task.source.bringToFront();
    await task.open.focus();
    await task.source.keyboard.press('Enter');
  }
  function releaseNavigation(mode,number){
    const response=navigationReplies[mode][number-1];
    assert(response&&!response.destroyed,'exact in-flight authored conversion response');
    response.writeHead(200,{'Content-Type':'video/webm','Content-Length':input.length}).end(input);
  }
  const preNavigation=await completeIds();
  const local=await startNavigation('source');
  await navWait(()=>navigationReads.source===1,'first authored conversion request');
  const wrongSource=await browser.newPage();
  try{
    assert.equal((await tryFrom(wrongSource,replacement,local.jobId,local.workerTab)).ok,false,
      'a foreign document must not gain recovery when the original worker is active');
  }finally{await wrongSource.close();}
  assert.ok((await readJob(local.jobId)).job,'foreign request may not clear the original payload');
  await panel.evaluate(id=>{
    globalThis.mfgxNavigationAuthoredOutcomes=0;
    chrome.storage.onChanged.addListener((changes,area)=>{
      const report=changes.mfgxGifLast?.newValue;
      if(area==='session'&&report?.jobId===id&&report.status==='failed')globalThis.mfgxNavigationAuthoredOutcomes++;
    });
  },local.jobId);
  await navigateTracked(local);
  await sourceOpenNavigation(local);
  await navStatus.getByText(/converter was left before a GIF was saved/i).waitFor({timeout:12000});
  await navWait(()=>panel.evaluate(()=>globalThis.mfgxNavigationAuthoredOutcomes===1),'one durable abandoned receipt');
  await panel.reload();
  await navRetry.waitFor();
  const left=await readJob(local.jobId);
  assert.equal(left.last.jobId,local.jobId);
  assert.equal(left.last.tabId,null);
  assert(left.job==null,'retired job may leave only its atomic tombstone');
  for(const key of ['sourceUrl','filename','saveAs','quality','fps','maxWidth']){
    assert.equal(left.retry.job[key],local.info[key],'retry must keep original '+key);
  }
  assert.equal(navigationReads.source,1,'no automatic retry');
  assert.deepEqual(await completeIds(),preNavigation);
  const [recovered]=await Promise.all([browser.waitForEvent('page',{timeout:8000}),navRetry.click()]);
  const reopenedUrl=await navWait(()=>recovered.url().startsWith(prefix+'/converter.html#')&&recovered.url(),'one new retry converter');
  assert.notEqual(new URL(reopenedUrl).hash.slice(1),local.jobId);
  const secondClick=await panel.evaluate(jobId=>chrome.runtime.sendMessage({type:'mfgx:retryClosedGif',jobId}),local.jobId);
  assert.equal(secondClick.ok,false,'a stale retry cannot schedule another attempt');
  await navWait(()=>navigationReads.source===2,'one retry of original');
  releaseNavigation('source',2);
  await recovered.getByText('GIF saved.',{exact:true}).waitFor({timeout:25000});
  const onlyNew=await panel.evaluate(async ids=>(await chrome.downloads.search({state:'complete'}))
    .filter(row=>!ids.includes(row.id)),preNavigation);
  assert.equal(onlyNew.length,1);
  const savedPath=await fs.realpath(onlyNew[0].filename);
  const scope=path.relative(dir,savedPath);
  assert(scope&&!scope.startsWith('..')&&!path.isAbsolute(scope),'read only fixture-owned download');
  const newGif=await fs.readFile(savedPath);
  assert.equal(newGif.length,onlyNew[0].fileSize);
  assert.deepEqual([newGif.readUInt16LE(6),newGif.readUInt16LE(8)],[32,24]);
  const newTiming=timing(newGif);
  assert.ok(newTiming.frames>1&&newTiming.delays.every(x=>x>=2));
  assert.equal(newTiming.durationMs,500);
  assert.equal(local.converter.url(),replacement,'no focus, refetch or navigation back of unrelated tab');
  assert.equal(navigationReads.source,2);
  assert.equal(navigationReplacementReads,0);
  console.log('GIF converter navigation: original keyboard recovery stored one failure; one explicit retry verified 32x24 GIF with exactly 500 ms. Unrelated page media not requested.');

  const activePanel=await startNavigation('panel');
  await navStatus.getByText(/503/).waitFor({timeout:12000});
  await navWait(async()=> (await readJob(activePanel.jobId)).last?.jobId===activePanel.jobId,'current sidebar failure');
  await navigateTracked(activePanel);
  await navOpen.click();
  await navStatus.getByText(/503.*converter was left/i).waitFor({timeout:12000});
  await navRetry.waitFor();
  const closedPanel=await readJob(activePanel.jobId);
  assert.equal(closedPanel.retry.job.sourceUrl,activePanel.info.sourceUrl);
  assert.equal(await navOpen.isVisible(),false);
  assert.equal(navigationReads.panel,2,'reconciling an already-failed converter cannot refetch it');
  assert.equal(activePanel.converter.url(),replacement);

  // Separate saving-state test: touch only this disposable converter's final
  // download API call. It observes the real Save As option without a dialog or
  // file write, and lets the worker report that it was interrupted while saving.
  const saveCount=await completeIds();
  const saving=await startNavigation('saving',true);
  await navWait(()=>navigationReads.saving===1,'held Save As input');
  await saving.converter.evaluate(()=>{
    const hold=options=>{
      globalThis.mfgxAuthoredSaveAsCalled=options.saveAs===true;
      return new Promise(()=>{});
    };
    chrome.downloads.download=hold;
    if(chrome.downloads.download!==hold)throw Error('The authored save hold could not be installed.');
  });
  releaseNavigation('saving',1);
  await navWait(async()=> (await readJob(saving.jobId)).job?.stage==='saving'&&
    await saving.converter.evaluate(()=>globalThis.mfgxAuthoredSaveAsCalled===true),'saving stage acknowledged');
  await navigateTracked(saving);
  await sourceOpenNavigation(saving);
  await navStatus.getByText(/converter was left while saving.*Check Downloads/i).waitFor({timeout:12000});
  assert.equal(await navRetry.isVisible(),false);
  const uncertain=await readJob(saving.jobId);
  assert.equal(uncertain.last.jobId,saving.jobId);
  assert.equal(uncertain.retry,null);
  assert.deepEqual(await completeIds(),saveCount);
  assert.equal(navigationReads.saving,1);
  assert.equal(navigationReplacementReads,0);
  console.log('GIF converter navigation: sidebar recovered a known failed worker; Save As uncertainty did not offer duplicate retry or save.');
  console.log(JSON.stringify({gifLengthMismatchNotReportedSaved:true,extension:true,repeatReadOnce:true,failedAfter503:true,persistentAcrossSidebarReload:true,retryDownloadBytes:gif.length,unplannedClosureReported:true,alternateAfterReload:true}));
 }finally{
   for(const h of held)h.destroy();
   await browser?.close();
   if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
   assert.equal(path.dirname(await fs.realpath(dir)),parent);
   await fs.rm(dir,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
