'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {chromium}=require('playwright');
(async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mfgx-recovery-'));
 const extension=process.env.MFGX_EXTENSION_DIR||path.resolve(__dirname,'..');
 let browser,server,held=[],requests=0;
 try{
  // Synthetic 15-frame clip: ffmpeg -f lavfi -i testsrc2=s=64x48:r=30:d=0.5 -c:v libvpx-vp9 -lossless 1 gif-recovery-motion.webm
  const input=await fs.readFile(path.join(__dirname,'../tests/fixtures/gif-recovery-motion.webm'));
  server=http.createServer((req,res)=>{
    if(req.url==='/hold.webm'){held.push(res);return;}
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
  console.log(JSON.stringify({extension:true,repeatReadOnce:true,failedAfter503:true,persistentAcrossSidebarReload:true,retryDownloadBytes:gif.length,unplannedClosureReported:true,alternateAfterReload:true}));
 }finally{
   for(const h of held)h.destroy();
   await browser?.close();
   if(server)await new Promise(r=>server.close(r));
   await fs.rm(dir,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
