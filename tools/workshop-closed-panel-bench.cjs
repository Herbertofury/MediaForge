'use strict';
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {once}=require('node:events');
const {mkdtemp,readFile,realpath,rm}=require('node:fs/promises');
const {createServer}=require('node:http');
const path=require('node:path');
const {chromium}=require('playwright');
process.env.PLAYWRIGHT_DISABLE_FORCED_CHROMIUM_PROXIED_LOOPBACK='1';

const quietMs=600, records=720;
const pairedOrders=[['bare','media'],['media','bare']];
const comparisonOrders=[
  ['bare','media','baseline'],['media','baseline','bare'],['baseline','bare','media'],
  ['baseline','media','bare'],['media','bare','baseline'],['bare','baseline','media']
];
const fixture=`<!doctype html><meta charset="utf-8"><title>Unopened Workshop fixture</title>
<link rel="icon" href="data:,"><label>Search <input></label><main aria-label="Results"></main>
<script>
window.fillFixture=async ()=> {
  for (let start=0;start<${records};start+=120) {
    const group=document.createDocumentFragment();
    for(let i=start;i<start+120;i++){
      const row=document.createElement('article');
      row.textContent='Result '+i;
      group.append(row);
    }
    document.querySelector('main').append(group);
    await new Promise(resolve=>requestAnimationFrame(resolve));
  }
};
</script>`;
const expected=Array.from({length:records},(_,i)=>'Result '+i);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const stats=values=>{
  const ordered=[...values].sort((a,b)=>a-b);
  return {p50:+ordered[Math.ceil(ordered.length*.50)-1].toFixed(3),
    p95:+ordered[Math.ceil(ordered.length*.95)-1].toFixed(3)};
};

async function measure(context,origin,installed,cpuRate){
  const page=await context.newPage();
  page.setDefaultTimeout(8000);
  const cdp=await context.newCDPSession(page);
  const requests=[];
  const worlds=new Map();
  cdp.on('Runtime.executionContextCreated',({context})=>worlds.set(context.id,context));
  cdp.on('Runtime.executionContextDestroyed',({executionContextId})=>worlds.delete(executionContextId));
  cdp.on('Runtime.executionContextsCleared',()=>worlds.clear());
  page.on('request',r=>{if(/^https?:/.test(r.url()))requests.push(r.url());});
  const metrics=async()=>Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m=>[m.name,m.value]));
  const delta=(before,after,key)=>{
    assert(Number.isFinite(before[key])&&Number.isFinite(after[key]),'Missing '+key);
    assert(after[key]>=before[key],'Non-monotonic '+key);
    return (after[key]-before[key])*1000;
  };
  try{
    await cdp.send('Runtime.enable');
    // Page renderer only; this is not a background worker, whole-browser,
    // hardware, or system-wide constraint. Leave the regular CI run alone.
    if(cpuRate>1)await cdp.send('Emulation.setCPUThrottlingRate',{rate:cpuRate});
    assert.equal((await page.goto(origin,{waitUntil:'load'})).status(),200);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await cdp.send('Performance.enable');
    const a=await metrics();
    const actualQuietMs=await page.evaluate(async ms=>{
      const start=performance.now();
      await new Promise(resolve=>setTimeout(resolve,ms));
      return performance.now()-start;
    },quietMs);
    const b=await metrics();
    const motionMs=await page.evaluate(async()=>{
      const start=performance.now();
      await window.fillFixture();
      return performance.now()-start;
    });
    const c=await metrics();
    assert.deepEqual(await page.locator('main article').allTextContents(),expected);
    const search=page.getByRole('textbox',{name:'Search',exact:true});
    await page.evaluate(()=>{
      window.trustedSearch=new Promise(resolve=>document.querySelector('input')
        .addEventListener('input',event=>resolve(event.isTrusted),{once:true}));
    });
    await search.press('a');
    assert.equal(await search.inputValue(),'a');
    assert.equal(await page.evaluate(()=>Promise.race([window.trustedSearch,
      new Promise(resolve=>setTimeout(()=>resolve(false),1000))])),true);
    const scripts=[...worlds.values()].filter(world=>world.name==='MediaForge GX'&&world.auxData?.type==='isolated');
    assert.equal(scripts.length,installed?1:0,'compare actual injected extension against an unmodified page');
    if(installed){
      const result=await cdp.send('Runtime.evaluate',{contextId:scripts[0].id,
        expression:'globalThis.__MEDIAFORGE_GX_CONTENT__ === true',returnByValue:true});
      assert.equal(result.result.value,true,'the generic content script must have initialized');
    }
    assert.deepEqual(requests,[origin+'/'],'unopened extension must not start or alter this generic page’s requests');
    assert.ok(!context.pages().some(p=>p.url().startsWith('chrome-extension:')&&p.url().endsWith('/workshop.html')));
    return {actualQuietMs,motionMs,quietTaskMs:delta(a,b,'TaskDuration'),
      quietScriptMs:delta(a,b,'ScriptDuration'),mutationTaskMs:delta(b,c,'TaskDuration'),
      mutationScriptMs:delta(b,c,'ScriptDuration')};
  }finally{await cdp.detach();await page.close();}
}

async function describePackage(dir){
  const manifest=await readFile(path.join(dir,'manifest.json'));
  const content=await readFile(path.join(dir,'src/content.js'));
  const details=JSON.parse(manifest);
  assert.equal(details.name,'MediaForge GX');
  assert.ok(!(details.permissions||[]).includes('userScripts'),'test the Workshop package, not the separate companion');
  return {version:details.version,manifestSha256:sha(manifest),contentSha256:sha(content)};
}

async function main(){
  const cpuRate=Number(process.env.MFGX_BENCH_RENDERER_CPU_RATE??1);
  assert.ok(Number.isInteger(cpuRate)&&cpuRate>=1&&cpuRate<=12,
    'MFGX_BENCH_RENDERER_CPU_RATE must be an integer from 1 through 12.');
  const extension=await realpath(process.env.MFGX_EXTENSION_DIR);
  const baseline=process.env.MFGX_BASELINE_EXTENSION?await realpath(process.env.MFGX_BASELINE_EXTENSION):null;
  assert.notEqual(extension,baseline,'Use separate extracted packages for a baseline comparison.');
  const packages=[['bare',null],['media',extension]];
  if(baseline)packages.push(['baseline',baseline]);
  const packagesByLane=Object.fromEntries(await Promise.all(packages.filter(([,dir])=>dir)
    .map(async ([lane,dir])=>[lane,await describePackage(dir)])));
  const orders=baseline?comparisonOrders:pairedOrders,rounds=baseline?12:10;
  const parent=await realpath(process.env.MFGX_TEMP_ROOT);
  const root=await mkdtemp(path.join(parent,'workshop-closed-panel-'));
  const web=createServer((req,res)=>req.url==='/'?res.writeHead(200,{'Content-Type':'text/html'}).end(fixture):res.writeHead(404).end());
  const deny=createServer((_req,res)=>res.writeHead(403).end());
  deny.on('connect',(_req,socket)=>socket.destroy());
  const contexts=new Map();
  try{
    for(const server of [web,deny]){server.listen(0,'127.0.0.1');await once(server,'listening');}
    const origin='http://127.0.0.1:'+web.address().port;
    for(const [lane,dir] of packages){
      const context=await chromium.launchPersistentContext(path.join(root,lane),{
        headless:true,proxy:{server:'http://127.0.0.1:'+deny.address().port,bypass:'127.0.0.1,localhost'},
        ...(process.env.CHROMIUM?{executablePath:process.env.CHROMIUM}:{channel:'chromium'}),
        args:dir?['--disable-extensions-except='+dir,'--load-extension='+dir]:['--disable-extensions'],
      });
      contexts.set(lane,context);
      const workerMatch=w=>w.url().startsWith('chrome-extension:')&&w.url().endsWith('/src/background.js');
      if(dir){
        let verified=false;
        const deadline=Date.now()+12000;
        while(!verified&&Date.now()<deadline){
          for(const worker of context.serviceWorkers().filter(workerMatch)){
            if(await worker.evaluate(()=>globalThis.chrome?.runtime?.getManifest?.().name==='MediaForge GX').catch(()=>false)){
              verified=true;
              break;
            }
          }
          if(!verified)await new Promise(resolve=>setTimeout(resolve,50));
        }
        assert.equal(verified,true,'test the exact package only after its extension worker is initialized');
      } else assert.equal(context.serviceWorkers().some(workerMatch),false);
      await measure(context,origin,Boolean(dir),cpuRate);
    }
    const samples=Object.fromEntries(packages.map(([lane])=>[lane,[]]));
    for(let i=0;i<rounds;i++){
      for(const lane of orders[i%orders.length]){
        samples[lane].push(await measure(contexts.get(lane),origin,lane!=='bare',cpuRate));
      }
    }
    console.log(JSON.stringify({
      scope:'Same local page, no open panel or user scripts. CDP observes all page renderer tasks, not browser-process CPU or script attribution. No claim about public sites or slower background cycles.',
      platform:process.platform, browser:await contexts.get('media').pages()[0]?.evaluate(()=>navigator.userAgent),
      package:packagesByLane.media,...(baseline?{baselinePackage:packagesByLane.baseline}:{}),
      rounds,quietMs,records,rendererCpuSlowdown:cpuRate,measurements:Object.fromEntries(Object.entries(samples).map(([lane,runs])=>[
        lane,Object.fromEntries(Object.keys(runs[0]).map(k=>[k,stats(runs.map(r=>r[k]))]))
      ])), verified:'Exact result order, real keyboard input and one same-origin page request per visit; no Workshop page.'
    },null,2));
  }finally{
    await Promise.allSettled([...contexts.values()].map(c=>c.close()));
    for(const server of [web,deny])if(server.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    assert.equal(path.dirname(await realpath(root)),parent);
    assert.equal(path.dirname(path.resolve(root)),parent);
    await rm(root,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
