'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const LOCK='mfgx-native-rehearsal';
async function main(){
 const [mode,root,edge]=process.argv.slice(2);
 assert.ok(['baseline','candidate'].includes(mode));
 const ext=path.join(root,'companion');
 const manifest=JSON.parse(await fs.readFile(path.join(ext,'manifest.json'),'utf8'));
 assert.deepEqual(manifest.optional_host_permissions,['http://127.0.0.1/*']);
 assert.deepEqual(manifest.permissions,['userScripts']);
 assert.equal(manifest.content_scripts,undefined);
 const owned=await fs.mkdtemp(path.join(root,'case-'));
 let context;
 try{
  context=await chromium.launchPersistentContext(path.join(owned,'profile'),{
   executablePath:edge,headless:true,chromiumSandbox:true,
   args:['--load-extension='+ext,'--disable-extensions-except='+ext,'--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  context.setDefaultTimeout(12000);
  const opening=new Set(context.pages()),external=[];
  await context.route(/^https?:\/\//u,route=>{
   let initial=false;try{initial=opening.has(route.request().frame().page());}catch{}
   if(!initial)external.push(new URL(route.request().url()).origin);
   return route.abort();
  });
  const match=w=>w.url().startsWith('chrome-extension:')&&w.url().endsWith('/companion.js');
  const worker=context.serviceWorkers().find(match)||await context.waitForEvent('serviceworker',{predicate:match,timeout:15000});
  const endpoint=new URL(worker.url()); const origin=endpoint.protocol+"//"+endpoint.host;
  await context.addInitScript(({origin})=>{
   if(location.href!==origin+'/preview.html')return;
   const report={register:0,request:0,unregister:0,active:false,reviewedDigest:null};
   try{report.active=typeof chrome.userScripts?.getScripts==='function';}catch{}
   const actual=chrome.permissions;
   Object.defineProperty(globalThis,'browser',{configurable:true,value:{
    permissions:{
     onRemoved:actual.onRemoved,
     contains:query=>query.origins?.[0]==='http://127.0.0.1/*'?Promise.resolve(true):actual.contains(query),
     request:()=>{report.request++;throw Error('no real grants in this fixture');},
    },
    userScripts:{
     async getScripts(){return [];},
     async getWorldConfigurations(){
      if(report.holdWorld)await new Promise(release=>{report.releaseWorld=release;report.worldWaiting=true;});
      return [];
     },
     async register(rows){report.register++;report.reviewedDigest=rows[0].id;throw Error('sentinel: never execute authored source');},
     async unregister(){report.unregister++;},
    },
   }});
   globalThis.fixture=report;
  },{origin});
  const page=await context.newPage(); await page.goto(origin+'/preview.html');
  const before=await page.evaluate(()=>chrome.permissions.getAll());
  assert.equal(await page.evaluate(()=>fixture.active),false,'real browser userscript access must remain off');
  const source=Buffer.from('// ==UserScript==\n// @name Lifecycle lock fixture\n// @namespace mediaforge.invalid\n// @match http://127.0.0.1/allowed/*\n// @run-at document-start\n// @grant none\n// ==/UserScript==\nvoid 0;\n');
  const choose=()=>page.locator('#source').setInputFiles({name:'lifecycle.user.js',mimeType:'text/javascript',buffer:source});
  const action=page.locator('#activate'),receipt=page.locator('#receipt');
  await choose();await receipt.waitFor();
  await page.evaluate(name=>new Promise(got=>{
   navigator.locks.request(name,async()=>new Promise(release=>{globalThis.releaseFixtureLock=release;got();}));
  }),LOCK);
  await action.click();
  await page.evaluate(async name=>{for(let i=0;i<100;i++){if((await navigator.locks.query()).pending.some(x=>x.name===name))return;await new Promise(r=>setTimeout(r,10));}throw Error('No queued lock');},LOCK);
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
  await page.evaluate(()=>releaseFixtureLock());
  if(mode==='baseline'){
    await page.waitForFunction(()=>Boolean(document.getElementById('outcome').textContent)); assert.equal(await page.evaluate(()=>fixture.register),1);
  }else{
    await page.waitForFunction(()=>!document.getElementById('refresh').disabled);
    await receipt.waitFor({state:'hidden'});
    await page.locator('#outcome').getByText(/Review it again before registering/u).waitFor();
    assert.equal(await page.evaluate(()=>fixture.register),0);
    assert.equal(await page.locator('#source').inputValue(),'');
    await choose();await receipt.waitFor();
    await page.evaluate(()=>{fixture.holdWorld=true;});
    await action.click();
    await page.waitForFunction(()=>fixture.worldWaiting===true);
    await page.evaluate(()=>{
      window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
      fixture.releaseWorld();
    });
    await page.locator('#outcome').getByText(/Review it again before registering/u).waitFor();
    await receipt.waitFor({state:'hidden'});
    assert.deepEqual(await page.evaluate(()=>[fixture.register,fixture.unregister,fixture.request]),[0,0,0]);
    await page.close();
    const later=await context.newPage();await later.goto(origin+'/preview.html');
    await later.locator('#source').setInputFiles({name:'lifecycle.user.js',mimeType:'text/javascript',buffer:source});
    await later.locator('#receipt').waitFor();
    await later.locator('#activate').click();
    await later.waitForFunction(()=>fixture.register===1);
    assert.equal(await later.evaluate(()=>fixture.request),0);
    assert.deepEqual(await later.evaluate(()=>chrome.permissions.getAll()),before);
  }
  assert.deepEqual(external,[]);
  if(mode==='baseline')assert.deepEqual(await page.evaluate(()=>chrome.permissions.getAll()),before);
  console.log(JSON.stringify({mode,actualLockQueued:true,controlledPagehideAndApi:true,staleRegisterAttempt:mode==='baseline',explicitNewReviewReachedSentinel:mode==='candidate',realUserscriptsConsent:false,readbackCancelledBeforeMutation:mode==='candidate',actualGrantChanges:0,realScriptsExecuted:0,offsite:0}));
 }finally{
  await context?.close();
  assert.equal(path.dirname(await fs.realpath(owned)),await fs.realpath(root));
  await fs.rm(owned,{recursive:true,force:true,maxRetries:3});
 }
}
main().catch(x=>{console.error(x);process.exitCode=1;});
