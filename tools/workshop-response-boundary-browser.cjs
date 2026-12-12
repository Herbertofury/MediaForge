'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {createServer}=require('node:http'),{createHash}=require('node:crypto'),{chromium}=require('playwright');
const {readyPackagedWorker,unpackedExtensionId}=require('./content-frame-settings-browser.cjs');
const sha=x=>createHash('sha256').update(x).digest('hex');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const bytes={carry:Buffer.alloc(96,17),inside:Buffer.alloc(128,23),late:Buffer.alloc(160,31)};
const page='<!doctype html><title>Authored response timing</title><link rel="icon" href="data:,"><main>Local response fixture</main>';
async function main(){
 const [mode,rt,root,exe]=process.argv.slice(2);
 assert.ok(['baseline','candidate'].includes(mode));
 const manifest=JSON.parse(await fs.readFile(path.join(rt,'manifest.json'),'utf8'));
 const sessions=[],offsite=[],requests=new Map(),delayed=new Map();
 const server=createServer((req,res)=>{
  const u=new URL(req.url,'http://localhost');
  if(u.pathname==='/')return res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'}).end(page);
  const m=/^\/asset\/(carry|inside|late)$/u.exec(u.pathname),id=u.searchParams.get('q');
  if(req.method!=='GET'||!m||!id)return res.writeHead(404).end();
  const k=m[1],list=requests.get(id)||[];
  list.push(k);requests.set(id,list);
  const send=()=>res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store','Content-Length':bytes[k].length}).end(bytes[k]);
  if(k==='inside')return send();
  delayed.set(id+':'+k,send);
 });
 try{
  await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).once('error',reject));
  const origin='http://127.0.0.1:'+server.address().port;
  async function lane(isApp){
   const profile=await fs.mkdtemp(path.join(root,isApp?'app-':'bare-'));sessions.push(profile);
   const context=await chromium.launchPersistentContext(profile,{
    executablePath:exe,headless:true,chromiumSandbox:true,acceptDownloads:true,
    args:[isApp?'--load-extension='+rt:'--disable-extensions',...(isApp?['--disable-extensions-except='+rt]:[]),
     '--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
   });
   context.setDefaultTimeout(12000);
   const opening=new Set(context.pages());
   await context.route(/^https?:\/\//u,r=>{
    const address=new URL(r.request().url());
    if(address.origin===origin)return r.continue();
    let initial=false;try{initial=opening.has(r.request().frame().page());}catch{}
    if(!initial)offsite.push(address.origin);
    return r.abort();
   });
   const site=await context.newPage();
   await site.goto(origin+'/?response-attribution-private-path');
   let workshop;
   if(isApp){
    const worker=await readyPackagedWorker(context,manifest,unpackedExtensionId(rt));
    const panel=await context.newPage();await panel.goto(new URL('/sidepanel.html',worker.url()).href);
    await site.bringToFront();
    await panel.getByText('Authored response timing',{exact:true}).waitFor();
    const event=context.waitForEvent('page');
    await panel.getByRole('link',{name:/Script Workshop/u}).click();
    workshop=await event;
    await workshop.waitForURL(u=>u.protocol==='chrome-extension:'&&u.pathname==='/workshop.html');
    await workshop.getByText('Workshop performance',{exact:true}).press('Enter');
   }else assert.equal(context.serviceWorkers().some(w=>w.url().startsWith('chrome-extension:')),false);
   await site.evaluate(()=>{globalThis.workload={};});
   return {context,site,workshop};
  }
  const app=await lane(true),bare=await lane(false);
  try{
   async function run(which,id,middle){
    const {site,workshop}=which;
    await site.evaluate(id=>{globalThis.workload[id]={};},id);
    const start=key=>site.evaluate(({id,key})=>{
     void fetch('/asset/'+key+'?q='+id,{cache:'no-store'}).then(r=>r.arrayBuffer()).then(data=>{
      globalThis.workload[id][key]=Array.from(new Uint8Array(data));
     });
    },{id,key});
    const waitServer=async k=>{
     for(let i=0;i<120&&!delayed.has(id+':'+k);i++)await pause(12);
     assert.ok(delayed.has(id+':'+k),'fixture response not waiting');
    };
    await start('carry');await waitServer('carry');
    await pause(120);
    const status=workshop?.locator('#page-sample-status');
    if(workshop){
     await workshop.getByRole('button',{name:'Measure the source tab',exact:true}).press('Enter');
     await status.getByText(/^Measuring the source tab/u).waitFor();
    }
    const epoch=await site.evaluate(()=>performance.now());
    async function elapsed(t){
     await site.evaluate(({epoch,t})=>new Promise(r=>setTimeout(r,Math.max(0,t-(performance.now()-epoch)))),{epoch,t});
    }
    await elapsed(440);delayed.get(id+':carry')();delayed.delete(id+':carry');
    await elapsed(750);if(middle)await start('inside');
    await elapsed(1000);await start('late');await waitServer('late');
    let statusText=null;
    if(workshop){
     await status.getByText(/^Source tab was (visible|in the background)/u).waitFor();
     statusText=await status.textContent();
    }
    await elapsed(3380);delayed.get(id+':late')();delayed.delete(id+':late');
    await site.waitForFunction(({id,n})=>Object.keys(workload[id]).length===n,{id,n:middle?3:2});
    const actual=await site.evaluate(({id,epoch})=>{
     const list=performance.getEntriesByType('resource').filter(x=>new URL(x.name).searchParams.get('q')===id);
     return {body:globalThis.workload[id],entries:Object.fromEntries(list.map(x=>[new URL(x.name).pathname.split('/').at(-1),
      {start:Math.round(x.startTime-epoch),end:Math.round(x.responseEnd-epoch),bytes:x.transferSize}]))};
    },{id,epoch});
    const {entries}=actual;
    assert.ok(entries.carry.start<-100&&entries.carry.end>300&&entries.carry.end<900);
    assert.ok(entries.late.start>850&&entries.late.end>3200);
    if(middle)assert.ok(entries.inside.start>650&&entries.inside.end<1300);
    const keyed=middle?['carry','inside','late']:['carry','late'];
    assert.deepEqual(requests.get(id),keyed);
    for(const k of keyed)assert.equal(sha(Buffer.from(actual.body[k])),sha(bytes[k]));
    if(workshop){
     assert.match(statusText,middle?/1 completed HTTP load observed/u:
       mode==='baseline'?/No completed HTTP loads were observed during this sample/u:/No HTTP loads both started and finished during this sample/u);
     if(mode==='candidate')assert.match(statusText,/1 HTTP load began before the sample and finished during it. Its transfer bytes are not counted/u);
     else assert.doesNotMatch(statusText,/began before the sample/u);
     if(middle)assert.match(statusText,new RegExp('Browser reported '+entries.inside.bytes+' transfer bytes across 1'));
     if(!middle)assert.doesNotMatch(statusText,/Browser reported \d+ transfer bytes/u);
    }
    return {middle,entries,statusText};
   }
   const out=[];
   out.push(await run(bare,'bare0',false));
   out.push(await run(app,'app0',false));
   out.push(await run(app,'app1',true));
   out.push(await run(bare,'bare1',true));
   if(mode==='candidate'){
    const comparison=app.workshop.locator('#page-sample-comparison');
    await comparison.waitFor();
    await comparison.getByText(/Earlier-started HTTP loads that finished during the sample: 1.*1/u).waitFor();
    const download=app.workshop.waitForEvent('download',{timeout:10000});
    await comparison.getByRole('button',{name:'Save comparison as JSON',exact:true}).press('Enter');
    const raw=await fs.readFile(await(await download).path()),report=JSON.parse(raw);
    assert.deepEqual(report.metrics.find(x=>x.metric==='priorLoads'),{metric:'priorLoads',unit:'count',previous:1,current:1});
    assert.deepEqual(report.metrics.find(x=>x.metric==='loads'),{metric:'loads',unit:'count',previous:0,current:1});
    assert.deepEqual(report.metrics.find(x=>x.metric==='bytes'),{metric:'bytes',unit:'bytes',previous:0,current:out[2].entries.inside.bytes});
    assert.doesNotMatch(raw.toString(),/response-attribution-private-path|127\.0\.0\.1|\/asset\b|tabId|https?:/u);
    out.push({downloadSha256:sha(raw),retainedComparisonMetrics:report.metrics.length});
   }
   assert.deepEqual(offsite,[]);
   console.log(JSON.stringify({mode,sameAuthoredBodies:Object.fromEntries(Object.entries(bytes).map(([k,b])=>[k,sha(b)])),observations:out,offsite:0}));
  }finally{await bare.context.close();await app.context.close();}
 }finally{
  server.closeAllConnections();
  if(server.listening)await new Promise(r=>server.close(r));
  for(const profile of sessions){
   assert.equal(path.dirname(await fs.realpath(profile)),await fs.realpath(root));
   await fs.rm(profile,{recursive:true,force:true,maxRetries:3});
  }
 }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
