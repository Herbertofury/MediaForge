'use strict';
// Opt-in acceptance benchmark. Always install a local/disposable Chromium profile.
// Page timings start after navigation, not browser launch. Heap is the sidebar's
// JS heap, not whole-browser RSS. Timings are evidence, not pass/fail budgets.
const assert=require('node:assert/strict'), fs=require('node:fs/promises'),http=require('node:http'),
 path=require('node:path'),os=require('node:os');
const {chromium}=require('playwright');
const COUNT=20000, ITERATIONS=5;
const thumbnail='<svg xmlns="http://www.w3.org/2000/svg" width="512" height="288"><rect width="512" height="288" fill="#5163a4"/></svg>';
const light=('<div class="decor"><span>Fixture content</span></div>').repeat(2400);
const main='<article><img src="/feature.svg" width="512" height="288" alt="Feature"></article>';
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
 const server=http.createServer((req,res)=>{
  if(req.url==='/')return res.writeHead(200,{'Content-Type':'text/html'}).end(fixture);
  if(req.url==='/frame')return res.writeHead(200,{'Content-Type':'text/html'}).end(sub);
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
  await worker.evaluate(()=>chrome.storage.local.set({autoProbeSizes:false}));
  const id=await worker.evaluate(async url=>(await chrome.tabs.query({url}))[0]?.id,origin+'/');
  assert.ok(id);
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
  const cdp=await context.newCDPSession(panel);
  await cdp.send('Performance.enable');
  const heap=async()=>Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m=>[m.name,m.value])).JSHeapUsedSize;
  const before=await heap();
  const metrics=await panel.evaluate(({origin,count,iterations})=>{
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
   return {seed,results,terms,tieOrder};
  },{origin,count:COUNT,iterations:ITERATIONS});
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
  assert.ok(before>0&&after>0,'expected the Chromium sidebar heap metrics');
  console.log(JSON.stringify({
   sidebarJsHeapBeforeBytes:before,sidebarJsHeapAfterBytes:after,
   warmSamples:ITERATIONS-1,domFixture:2400,firstFastQueryMs:tenth(reads[0].initial),
   warmFastMedianMs:tenth(med(reads.slice(1).map(r=>r.initial))),
   firstForcedFrameDiscoveryMs:tenth(reads[0].deep),warmForcedFrameDiscoveryMedianMs:tenth(med(reads.slice(1).map(r=>r.deep))),
   verifiedDiscoveredMedia:4,uiRecordCount:COUNT,uiPrepareMs:tenth(metrics.seed),
   warmNarrowFilterMedianMs:tenth(med(metrics.results.slice(1).filter(r=>r.narrow).map(r=>r.ms))),
   warmAllFilterMedianMs:tenth(med(metrics.results.slice(1).filter(r=>!r.narrow).map(r=>r.ms))),
   maxMounted:Math.max(...metrics.results.map(r=>r.mounted))
  }));
 }finally{
  await context?.close();
  server.closeAllConnections();
  await new Promise(r=>server.close(r));
  assert.equal(path.dirname(await fs.realpath(work)),parent);
  await fs.rm(work,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
