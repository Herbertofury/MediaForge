'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs/promises'), path=require('node:path'), os=require('node:os');
const {createHash}=require('node:crypto');
const {chromium}=require('playwright');
const live=process.env.MFGX_NASA_LIVE==='1';
const video=process.env.MFGX_NASA_VIDEO==='1';
const id=video?(live?'GSFC_20110617_LRO_m10794_Eclipse_Diviner':'172_ISS-Slosh'):'as11-40-5874';
const pageUrl='https://images.nasa.gov/details/'+id;
const assetHost='https://images-assets.nasa.gov';
const type=video?'video':'photo';
const base=assetHost+'/'+(video?'video':'image')+'/'+id+'/'+id;
const original=base+'~orig.'+(video?'mp4':'jpg');
const derivative=base+'~medium.'+(video?'mp4':'jpg');
const mime=video?'video/mp4':'image/jpeg';
const injected='https://images-assets.nasa.gov/image/other/other~orig.jpg';
const digest=b=>createHash('sha256').update(b).digest('hex');

(async()=>{
  const parent=path.resolve(process.env.MFGX_TEMP_ROOT||os.tmpdir());
  const work=await fs.mkdtemp(path.join(parent,'mfgx-nasa-'));
  const extension=process.env.MFGX_EXTENSION_DIR||path.resolve(__dirname,'..');
  let context;
  try{
    context=await chromium.launchPersistentContext(path.join(work,'profile'),{
      channel:'chromium',headless:true,executablePath:process.env.CHROMIUM||undefined,
      ignoreDefaultArgs:['--disable-extensions'],acceptDownloads:true,downloadsPath:path.join(work,'downloads'),
      args:['--disable-extensions-except='+extension,'--load-extension='+extension],
    });
    if(!live)await context.route('https://images.nasa.gov/**',r=>r.request().url()===pageUrl
      ?r.fulfill({contentType:'text/html',body:'<title>NASA owned fixture</title><meta property="og:image" content="'+derivative+
          '"><a href="'+injected+'">Different item</a><div class="dropdown-menu"><a href="'+derivative+
          '">Medium</a><a href="'+original.replace('https:','')+'">Original</a></div>'}):r.abort());
    if(!live||video)await context.route(assetHost+'/**',r=>!live||r.request().resourceType()==='media'?r.abort():r.continue());
    let worker=context.serviceWorkers().find(w=>w.url().endsWith('/src/background.js'));
    if(!worker)worker=await context.waitForEvent('serviceworker',{predicate:w=>w.url().endsWith('/src/background.js'),timeout:16000});
    const page=await context.newPage();
    await page.goto(pageUrl,{waitUntil:'domcontentloaded'});
    await page.locator('a[href*="~orig."]').filter({hasText:/Original/}).first().waitFor({timeout:20000,state:'attached'});
    // The serviceworker event can arrive before its extension APIs are
    // initialized in a cold browser. Wait only for readiness, never retry a scan.
    let tabId;
    for(let attempt=0;attempt<40;attempt++){
      tabId=await worker.evaluate(async url=>globalThis.chrome?.tabs?.query?
        (await chrome.tabs.query({url}))[0]?.id:undefined,pageUrl);
      if(Number.isInteger(tabId))break;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.ok(Number.isInteger(tabId),'the extension worker must see the fixture tab');
    for(const kind of ['mfgx:getFastPageState','mfgx:getPageState']){
      const result=await worker.evaluate(({tabId,kind})=>
        chrome.tabs.sendMessage(tabId,{type:kind,force:true},{frameId:0}),{tabId,kind});
      assert.equal(result.ok,true,result.error);
      assert.equal(result.records.filter(r=>r.url===original&&r.original&&r.type===type&&r.provider==='nasa-library').length,1);
      assert.equal(result.records.some(r=>r.url===derivative&&r.original),false);
      assert.equal(result.records.some(r=>r.url===injected&&r.provider==='nasa-library'),false);
      if(!live&&kind==='mfgx:getPageState')assert.ok(result.records.some(r=>r.url===derivative&&r.nasaDerivative));
    }
    if(live){
      const panel=await context.newPage();
      let premature=0;
      panel.on('request',r=>{if(r.url()===original&&r.method()==='GET')premature++;});
      await panel.goto(worker.url().split('/').slice(0,3).join('/')+'/sidepanel.html');
      await page.bringToFront();
      const card=panel.locator('.media-card').filter({has:panel.locator('.meta-chip[title="NASA-LIBRARY"]')})
        .filter({has:panel.locator('.meta-chip[title="ORIGINAL"]')});
      const button=card.getByRole('button',{name:'Download',exact:true});
      await button.waitFor({timeout:17000});
      await panel.locator('[data-quick=all]').click();
      const derivatives=panel.locator('.media-card').filter({has:panel.locator('.meta-chip[title="PREVIEW / DERIVATIVE"]')});
      if(!video)await derivatives.first().waitFor({timeout:12000});
      assert.equal(await derivatives.locator('input[data-select]:checked').count(),0);
      assert.equal(premature,0,'The panel must not fetch original bytes before the user downloads');
      await button.click();
      let saved;
      for(let i=0;!saved&&i<160;i++){
        saved=(await worker.evaluate(url=>chrome.downloads.search({url,state:'complete'}),original))[0];
        if(!saved)await new Promise(resolve=>setTimeout(resolve,150));
      }
      assert.ok(saved,'the clicked original landed on disk');
      const reference=await fetch(original,{redirect:'error'});
      assert.equal(reference.headers.get('content-type'),mime);
      const expected=Buffer.from(await reference.arrayBuffer()), observed=await fs.readFile(saved.filename);
      assert.equal(observed.compare(expected),0);
      console.log(JSON.stringify({nasaLive:true,id,type,bytes:observed.length,sha256:digest(observed),noOriginalReadBeforeClick:true,derivativeNotSelected:true}));
    }else console.log(JSON.stringify({live,id,originalDiscovery:true,type,sourceExact:original,fullVideoNotDownloaded:true}));
  }finally{
    await context?.close();
    assert.equal(path.dirname(await fs.realpath(work)),await fs.realpath(parent));
    await fs.rm(work,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
