'use strict';
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const {chromium}=require('playwright');
// The measurement server is on loopback; everything else stays behind the
// local deny proxy instead of being delivered to a remote test service.
process.env.PLAYWRIGHT_DISABLE_FORCED_CHROMIUM_PROXIED_LOOPBACK='1';

const managerHash='72f1de5a2edc4bc3cd3b3ca06c2b3631cdde4f06f8ed9e8b2b565bf77258b36c';
const fixtureCount=600;
const orders=[[0,1,3,2],[1,2,0,3],[2,3,1,0],[3,0,2,1]];
const scriptLane=mode=>mode==='native'||mode==='manager';
const site='http://127.0.0.1';
const code=[
  '// ==UserScript==','// @name MediaForge runtime equivalence fixture','// @namespace workshop-loopback',
  '// @version 1.0.0','// @match '+site+'/apply/*','// @grant none','// @run-at document-end','// ==/UserScript==',
  'const started=performance.now();',
  'for(const [i,row] of [...document.querySelectorAll("#cards li")].entries())row.dataset.reviewed=String(i);',
  'document.documentElement.dataset.appliedAt=String(performance.now());',
  'document.documentElement.dataset.applyCost=String(performance.now()-started);',
  '',
].join('\n');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const expected=Array.from({length:fixtureCount},(_,i)=>[String(i),'Record '+i]);
const pageBody='<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><title>Scoped benchmark</title>'+
  '<input aria-label="Type here"><script>document.querySelector("input").addEventListener("keydown",e=>{if(e.isTrusted)'+
  'document.documentElement.dataset.inputStart=String(Math.max(0,performance.now()-e.timeStamp))},{once:true});</script>'+
  '<ul id="cards">'+expected.map(([,text])=>'<li>'+text+'</li>').join('')+'</ul>';
const p=(values,q)=>+values.slice().sort((a,b)=>a-b)[Math.ceil(values.length*q)-1].toFixed(2);
const summary=values=>({p50:p(values,.5),p95:p(values,.95)});
const toggle=page=>page.getByRole('button',{name:/^Allow User Scripts/})
  .or(page.getByRole('switch',{name:/^Allow User Scripts/}));

async function openContext(root,mode,extension,proxyPort){
  return chromium.launchPersistentContext(path.join(root,'profile-'+mode),{
    headless:true,proxy:{server:'http://127.0.0.1:'+proxyPort,bypass:'127.0.0.1,localhost'},
    ...(process.env.CHROMIUM?{executablePath:process.env.CHROMIUM}:{channel:'chromium'}),
    args:extension?['--disable-extensions-except='+extension,'--load-extension='+extension]:['--disable-extensions'],
  });
}
async function prepare(context,mode){
  const workerPath=mode==='native'?'/fixture.js':'/sw.js';
  const relevant=w=>new URL(w.url()).protocol==='chrome-extension:'&&new URL(w.url()).pathname===workerPath;
  const worker=context.serviceWorkers().find(relevant)||await context.waitForEvent('serviceworker',{predicate:relevant,timeout:12000});
  const prefix='chrome-extension://'+new URL(worker.url()).host;
  const details=await context.newPage();
  await details.goto('chrome://extensions/?id='+new URL(worker.url()).host);
  await toggle(details).click({timeout:7000});
  await details.close();
  const control=await context.newPage();
  if(mode==='native'){
    await control.goto(prefix+'/control.html');
    await control.evaluate(async code=>{
      const {reviewNativeScript,activateReviewedNativeScript}=await import('/runner.mjs');
      const origin='http://127.0.0.1',bytes=new TextEncoder().encode(code).buffer;
      const plan=await reviewNativeScript(bytes,origin);
      await activateReviewedNativeScript({api:chrome.userScripts,permissions:chrome.permissions,
        bytes,expectedDigest:plan.digest,origin});
    },code);
  }else{
    await control.goto(prefix+'/options/index.html#scripts');
    const create=control.getByText('New',{exact:true});
    await create.waitFor({state:'attached',timeout:6000});
    if(!await create.isVisible())await control.locator('.vl-dropdown',{has:create}).locator('.vl-dropdown-toggle a').click();
    await create.click();
    const editor=control.locator('.CodeMirror textarea');
    await editor.waitFor({state:'attached',timeout:6000});
    await editor.focus();
    await control.keyboard.press('Control+a');
    await control.keyboard.insertText(code);
    await control.getByRole('button',{name:'Save & Close',exact:true}).click();
    await control.getByText('MediaForge runtime equivalence fixture',{exact:true}).waitFor({state:'attached'});
  }
  await control.close();
}

async function measure(context,mode,url){
  const page=await context.newPage();
  try{
    const response=await page.goto(url,{waitUntil:'domcontentloaded',timeout:8000});
    assert.equal(response.status(),200);
    if(scriptLane(mode))await page.locator('html[data-applied-at]').waitFor({state:'attached',timeout:6000});
    const observed=await page.evaluate(()=>[...document.querySelectorAll('#cards li')].map(row=>[row.dataset.reviewed??null,row.textContent]));
    assert.deepEqual(observed,scriptLane(mode)?expected:expected.map(([,value])=>[null,value]));
    await page.getByRole('textbox',{name:'Type here'}).press('a',{timeout:6000});
    assert.equal(await page.getByRole('textbox').inputValue(),'a');
    const stats=await page.evaluate(()=>{
      const {appliedAt,applyCost,inputStart}=document.documentElement.dataset;
      const navigation=performance.getEntriesByType('navigation')[0]?.domContentLoadedEventEnd;
      return {navigation,appliedAt:appliedAt===undefined?null:Number(appliedAt),applyCost:applyCost===undefined?null:Number(applyCost),inputStart:Number(inputStart)};
    });
    assert.ok(Number.isFinite(stats.inputStart)&&stats.inputStart>=0);
    assert.ok(Number.isFinite(stats.navigation)&&stats.navigation>0);
    if(scriptLane(mode))assert.ok(Number.isFinite(stats.appliedAt)&&Number.isFinite(stats.applyCost)&&stats.appliedAt>0&&stats.applyCost>=0);
    return stats;
  }finally{await page.close();}
}

async function main(){
  const archive=await fs.realpath(process.env.MFGX_MANAGER_ZIP);
  assert.equal((await fs.stat(archive)).size,720927);
  assert.equal(digest(await fs.readFile(archive)),managerHash,'Use the official pinned Violentmonkey 2.50.0 Chromium ZIP');
  const parent=await fs.realpath(process.env.MFGX_TEMP_ROOT);
  const root=await fs.mkdtemp(path.join(parent,'workshop-runtime-bench-'));
  const manager=path.join(root,'manager'),native=path.join(root,'native-fixture');
  execFileSync(process.env.MFGX_PYTHON||'python',['-B','-m','zipfile','-e',archive,manager]);
  await fs.mkdir(native);
  await fs.writeFile(path.join(native,'manifest.json'),JSON.stringify({name:'Workshop loopback benchmark',
    manifest_version:3,version:'1.0',permissions:['userScripts'],host_permissions:[site+'/*'],
    background:{service_worker:'fixture.js'}}));
  await fs.writeFile(path.join(native,'fixture.js'),'chrome.runtime.onInstalled.addListener(()=>{});');
  await fs.writeFile(path.join(native,'control.html'),'<!doctype html><title>Loopback setup</title>');
  for(const [from,to] of [['native-script-runner.mjs','runner.mjs'],['native-script-plan.mjs','native-script-plan.mjs'],['script-metadata.js','script-metadata.js']])
    await fs.copyFile(path.join(__dirname,'../src/workshop',from),path.join(native,to));
  const web=http.createServer((req,res)=>res.writeHead(200,{'Content-Type':'text/html'}).end(pageBody));
  // Other addresses fail closed; this socket is deliberately not an Internet proxy.
  const offline=http.createServer((req,res)=>res.writeHead(403).end());
  const boot=server=>new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  await Promise.all([boot(web),boot(offline)]);
  const url=site+':'+web.address().port+'/apply/page';
  const media=await fs.realpath(process.env.MFGX_MEDIA_EXTENSION);
  const mediaManifest=JSON.parse(await fs.readFile(path.join(media,'manifest.json'),'utf8'));
  const members=await fs.readdir(media,{recursive:true,withFileTypes:true});
  assert.ok(members.every(entry=>entry.isFile()||entry.isDirectory()),'Use an untouched extracted package');
  const names=members.filter(entry=>entry.isFile()).map(entry=>path.relative(media,path.join(entry.parentPath,entry.name))).sort();
  const tree=createHash('sha256');
  for(const name of names)tree.update(JSON.stringify([name.split(path.sep).join('/'),digest(await fs.readFile(path.join(media,name)))]));
  const mediaTreeSha256=tree.digest('hex');
  assert.equal(mediaManifest.name,'MediaForge GX');
  assert.ok(!(mediaManifest.permissions??[]).includes('userScripts'));
  const modes=['bare','media','manager','native'],contexts=new Map(),initial={};
  try{
    for(const [mode,extension] of [['bare',null],['media',media],['manager',manager],['native',native]]){
      const context=await openContext(root,mode,extension,offline.address().port);
      contexts.set(mode,context);
      if(scriptLane(mode))await prepare(context,mode);
      if(mode==='media'){
        const worker=w=>new URL(w.url()).pathname==='/src/background.js'&&new URL(w.url()).protocol==='chrome-extension:';
        let verified=false;
        const deadline=Date.now()+12000;
        while(!verified&&Date.now()<deadline){
          for(const live of context.serviceWorkers().filter(worker)){
            if(await live.evaluate(()=>globalThis.chrome?.runtime?.getManifest?.().name==='MediaForge GX').catch(()=>false)){
              verified=true;
              break;
            }
          }
          if(!verified)await new Promise(resolve=>setTimeout(resolve,50));
        }
        assert.equal(verified,true,'the exact MediaForge runtime must be active during its measurement');
        assert.ok(!context.pages().some(page=>page.url().endsWith('/workshop.html')));
      }
      initial[mode]=await measure(context,mode,url);
      const outside=await context.newPage();
      await outside.goto(site+':'+web.address().port+'/deny/page');
      await outside.getByRole('textbox',{name:'Type here'}).press('a');
      await outside.waitForTimeout(120);
      assert.equal(await outside.locator('html').getAttribute('data-applied-at'),null);
      await outside.close();
    }
    const samples=Object.fromEntries(modes.map(mode=>[mode,[]]));
    for(const order of [...orders,...orders,...orders])
      for(const idx of order) samples[modes[idx]].push(await measure(contexts.get(modes[idx]),modes[idx],url));
    const timings=Object.fromEntries(modes.map(mode=>[mode,Object.fromEntries(Object.keys(samples[mode][0]).map(key=>
      [key,samples[mode][0][key]===null?null:summary(samples[mode].map(row=>row[key]))]))]));
    console.log(JSON.stringify({scope:'Loopback prototype. Bare and exact packaged MediaForge with Workshop unopened use identical no-script output. The native prototype and manager execute the same script and return identical output. Navigation uses the page DCL timestamp and input is sampled after completion. Not field INP, a general browser speed score, or release acceptance.',
      platform:process.platform,scriptSha256:digest(code),manager:'Violentmonkey 2.50.0',mediaVersion:mediaManifest.version,mediaTreeSha256,rounds:3*orders.length,rows:fixtureCount,firstNavigationAfterSetup:initial,warm:timings},null,2));
  }finally{
    await Promise.all([...contexts.values()].map(ctx=>ctx.close()));
    for(const server of [web,offline]){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    const resolved=await fs.realpath(root);
    assert.equal(resolved,root);
    assert.equal(path.dirname(resolved),parent);
    await fs.rm(resolved,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1});
