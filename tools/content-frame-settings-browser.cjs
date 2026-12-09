'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {tmpdir}=require('node:os');
const http=require('node:http');
const {chromium}=require('playwright');

(async()=>{
  const parent=await fs.realpath(process.env.MFGX_TEMP_ROOT||process.env.RUNNER_TEMP||tmpdir());
  assert.ok(process.env.MFGX_EXTENSION_DIR);
  const extension=await fs.realpath(process.env.MFGX_EXTENSION_DIR);
  const profile=await fs.mkdtemp(path.join(parent,'mfgx-frame-settings-'));
  let context,server;
  try{
    let served=0;
    server=http.createServer((req,res)=>{
      if(req.url==='/photo.svg'){
        return res.writeHead(200,{'Content-Type':'image/svg+xml'}).end(
          '<svg xmlns="http://www.w3.org/2000/svg" width="190" height="120"><rect width="190" height="120" fill="teal"/></svg>');
      }
      if(req.url==='/page'){
        served++;
        return res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><title>Local settings fixture</title>'+
          '<h1>Workspace</h1><img id="top-photo" src="/photo.svg"><div>'+
          Array.from({length:12},(_,i)=>'<iframe title="Frame '+i+'" src="/frame-'+i+'" width="220" height="160"></iframe>').join('')+'</div>');
      }
      if(/^\/frame-\d+$/.test(req.url)){
        served++;
        return res.writeHead(200,{'Content-Type':'text/html'}).end(
          '<!doctype html><img class="frame-photo" alt="Local photo" src="/photo.svg">');
      }
      return res.writeHead(404).end();
    });
    await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).once('error',reject));
    const origin='http://127.0.0.1:'+server.address().port;
    context=await chromium.launchPersistentContext(profile,{
      headless:true,channel:'chromium',executablePath:process.env.CHROMIUM||undefined,
      args:['--disable-extensions-except='+extension,'--load-extension='+extension],
      ignoreDefaultArgs:['--disable-extensions'],
    });
    const workerMatches=w=>w.url().startsWith('chrome-extension:')&&w.url().endsWith('/src/background.js');
    const worker=context.serviceWorkers().find(workerMatches)||await context.waitForEvent('serviceworker',{predicate:workerMatches,timeout:12000});
    await worker.evaluate(async origin=>{
      globalThis.__fixtureSettingsStarts=[];
      chrome.runtime.onMessage.addListener((message,sender)=>{
        if(message.type==='mfgx:getSettings'&&String(sender.url||'').startsWith(origin+'/'))
          globalThis.__fixtureSettingsStarts.push(sender.frameId);
      });
      await chrome.storage.local.set({hoverTools:false});
    },origin);
    const page=await context.newPage();
    await page.goto(origin+'/page',{waitUntil:'load'});
    assert.equal(served,13);
    const frame=page.frameLocator('iframe[title="Frame 0"]');
    const photo=frame.locator('.frame-photo');
    const childBar=frame.locator('#mfgx-hoverbar.mfgx-visible');
    const topBar=page.locator('#mfgx-hoverbar.mfgx-visible');
    const topPhoto=page.locator('#top-photo');
    await photo.hover();
    await page.waitForTimeout(220);
    assert.equal(await childBar.count(),0,'initial stored disable affects child document');
    await topPhoto.hover();
    await page.waitForTimeout(220);
    assert.equal(await topBar.count(),0,'initial stored disable affects top document');
    await worker.evaluate(()=>chrome.storage.local.set({hoverTools:true}));
    await photo.hover();
    await childBar.waitFor({timeout:7000});
    await topPhoto.hover();
    await topBar.waitFor({timeout:7000});
    await worker.evaluate(()=>chrome.storage.local.set({hoverTools:false}));
    await topBar.waitFor({state:'detached',timeout:7000});
    if(process.env.MFGX_EXPECT_LEGACY_STARTUP!=='1'){
      await worker.evaluate(()=>chrome.storage.local.remove('hoverTools'));
      await photo.hover();
      await childBar.waitFor({timeout:7000});
    }
    const calls=await worker.evaluate(()=>globalThis.__fixtureSettingsStarts);
    if(process.env.MFGX_EXPECT_LEGACY_STARTUP==='1'){
      assert.equal(new Set(calls).size,13);
    }else assert.deepEqual(calls,[],'content documents must not request settings from the service worker at startup');
    console.log(JSON.stringify({documents:served,contentStartupWorkerMessages:calls.length,initialOptOut:true,liveChanges:true,removedValueRestoresDefault:process.env.MFGX_EXPECT_LEGACY_STARTUP!=='1'}));
  }finally{
    await context?.close();
    if(server){
      server.closeAllConnections();
      await new Promise(resolve=>server.close(resolve));
    }
    assert.equal(path.dirname(await fs.realpath(profile)),parent);
    await fs.rm(profile,{recursive:true,force:true,maxRetries:3});
  }
})().catch(error=>{console.error(error);process.exitCode=1});
