'use strict';
// Opt-in acceptance benchmark. Always install a local/disposable Chromium profile.
// Page timings start after navigation, not browser launch. Heap is the sidebar's
// JS heap, not whole-browser RSS. Timings are evidence, not pass/fail budgets.
const assert=require('node:assert/strict'), fs=require('node:fs/promises'),http=require('node:http'),
 path=require('node:path'),os=require('node:os');
const {chromium}=require('playwright');
const {gzipSync}=require('node:zlib');
const COUNT=20000, ITERATIONS=5;
const thumbnail='<svg xmlns="http://www.w3.org/2000/svg" width="512" height="288"><rect width="512" height="288" fill="#5163a4"/></svg>';
const light=('<div class="decor"><span>Fixture content</span></div>').repeat(2400);
const main='<input aria-label="Resource test input"><header><img src="/brand-logo.svg" width="20" height="20" alt="Brand logo"></header><article><img src="/feature.svg" width="512" height="288" alt="Feature"></article>';
const sub='<img src="/frame.svg" width="512" height="288" alt="Framed">';
const fixture='<title>Discovery benchmark</title><style>.art{background-image:url(/style.svg);width:200px;height:120px}</style><main>'+
 main+'<div class="art"></div><div id="host"></div><iframe src="/frame" title="Frame"></iframe>'+light+
 '</main><script>document.querySelector("#host").attachShadow({mode:"open"}).innerHTML='+
 JSON.stringify('<img src="/shadow.svg" width="512" height="288" alt="Shadow">')+'</script>';
const med=items=>[...items].sort((a,b)=>a-b)[Math.floor(items.length/2)];
const tenth=n=>Math.round(n*10)/10;

(async()=>{
 const parent=await fs.realpath(process.env.MFGX_TEMP_ROOT||os.tmpdir());
 const work=await fs.mkdtemp(path.join(parent,'mfgx-browser-scale-'));
 const extension=await fs.realpath(process.env.MFGX_EXTENSION_DIR||path.resolve(__dirname,'..'));
 const encodedBody=thumbnail.replace('</svg>','<desc>'+'Exact original body '.repeat(1250)+'</desc></svg>');
 const encoded=gzipSync(encodedBody);
 let sizeFixtureCalls=0;
 const server=http.createServer((req,res)=>{
  if(req.url==='/')return res.writeHead(200,{'Content-Type':'text/html'}).end(fixture);
  if(req.url==='/frame')return res.writeHead(200,{'Content-Type':'text/html'}).end(sub);
  if(req.url==='/exact-size.svg'){
   sizeFixtureCalls++;
   return res.writeHead(200,{'Content-Type':'image/svg+xml','Content-Encoding':'gzip','Cache-Control':'no-store','Access-Control-Allow-Origin':'*',
     ...(sizeFixtureCalls===1?{'Timing-Allow-Origin':'*'}:{})}).end(encoded);
  }
  if(req.url==='/partial-size.svg'){
   return res.writeHead(206,{'Content-Type':'image/svg+xml','Content-Range':'bytes 0-31/25131'}).end(encodedBody.slice(0,32));
  }
  if(req.url==='/extensionless-art')return res.writeHead(200,{'Content-Type':'image/svg+xml'}).end(thumbnail);
  if(/^\/noise\.json\?n=\d+$/.test(req.url))return res.writeHead(200,{'Content-Type':'application/json'}).end('{}');
  if(req.url==='/feature.svg')return res.writeHead(200,{'Content-Type':'image/svg+xml'}).end(thumbnail.replace('</svg>','<desc>'+'Full-size fixture media '.repeat(500)+'</desc></svg>'));
  if(/\.svg(?:$|\?)/.test(req.url))return res.writeHead(200,{'Content-Type':'image/svg+xml'}).end(thumbnail);
  res.writeHead(404).end();
 });
 let context;
 try{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port;
  context=await chromium.launchPersistentContext(path.join(work,'profile'),{
   channel:'chromium',headless:true,executablePath:process.env.CHROMIUM||undefined,
   ignoreDefaultArgs:['--disable-extensions'],args:['--disable-extensions-except='+extension,'--load-extension='+extension]
  });
  const matches=w=>w.url().endsWith('/src/background.js')&&w.url().startsWith('chrome-extension://');
  const worker=context.serviceWorkers().find(matches)||await context.waitForEvent('serviceworker',{predicate:matches,timeout:18000});
  const source=await context.newPage();
  await source.goto(origin);
  await source.evaluate(async()=>{
   await Promise.all([
    fetch('/network-only.svg').then(r=>r.text()),
    ...Array.from({length:32},(_,i)=>fetch('/noise.json?n='+i).then(r=>r.json())),
    new Promise((resolve,reject)=>{const image=new Image();image.onload=()=>resolve();image.onerror=reject;image.src='/extensionless-art';})
   ]);
   assertRuns();
   function assertRuns(){
    if(performance.getEntriesByType('resource').filter(r=>r.name.includes('/noise.json?')).length!==32)
      throw Error('Noise timing observations must really have occurred');
   }
  });
  await worker.evaluate(()=>chrome.storage.local.set({autoProbeSizes:false}));
  const id=await worker.evaluate(async url=>(await chrome.tabs.query({url}))[0]?.id,origin+'/');
  assert.ok(id);
  const timingUrl='http://localhost:'+server.address().port+'/exact-size.svg';
  const timing=()=>source.evaluate(async url=>{
   await fetch(url,{mode:'cors',cache:'no-store'}).then(response=>response.arrayBuffer());
   const deadline=performance.now()+3000;
   return new Promise((resolve,reject)=>{
    const read=()=>{
     const rows=performance.getEntriesByName(url,'resource');
     if(rows.length>Number(window.__mfgxFixtureTimingCount||0)){
      window.__mfgxFixtureTimingCount=rows.length;
      const entry=rows.at(-1);
      return resolve({bytes:entry.decodedBodySize,encoded:entry.encodedBodySize,transfer:entry.transferSize});
     }
     if(performance.now()>deadline)return reject(Error('Browser did not expose a resource timing entry'));
     setTimeout(read,10);
    };
    read();
   });
  }, timingUrl);
  const observedSize=(url=timingUrl)=>worker.evaluate(async({id,url})=>{
   const state=await chrome.tabs.sendMessage(id,{type:'mfgx:getPageState',force:true},{frameId:0});
   return state.records.find(record=>record.url===url)?.sizeBytes;
  },{id,url});
  const measured=await timing();
  assert.equal(measured.bytes,Buffer.byteLength(encodedBody));
  assert.equal(measured.encoded,encoded.length);
  assert.notEqual(measured.transfer,measured.bytes);
  assert.equal(await observedSize(),measured.bytes,'size must be the exact decoded payload, not network-transfer bytes');
  const opaque=await timing();
  assert.deepEqual(opaque,{bytes:0,encoded:0,transfer:0},'later no-TAO response hides measurements');
  assert.equal(await observedSize(),measured.bytes,'a later unknown size cannot overwrite known exact bytes');
  assert.equal(sizeFixtureCalls,2,'media discovery made no extra request');
  const partialUrl=origin+'/partial-size.svg';
  const partial=await source.evaluate(async url=>{
   const response=await fetch(url,{headers:{Range:'bytes=0-31'}});
   const body=await response.arrayBuffer();
   return [response.status,body.byteLength];
  },partialUrl);
  assert.deepEqual(partial,[206,32]);
  await source.waitForFunction(url=>performance.getEntriesByName(url,'resource').some(r=>r.responseStatus===206&&r.decodedBodySize===32),partialUrl);
  assert.equal(await observedSize(partialUrl),0,'partial response is not the whole asset size');
  console.log('Media resource sizes: decoded bytes verified; opaque repeats preserve size and partial responses stay unknown.');
  if(process.env.MFGX_RESOURCE_BURST==='1'){
   await source.evaluate(async()=>{
    for(let start=0;start<360;start+=24){
     await Promise.all(Array.from({length:24},(_,offset)=>fetch('/timed-burst.svg?i='+(start+offset)).then(r=>r.text())));
    }
   });
  }
  const reads=await worker.evaluate(async({id,iterations})=>{
   const results=[];
   for(let i=0;i<iterations;i++){
    const start=performance.now();
    const fast=await chrome.tabs.sendMessage(id,{type:'mfgx:getFastPageState'},{frameId:0});
    const initial=performance.now()-start;
    const deepStart=performance.now();
    const frames=await chrome.scripting.executeScript({target:{tabId:id,allFrames:true},func:()=>true});
    const pages=await Promise.all(frames.map(({frameId})=>chrome.tabs.sendMessage(id,{type:'mfgx:getPageState',force:true},{frameId})));
    results.push({initial,deep:performance.now()-deepStart,fast:fast.records.map(r=>r.url),
      files:[...new Set(pages.flatMap(page=>page.records.map(r=>r.url)))]});
   }
   return results;
  },{id,iterations:ITERATIONS});
  for(const r of reads){
   assert.ok(r.fast.includes(origin+'/feature.svg'));
   for(const file of ['feature.svg','frame.svg','style.svg','shadow.svg'])assert.ok(r.files.includes(origin+'/'+file),file);
  }
  const panel=await context.newPage();
  await panel.goto(new URL('/sidepanel.html',worker.url()).href);
  await source.bringToFront();
  await panel.waitForFunction(()=>document.querySelector('#pageMeta')?.textContent.includes('deep scan complete'));
  const observed=await panel.evaluate(()=>records.map(rec=>rec.url));
  for(const file of ['feature.svg','frame.svg','style.svg','shadow.svg'])
   assert.ok(observed.includes(origin+'/'+file),'sidebar deep scan missed '+file);
  // Hold only delivery of the genuine background scan result so the fixture
  // can interact with the visible instant lane before deep discovery merges.
  await panel.evaluate(()=>{
   const original=sendRuntime;
   let release;
   const gate=new Promise(resolve=>{release=resolve;});
   window.releaseFixtureDiscovery=()=>{sendRuntime=original;release();};
   sendRuntime=message=>{
    const result=original(message);
    return message.type==='mfgx:scanTab'?Promise.all([result,gate]).then(([state])=>state):result;
   };
  });
  await panel.locator('[data-quick=smart]').click();
  await panel.locator('#refresh').click();
  await panel.getByText(/instant content.*deep scan finishing/).waitFor();
  const feature=panel.locator('.media-card').filter({hasText:'/feature.svg'}).locator('input[data-select]');
  await feature.waitFor({state:'attached',timeout:5000});
  assert.equal(await panel.evaluate(url=>records.some(rec=>rec.url===url),origin+'/network-only.svg'),false,
    'the instant lane must not wait for or sweep the resource cache');
  await feature.focus();
  if(!await feature.isChecked())await panel.keyboard.press('Space');
  assert.equal(await feature.isChecked(),true);
  await panel.keyboard.press('Space');
  assert.equal(await feature.isChecked(),false);
  await panel.evaluate(()=>window.releaseFixtureDiscovery());
  await panel.getByText(/deep scan complete/).waitFor();
  const discovered=await panel.evaluate(()=>({
   records:records.map(({url,source})=>({url,source})),
   visible:visibleRecords.map(rec=>rec.url),
   selected:[...selected].map(id=>recordById.get(id)?.url)
  }));
  for(const file of ['feature.svg','frame.svg','style.svg','shadow.svg','network-only.svg'])
   assert.equal(discovered.records.filter(rec=>rec.url===origin+'/'+file).length,1,'one merged row for '+file);
  assert.match(discovered.records.find(rec=>rec.url===origin+'/network-only.svg').source,/network/);
  assert.equal(discovered.records.filter(rec=>rec.url===origin+'/extensionless-art').length,1);
  assert.equal(discovered.records.some(rec=>rec.url.includes('/noise.json?')),false);
  console.log('Media resource filtering: actual generic fetch noise omitted; detached extensionless image and fetched-only SVG retained.');
  if(process.env.MFGX_RESOURCE_BURST==='1'){
   const wanted=Array.from({length:360},(_,i)=>origin+'/timed-burst.svg?i='+i).sort();
   const got=discovered.records.map(row=>row.url).filter(url=>url.startsWith(origin+'/timed-burst.svg?')).sort();
   assert.deepEqual(got,wanted,'bounded discovery keeps every fetched-only source beyond a timing-buffer-sized burst');
   await source.bringToFront();
   const turn=source.getByRole('textbox',{name:'Resource test input'});
   const live=worker.evaluate(async id=>{
    const opts={target:{tabId:id,frameIds:[0]}};
    const trace=await chrome.scripting.executeScript({...opts,func:()=>{
      const scheduler=globalThis.scheduler;
      if(typeof scheduler?.yield!=='function')return false;
      const original=Object.getOwnPropertyDescriptor(scheduler,'yield');
      const run=scheduler.yield;
      globalThis.__fixtureYieldCount=0;
      Object.defineProperty(scheduler,'yield',{configurable:true,value:()=>{globalThis.__fixtureYieldCount++;return run.call(scheduler);}});
      globalThis.__stopYieldFixture=()=>{
        if(original)Object.defineProperty(scheduler,'yield',original);
        else delete scheduler.yield;
        const count=globalThis.__fixtureYieldCount;
        delete globalThis.__fixtureYieldCount;delete globalThis.__stopYieldFixture;
        return count;
      };
      return true;
    }});
    let yieldCount=null,result;
    try {result=await chrome.tabs.sendMessage(id,{type:'mfgx:getPageState',force:true},{frameId:0});}
    finally {
      if(trace[0]?.result===true){
        const stopped=await chrome.scripting.executeScript({...opts,func:()=>globalThis.__stopYieldFixture()});
        yieldCount=stopped[0]?.result;
      }
    }
    return {records:result.records,yieldCount};
   },id);
   await turn.press('a');
   const checked=await live;
   assert.equal(await turn.inputValue(),'a');
   assert.deepEqual(checked.records.map(rec=>rec.url).filter(url=>url.startsWith(origin+'/timed-burst.svg?')).sort(),wanted);
   console.log('Media resource slices: both deep passes retained 360 exact fetched-only sources and accepted real browser input.');
   console.log(JSON.stringify({explicitDeepScanSchedulerYields:checked.yieldCount}));
  }
  assert.ok(discovered.visible.includes(origin+'/feature.svg'),'Best Content retains visible feature');
  assert.ok(!discovered.visible.includes(origin+'/brand-logo.svg'),'Best Content hides fixture chrome');
  assert.ok(!discovered.selected.includes(origin+'/feature.svg'),'explicit deselection survives deep merge');
  await panel.locator('[data-quick=all]').click();
  await panel.locator('.media-card').filter({hasText:'/brand-logo.svg'}).waitFor();
  assert.equal(await feature.isChecked(),false,'All Media must not restore the removed selection');
  console.log('Media discovery continuity: instant deselection survives exact deep frame, shadow, stylesheet and resource merge; Best Content and All Media preserve distinct views.');
  if(process.env.MFGX_ROUTE_RACE==='1'){
   const children=await worker.evaluate(id=>chrome.scripting.executeScript({target:{tabId:id,allFrames:true},func:()=>location.pathname}),id);
   const child=children.find(frame=>frame.result==='/frame');
   assert.ok(child,'the test must include a real iframe');
   const frame=source.frames().find(candidate=>candidate.url()===origin+'/frame');
   assert.ok(frame);
   await frame.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<span>ordinary frame content</span>'.repeat(500)));
   for(const [target,change,returnToSameURL] of [[0,'/changed-route',false],[child.frameId,'/changed-frame',false],[0,'/changed-route',true]]){
   const installed=await worker.evaluate(async ({id,target})=>(await chrome.scripting.executeScript({target:{tabId:id,frameIds:[target]},func:()=>{
    if(typeof globalThis.scheduler?.yield!=='function')return false;
    const previous=Object.getOwnPropertyDescriptor(scheduler,'yield'),original=scheduler.yield;
    let signal;
    const gate=new Promise(resolve=>{signal=resolve;});
    globalThis.__routeTestPaused=false;
    globalThis.__releaseRouteTest=()=>{
      if(previous)Object.defineProperty(scheduler,'yield',previous);else delete scheduler.yield;
      delete globalThis.__routeTestPaused;delete globalThis.__releaseRouteTest;
      signal();
    };
    Object.defineProperty(scheduler,'yield',{configurable:true,value:()=>{
      if(!globalThis.__routeTestPaused){globalThis.__routeTestPaused=true;return gate;}
      return original.call(scheduler);
    }});
    return true;
   }}))[0]?.result,{id,target});
   assert.ok(installed,'routing fixture requires the browser scheduler');
   try{
    const pending=panel.evaluate(id=>sendRuntime({type:'mfgx:scanTab',tabId:id}),id);
    const deadline=Date.now()+6500;
    while(Date.now()<deadline){
     const paused=await worker.evaluate(async ({id,target})=>(await chrome.scripting.executeScript({target:{tabId:id,frameIds:[target]},
       func:()=>globalThis.__routeTestPaused===true}))[0]?.result,{id,target});
     if(paused)break;
     await new Promise(resolve=>setTimeout(resolve,30));
    }
    const paused=await worker.evaluate(async ({id,target})=>(await chrome.scripting.executeScript({target:{tabId:id,frameIds:[target]},
      func:()=>globalThis.__routeTestPaused===true}))[0]?.result,{id,target});
    assert.equal(paused,true,'discovery must start before the real route transition');
    const selectedFrame=target===0?source:source.frames().find(frame=>frame.url()===origin+'/frame');
    assert.ok(selectedFrame);
    const mediaName=change.slice(1)+'.svg';
    await selectedFrame.evaluate(({change,mediaName,returnToSameURL})=>{
     if(returnToSameURL){history.pushState({fixture:2},'','/temporary-route');history.replaceState({fixture:3},'',change);return;}
     history.pushState({fixture:1},'',change);
     const link=document.createElement('a');link.href='/'+mediaName;link.textContent='New route original';
     document.body.append(link);
    },{change,mediaName,returnToSameURL});
    await worker.evaluate(({id,target})=>chrome.scripting.executeScript({target:{tabId:id,frameIds:[target]},func:()=>globalThis.__releaseRouteTest?.()}),{id,target});
    assert.deepEqual(await pending,{ok:false,reason:'page-changed'},'the stale reply cannot include any cross-route rows');
    const next=await panel.evaluate(id=>sendRuntime({type:'mfgx:scanTab',tabId:id}),id);
    assert.ok(next.ok);
    assert.ok(next.records.some(record=>record.url===origin+'/'+mediaName&&record.frameUrl===origin+change));
   }finally{
    await worker.evaluate(({id,target})=>chrome.scripting.executeScript({target:{tabId:id,frameIds:[target]},func:()=>globalThis.__releaseRouteTest?.()}),{id,target});
   }
   }
   console.log('Media route isolation: active top and child route changes returned no mixed rows; fresh scans found the new routes.');
   console.log('Media route cancellation: transient leave and return cannot publish a stale snapshot.');
  }
  const cdp=await context.newCDPSession(panel);
  await cdp.send('Performance.enable');
  const heap=async()=>Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m=>[m.name,m.value])).JSHeapUsedSize;
  const retained=process.env.MFGX_RETAINED_HEAP==='1';
  const collectedHeap=async()=>{
   await cdp.send('HeapProfiler.collectGarbage');
   return heap();
  };
  const before=await heap();
  const retainedBefore=retained?await collectedHeap():null;
  const metrics=await panel.evaluate(async ({origin,count,iterations,sortBench})=>{
   const preparedStart=performance.now();
   records=Array.from({length:count},(_,i)=>prepareRecord({
    type:'photo',url:origin+'/sample.svg?i='+i,filename:'sample-'+String(i).padStart(5,'0')+'.svg',
    title:i%10===0?'target archive':'other archive',source:'img',width:512,height:288
   }));
   recordById=new Map(records.map(rec=>[recordId(rec),rec]));
   quickMode='all';
   document.querySelector('#sortSelect').value='name';
   selected.clear();
   setSelection(recordId(records[1]),true);
   const chosen=recordId(records[1]);
   reconcileRenderedCards(0);
   const seed=performance.now()-preparedStart;
   const results=[];
   for(let i=0;i<iterations;i++){
    const narrow=i%2===0;
    document.querySelector('#searchInput').value=narrow?'target':'';
    const t=performance.now();
    render();
    results.push({ms:performance.now()-t,length:visibleRecords.length,mounted:list.querySelectorAll('.media-card').length,
      first:visibleRecords[0]?.filename,last:visibleRecords.at(-1)?.filename,narrow,keptSelection:selected.has(chosen)});
   }
   const global=/^sample-/g, sticky=/^sample-/y;
   const terms=[global,sticky,global].map(re=>{
    document.querySelector('#searchInput').value=re.toString();
    render();
    return visibleRecords.length;
   });
   const pair=[{url:'a',width:0},{url:'b',width:12},{url:'c',width:12},{url:'d',width:0}];
   document.querySelector('#sortSelect').value='width-desc';
   const tieOrder=sortRecords([...pair]).map(rec=>rec.url);
   const sorts={};
   if(sortBench){
    const fixture=Array.from({length:count},(_,i)=>({
      url:origin+'/order/'+((i*8191)%count),_file:'sample-'+(i%1319)+'.png',
      type:['photo','video','gif'][i%3],sizeBytes:i%7?(i*8191)%10000:0,
      width:i%9?100+(i*37)%103:0,height:i%4?100+(i*53)%127:0,_pixels:i%7?(i*97)%16384:0,
      _class:{score:i%13},globalPosition:(i*8191)%count,contentPriority:i%7,viewportDistance:i%12,
    }));
    const select=document.querySelector('#sortSelect');
    const lanes=[...select.options].map(option=>[option.value,'all']);
    lanes.push(['position','smart']);
    for(const [mode,lane] of lanes){
      select.value=mode;quickMode=lane;
      sortRecords(fixture.slice());
      const times=[];
      let sorted;
      for(let i=0;i<9;i++){
       const input=fixture.slice(),started=performance.now();
       sorted=sortRecords(input);
       times.push(performance.now()-started);
      }
      const data=new TextEncoder().encode(sorted.map(rec=>rec.url.slice(rec.url.lastIndexOf('/')+1)).join(','));
      const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',data))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
      sorts[mode+'-'+lane]={hash,times};
    }
   }
   return {seed,results,terms,tieOrder,sorts};
  },{origin,count:COUNT,iterations:ITERATIONS,sortBench:process.env.MFGX_SORT_BENCH==='1'});
  assert.deepEqual(metrics.terms,[COUNT,COUNT,COUNT],'global and sticky search match each card independently');
  assert.deepEqual(metrics.tieOrder,['b','c','a','d'],'sort ties stay stable and missing widths remain last');
  for(const row of metrics.results){
   assert.equal(row.length,row.narrow?COUNT/10:COUNT);
   assert.equal(row.keptSelection,true);
   assert.equal(row.first,'sample-00000.svg');
   assert.equal(row.last,row.narrow?'sample-19990.svg':'sample-19999.svg');
   assert.ok(row.mounted>0&&row.mounted<COUNT/10);
  }
  const after=await heap();
  const retainedAfter=retained?await collectedHeap():null;
  assert.ok(before>0&&after>0,'expected the Chromium sidebar heap metrics');
  if(retained)assert.ok(retainedBefore>0&&retainedAfter>0,'expected post-collection sidebar memory metrics');
  console.log(JSON.stringify({
   sidebarJsHeapBeforeBytes:before,sidebarJsHeapAfterBytes:after,
   ...(retained?{sidebarJsHeapAfterCollectionBeforeBytes:retainedBefore,sidebarJsHeapAfterCollectionBytes:retainedAfter}:{}),
   warmSamples:ITERATIONS-1,domFixture:2400,firstFastQueryMs:tenth(reads[0].initial),
   warmFastMedianMs:tenth(med(reads.slice(1).map(r=>r.initial))),
   firstForcedFrameDiscoveryMs:tenth(reads[0].deep),warmForcedFrameDiscoveryMedianMs:tenth(med(reads.slice(1).map(r=>r.deep))),
   verifiedDiscoveredMedia:5,uiRecordCount:COUNT,uiPrepareMs:tenth(metrics.seed),
   warmNarrowFilterMedianMs:tenth(med(metrics.results.slice(1).filter(r=>r.narrow).map(r=>r.ms))),
   warmAllFilterMedianMs:tenth(med(metrics.results.slice(1).filter(r=>!r.narrow).map(r=>r.ms))),
   maxMounted:Math.max(...metrics.results.map(r=>r.mounted)),
   ...(Object.keys(metrics.sorts).length?{stableSort:Object.fromEntries(Object.entries(metrics.sorts).map(([key,{hash,times}])=>[key,{hash,medianMs:tenth(med(times))}]))}:{})
  }));
 }finally{
  await context?.close();
  server.closeAllConnections();
  await new Promise(r=>server.close(r));
  assert.equal(path.dirname(await fs.realpath(work)),parent);
  await fs.rm(work,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
