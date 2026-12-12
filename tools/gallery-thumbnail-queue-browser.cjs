'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {chromium}=require('playwright');

(async()=>{
  const asset='<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="steelblue"/></svg>';
  const photos=24;
  const home='<title>Thumbnail budget fixture</title><link rel="icon" href="data:,"><main>'+
    Array.from({length:photos},(_,i)=>'<img src="/media/photo-'+String(i).padStart(2,'0')+'.svg" width="320" height="180">').join('')+'</main>';
  const server=http.createServer((req,res)=>{
    if(req.url==='/watch')return res.writeHead(200,{'Content-Type':'text/html'}).end(home);
    if(/^\/media\/photo-\d\d\.svg$/.test(req.url))return res.writeHead(200,{'Content-Type':'image/svg+xml','Cache-Control':'no-store'}).end(asset);
    return res.writeHead(404).end();
  });
  const parent=await fs.realpath(process.env.MFGX_TEMP_ROOT||os.tmpdir());
  const profile=await fs.mkdtemp(path.join(parent,'mfgx-gallery-thumbs-'));
  const extension=await fs.realpath(process.env.MFGX_EXTENSION_DIR);
  const active=new Map(),allRequests=[];
  let peak=0,context,panel,hold=true;
  try {
    await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).once('error',reject));
    const origin='http://127.0.0.1:'+server.address().port;
    context=await chromium.launchPersistentContext(profile,{
      channel:'chromium',headless:true,executablePath:process.env.CHROMIUM||undefined,
      viewport:{width:1280,height:1200},
      ignoreDefaultArgs:['--disable-extensions'],args:['--disable-extensions-except='+extension,'--load-extension='+extension]
    });
    const matches=w=>w.url().startsWith('chrome-extension://')&&w.url().endsWith('/src/background.js');
    const worker=context.serviceWorkers().find(matches)||await context.waitForEvent('serviceworker',{predicate:matches,timeout:18000});
    const source=await context.newPage();await source.goto(origin+'/watch');
    await worker.evaluate(()=>chrome.storage.local.set({autoProbeSizes:false}));
    context.on('requestfailed',request=>active.delete(request.url()));
    await context.route(origin+'/media/*',async route=>{
      const req=route.request();
      if(!panel||req.method()!=='GET'||req.resourceType()!=='image'||req.frame().page()!==panel)return route.continue();
      allRequests.push(req.url());
      const respond=()=>route.fulfill({contentType:'image/svg+xml',headers:{'Cache-Control':'no-store'},body:asset})
        .catch(()=>{}).finally(()=>active.delete(req.url()));
      if(!hold)return respond();
      active.set(req.url(),respond);peak=Math.max(peak,active.size);
    });
    panel=await context.newPage();await panel.goto(new URL('/sidepanel.html',worker.url()).href);
    await source.bringToFront();
    await panel.waitForFunction(()=>document.querySelector('#pageMeta')?.textContent.includes('deep scan complete'));
    await panel.locator('[data-quick=all]').click();
    await panel.waitForFunction(count=>document.querySelectorAll('.media-card').length>=count,photos);
    // The fixture makes all rendered cards visible so network pressure is not
    // explained away by differing native viewport thresholds.
    await panel.addStyleTag({content:'.media-card {min-height:30px!important; height:34px!important; contain-intrinsic-size:auto 34px!important} .thumb{height:30px!important}'});
    await panel.waitForFunction(()=>[...document.querySelectorAll('.media-card img')].filter(x=>x.hasAttribute('src')).length>=6);
    const deadline=Date.now()+5000;
    while(peak<6&&Date.now()<deadline)await new Promise(r=>setTimeout(r,25));
    assert.ok(peak>=6,'need enough active images to pressure the preview budget');
    if(process.env.MFGX_EXPECT_UNBOUNDED==='1'){
      await new Promise(r=>setTimeout(r,500));
      assert.ok(peak>6, 'baseline must actually exceed the proposed slot budget');
      console.log(JSON.stringify({mode:'baseline',peakThumbnailRequests:peak}));return;
    }
    assert.equal(peak,6);
    const initialPeak=peak;
    if(process.env.MFGX_FINISH_THUMBS==='1'){
      hold=false;
      await Promise.all([...active.values()].map(respond=>respond()));
      await panel.waitForFunction(count=>{
        const images=[...document.querySelectorAll('.media-card img')];
        return images.length===count&&images.every(img=>img.complete&&img.naturalWidth===320);
      },photos);
      assert.equal(new Set(allRequests).size,photos);
      console.log(JSON.stringify({mode:'complete',initialPeak,allPreviewsLoaded:true,previewCount:photos}));
      return;
    }
    const initial=new Set(allRequests);
    await panel.locator('#searchInput').fill('photo-23');
    await panel.waitForFunction(()=>document.querySelectorAll('.media-card').length===1);
    hold=false;
    await Promise.all([...active.values()].map(respond=>respond()));
    await panel.waitForFunction(()=>{const image=document.querySelector('.media-card img');return image?.complete&&image.naturalWidth===320;});
    assert.match(await panel.locator('.media-card img').getAttribute('src'),/photo-23\.svg$/);
    // Removed queued thumbnails must not become network requests after filtering.
    assert.ok(allRequests.every(url=>initial.has(url)||url.endsWith('/photo-23.svg')));
    assert.equal(await panel.locator('.media-card').getByRole('button',{name:'Download',exact:true}).count(),1);
    console.log(JSON.stringify({mode:'bounded',initialPeak,retiredThumbnailsStayedIdle:true,retainedThumbnailReady:true}));
  } finally {
    await context?.close();
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    assert.equal(path.dirname(await fs.realpath(profile)),parent);
    await fs.rm(profile,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
