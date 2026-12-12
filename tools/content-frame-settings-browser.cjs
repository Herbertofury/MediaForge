'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {tmpdir}=require('node:os');
const {createHash}=require('node:crypto');
const http=require('node:http');
const {setTimeout:delay}=require('node:timers/promises');

function unpackedExtensionId(directory, platform=process.platform){
  // Chromium crx_file/id_util: a keyless unpacked extension uses its absolute
  // path, with an uppercase drive letter and UTF-16 code units on Windows.
  const canonical=platform==='win32'?directory.replace(/^[a-z]:/u,c=>c.toUpperCase()):directory;
  const bytes=Buffer.from(canonical,platform==='win32'?'utf16le':'utf8');
  return createHash('sha256').update(bytes).digest('hex').slice(0,32)
    .replace(/[0-9a-f]/gu,c=>String.fromCharCode(97+Number.parseInt(c,16)));
}

async function readyPackagedWorker(context, manifest, id, {timeout=12000, interval=50}={}){
  const {name,version,background:{service_worker:script}}=manifest;
  assert.ok(name&&version&&!manifest.key&&script==='src/background.js'&&/^[a-p]{32}$/u.test(id),
    'Unexpected keyless settings-test package identity');
  const end=performance.now()+timeout;
  while(performance.now()<end){
    for(const worker of context.serviceWorkers()){
      const url=new URL(worker.url());
      if(url.protocol!=='chrome-extension:'||url.hostname!==id||url.pathname!=='/'+script)continue;
      const remaining=end-performance.now();
      if(remaining<=0)break;
      const timer=new AbortController();
      const probe=worker.evaluate(expected=>{
        const runtime=globalThis.chrome?.runtime, local=globalThis.chrome?.storage?.local;
        if(runtime?.id!==expected.id||typeof runtime.onMessage?.addListener!=='function'||
          typeof runtime.getManifest!=='function'||typeof local?.set!=='function')return false;
        const installed=runtime.getManifest();
        return installed.name===expected.name&&installed.version===expected.version&&
          installed.background?.service_worker===expected.script;
      },{id,name,version,script}).catch(()=>false);
      const ready=await Promise.race([probe,delay(remaining,false,{signal:timer.signal})]);
      timer.abort();
      if(ready&&performance.now()<end)return worker;
    }
    await delay(Math.min(interval,Math.max(0,end-performance.now())));
  }
  assert.fail('Packaged MediaForge settings worker did not expose its runtime and storage APIs before the startup deadline.');
}

async function main(){
  const {chromium}=require('playwright');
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
      args:['--disable-extensions-except='+extension,'--load-extension='+extension,
        '--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
      ignoreDefaultArgs:['--disable-extensions'],
    });
    const manifest=JSON.parse(await fs.readFile(path.join(extension,'manifest.json'),'utf8'));
    const worker=await readyPackagedWorker(context,manifest,unpackedExtensionId(extension));
    await worker.evaluate(async origin=>{
      globalThis.__fixtureSettingsStarts=[];
      chrome.runtime.onMessage.addListener((message,sender)=>{
        if(message.type==='mfgx:getSettings'&&String(sender.url||'').startsWith(origin+'/'))
          globalThis.__fixtureSettingsStarts.push(sender.frameId);
      });
      await chrome.storage.local.set({hoverTools:false});
    },origin);
    const page=await context.newPage();
    const storageStartup=process.env.MFGX_CHECK_STORAGE_STARTUP;
    let cdp,settingsReadBreakpoint,settingsReads=0,resumeError;
    if(storageStartup!==undefined){
      assert.ok(['0','13'].includes(storageStartup),'Expect 0 lazy or 13 eager exact-package reads.');
      const source=(await fs.readFile(path.join(extension,'src/content.js'),'utf8')).split(/\r?\n/);
      const line=source.findIndex(row=>row.includes('chrome.storage?.local?.get(contentDefaults)'));
      assert.ok(line>=0,'Measure the exact frame settings read in the unmodified package.');
      cdp=await context.newCDPSession(page);
      await cdp.send('Debugger.enable');
      ({breakpointId:settingsReadBreakpoint}=await cdp.send('Debugger.setBreakpointByUrl',{
        lineNumber:line,url:'chrome-extension://'+new URL(worker.url()).hostname+'/src/content.js',
      }));
      cdp.on('Debugger.paused',event=>{
        if(event.hitBreakpoints?.includes(settingsReadBreakpoint))settingsReads++;
        void cdp.send('Debugger.resume').catch(error=>{resumeError=error;});
      });
    }
    await page.goto(origin+'/page',{waitUntil:'load'});
    assert.equal(served,13);
    if(cdp)assert.equal(settingsReads,Number(storageStartup),'opening a page should not read preferences in untouched frames');
    const frame=page.frameLocator('iframe[title="Frame 0"]');
    const photo=frame.locator('.frame-photo');
    const childBar=frame.locator('#mfgx-hoverbar.mfgx-visible');
    const topBar=page.locator('#mfgx-hoverbar.mfgx-visible');
    const topPhoto=page.locator('#top-photo');
    if(cdp){
      await page.getByRole('heading',{name:'Workspace',exact:true}).hover();
      await page.waitForTimeout(140);
      assert.equal(settingsReads,Number(storageStartup),'hovering non-media content should not read preferences');
    }
    await photo.hover();
    await page.waitForTimeout(220);
    assert.equal(await childBar.count(),0,'initial stored disable affects child document');
    if(cdp)assert.equal(settingsReads,storageStartup==='0'?1:13,'first child media hover reads exactly once');
    await topPhoto.hover();
    await page.waitForTimeout(220);
    assert.equal(await topBar.count(),0,'initial stored disable affects top document');
    if(cdp)assert.equal(settingsReads,storageStartup==='0'?2:13,'first top media hover reads exactly once');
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
    if(cdp){
      assert.equal(resumeError,undefined);
      assert.equal(settingsReads,storageStartup==='0'?2:13,'repeat hovers and preference edits need no extra read');
      await cdp.detach();
    }
    console.log(JSON.stringify({documents:served,contentStartupWorkerMessages:calls.length,
      ...(cdp?{localSettingsReadsAtPageLoad:Number(storageStartup),localSettingsReadsAfterHovers:settingsReads}:{}),
      initialOptOut:true,liveChanges:true,removedValueRestoresDefault:process.env.MFGX_EXPECT_LEGACY_STARTUP!=='1'}));
  }finally{
    await context?.close();
    if(server){
      server.closeAllConnections();
      await new Promise(resolve=>server.close(resolve));
    }
    assert.equal(path.dirname(await fs.realpath(profile)),parent);
    await fs.rm(profile,{recursive:true,force:true,maxRetries:3});
  }
}

module.exports={readyPackagedWorker,unpackedExtensionId};
if(require.main===module)main().catch(error=>{console.error(error);process.exitCode=1});
