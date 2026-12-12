'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createServer}=require('node:http');
const {createHash}=require('node:crypto');
const {chromium}=require('playwright');
const {readyPackagedWorker,unpackedExtensionId}=require(path.resolve('tools/content-frame-settings-browser.cjs'));
async function main(){
 const [runtime,slot,mode]=process.argv.slice(2);
 assert.ok(['baseline','candidate','natural-same'].includes(mode));
 const dir=await fs.mkdtemp(path.join(slot,'mediaforge-visibility-'));
 const hits=[],unexpected=[];
 const fixture='/authored-performance-sample?never-export=private-fixture-value';
 const server=createServer((req,res)=>{
   hits.push(req.url);
   if(req.url===fixture)return res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'})
     .end('<!doctype html><title>Authored Visibility Fixture</title><link rel="icon" href="data:,"><main>Known local page</main>');
   if(req.url==='/observation-payload')return res.writeHead(200,{'Content-Type':'text/plain','Cache-Control':'no-store'}).end('0123456789'.repeat(12));
   res.writeHead(404).end();
 });
 let context;
 try{
   await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).once('error',reject));
   const origin='http://127.0.0.1:'+server.address().port;
   context=await chromium.launchPersistentContext(path.join(dir,'profile'),{
     headless:true,chromiumSandbox:true,acceptDownloads:true,downloadsPath:path.join(dir,'downloads'),
     executablePath:process.env.CHROMIUM,args:['--load-extension='+runtime,'--disable-extensions-except='+runtime,
       '--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
   });
   context.setDefaultTimeout(12000);
   const opening=new Set(context.pages());
   await context.route(u=>u.protocol==="http:"||u.protocol==="https:",route=>{
      const u=new URL(route.request().url());
      if(u.origin===origin)return route.continue();
      let startup=false;try{startup=opening.has(route.request().frame().page());}catch{}
      if(!startup)unexpected.push(u.origin);
      return route.abort();
   });
   const manifest=JSON.parse(await fs.readFile(path.join(runtime,'manifest.json'),'utf8'));
   const worker=await readyPackagedWorker(context,manifest,unpackedExtensionId(runtime));
   const source=await context.newPage();
   await source.goto(origin+fixture);
   const panel=await context.newPage();
   await panel.goto(new URL('/sidepanel.html',worker.url()).href);
   await source.bringToFront();
   await panel.getByText('Authored Visibility Fixture',{exact:true}).waitFor();
   const [workshop]=await Promise.all([
     context.waitForEvent('page'),
     panel.getByRole('link',{name:/Script Workshop/u}).click(),
   ]);
   await workshop.waitForURL(u=>u.protocol==='chrome-extension:'&&u.pathname==='/workshop.html');
   await workshop.getByText('Workshop performance',{exact:true}).press('Enter');
   const start=workshop.getByRole('button',{name:'Measure the source tab',exact:true});
   const status=workshop.locator('#page-sample-status'),target=workshop.locator('#page-sample-target');
   const base=workshop.locator('#page-baseline-status'),comparison=workshop.locator('#page-sample-comparison');
   const states=[];
   const synthetic=process.env.MFGX_VISIBILITY_FIXTURE==='1';
   let cdp,world=null;
   if(synthetic){
     cdp=await context.newCDPSession(source);
     const worlds=[];
     cdp.on('Runtime.executionContextCreated',({context})=>worlds.push(context));
     await cdp.send('Runtime.enable');
     for(const item of worlds){
       const probe=await cdp.send('Runtime.evaluate',{contextId:item.id,expression:'globalThis.chrome?.runtime?.id',returnByValue:true});
       if(probe.result.value===new URL(worker.url()).hostname){world=item.id;break;}
     }
     assert.ok(world,'Synthetic visibility must reach only the exact authored fixture content world');
   }
   const focus=async(page,expected)=>{
     await page.bringToFront();
     if(synthetic){
       const code='Object.defineProperty(document,"visibilityState",{value:'+JSON.stringify(expected)+
         ',configurable:true});document.dispatchEvent(new Event("visibilitychange"));document.visibilityState';
       const check=await cdp.send('Runtime.evaluate',{contextId:world,expression:code,returnByValue:true});
       assert.equal(check.exceptionDetails,undefined);
       assert.equal(check.result.value,expected);
     }else await source.waitForFunction(v=>document.visibilityState===v,expected,{timeout:3500});
     states.push(expected);
   };
   const measure=async()=>{await focus(workshop,'hidden');await start.press('Enter');};
   assert.doesNotMatch(await target.textContent(),/authored-performance-sample|never-export/u);
   if(mode==='natural-same'){
     assert.equal(synthetic,false,'native measurement must not override visibility');
     await workshop.bringToFront();
     const actual=await source.evaluate(()=>document.visibilityState);
     assert.ok(['visible','hidden'].includes(actual));
     const prefix=actual==='visible'?'Source tab was visible':'Source tab was in the background';
     const finished=()=>status.getByText(new RegExp('^'+prefix)).waitFor();
     await start.press('Enter');await finished();
     await start.press('Enter');
     await status.getByText(/^Measuring the source tab/u).waitFor();
     await source.waitForTimeout(220);
     assert.equal(await source.evaluate(async()=>{const r=await fetch('/observation-payload',{cache:'no-store'});return (await r.text()).length;}),120);
     assert.equal(await source.evaluate(()=>document.visibilityState),actual);
     await finished();await comparison.waitFor();
     await base.getByText(/^Both samples had the same tab visibility/u).waitFor();
     const download=workshop.waitForEvent('download',{timeout:10000});
     await comparison.getByRole('button',{name:'Save comparison as JSON',exact:true}).press('Enter');
     const bytes=await fs.readFile(await(await download).path()),report=JSON.parse(bytes);
     assert.equal(report.visibility,actual);
     assert.equal(report.sampleDurationMs,3000);
     assert.deepEqual(report.metrics.find(row=>row.metric==='loads'),{metric:'loads',unit:'count',previous:0,current:1});
     assert.ok(report.metrics.find(row=>row.metric==='bytes')?.current>=120);
     assert.doesNotMatch(bytes.toString(),/private-fixture-value|observation-payload|127[.]0[.]0[.]1|tabId|scopeId|https?:/u);
     assert.deepEqual(hits,[fixture,'/observation-payload']);
     assert.deepEqual(unexpected,[]);
     console.log(JSON.stringify({mode,nativeVisibility:actual,syntheticVisibilityOnly:false,
      metrics:report.metrics,durationMs:3000,
      reportSha256:createHash('sha256').update(bytes).digest('hex'),offsite:0}));
     return;
   }
   await measure();
   if(mode==='baseline'){
     await status.getByText(/Page-level only/u).waitFor();
     await measure();
     await status.getByText(/^Measuring the source tab/u).waitFor();
     await workshop.waitForTimeout(700);
     await focus(source,'visible');
     await status.getByText(/Page-level only/u).waitFor();
     assert.equal(await comparison.isVisible(),true,'old build draws a comparison even when native visibility differed');
     assert.deepEqual(hits,[fixture]);assert.deepEqual(unexpected,[]);
     console.log(JSON.stringify({mode,states,syntheticVisibilityOnly:synthetic,oldMixedVisibilityReportedAsComparable:true,offsite:0}));
     return;
   }
   await status.getByText(/^Source tab was in the background/u).waitFor();
   await workshop.getByLabel('Give me time to switch to the source tab',{exact:true}).check();
   async function visible(){await measure();await focus(source,'visible');}
   await visible();
   await status.getByText(/^Source tab was visible/u).waitFor();
   await base.getByText(/^No comparison: one sample was visible/u).waitFor();
   assert.equal(await comparison.isVisible(),false,'hidden and visible samples cannot be exported as comparable');
   await visible();
   await source.waitForTimeout(1850);
   await focus(workshop,'hidden');
   await status.getByText(/^Source tab visibility changed/u).waitFor();
   await base.getByText(/^No comparison or baseline update/u).waitFor();
   assert.equal(await comparison.isVisible(),false,'mixed sample cannot replace clean baseline');
   await visible();
   await status.getByText(/^Source tab was visible/u).waitFor();
   await base.getByText(/^Both samples had the same tab visibility/u).waitFor();
   await comparison.waitFor();
   const download=workshop.waitForEvent('download',{timeout:10000});
   await comparison.getByRole('button',{name:'Save comparison as JSON',exact:true}).press('Enter');
   const bytes=await fs.readFile(await(await download).path()), report=JSON.parse(bytes);
   assert.equal(report.visibility,'visible');
   assert.equal(report.sampleDurationMs,3000);
   assert.equal(report.format,'mediaforge-page-comparison');
   assert.ok(report.metrics.length>0&&report.metrics.every(row=>Number.isFinite(row.previous)&&Number.isFinite(row.current)));
   assert.doesNotMatch(bytes.toString(),/private-fixture-value|127.0.0.1|tabId|scopeId|https?:/u);
   assert.deepEqual(hits,[fixture]);assert.deepEqual(unexpected,[]);
   console.log(JSON.stringify({mode,states,syntheticVisibilityOnly:synthetic,mismatchRefused:true,mixedNotPromoted:true,matchedExported:true,
     reportVisibility:report.visibility,reportMetricCount:report.metrics.length,durationMs:report.sampleDurationMs,
     reportSha256:createHash('sha256').update(bytes).digest('hex'),offsite:0}));
 }finally{
   await context?.close();
   server.closeAllConnections();
   if(server.listening)await new Promise(resolve=>server.close(resolve));
   assert.equal(path.dirname(await fs.realpath(dir)),await fs.realpath(slot));
   await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
 }
}
main().catch(error=>{console.error(error);process.exitCode=1});
