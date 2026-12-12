'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {createHash}=require('node:crypto'),{chromium}=require('playwright');
const {readyPackagedWorker,unpackedExtensionId}=require('./content-frame-settings-browser.cjs');
const digest=b=>createHash('sha256').update(b).digest('hex');
(async()=>{
 const root=await fs.realpath(process.env.MFGX_TEMP_ROOT),ext=await fs.realpath(process.env.MFGX_EXTENSION_DIR);
 const dir=await fs.mkdtemp(path.join(root,'budget-authored-'));
 let ctx;
 try {
  ctx=await chromium.launchPersistentContext(dir,{headless:true,acceptDownloads:true,chromiumSandbox:true,executablePath:process.env.CHROMIUM,
   args:['--load-extension='+ext,'--disable-extensions-except='+ext,'--host-resolver-rules=MAP * ~NOTFOUND']});
  const requests=[],startup=new Set(ctx.pages());
  await ctx.route(/^https?:\/\//u,r=>{let initial=false;try{initial=startup.has(r.request().frame().page());}catch{}if(!initial)requests.push(r.request().url());return r.abort();});
  const manifest=JSON.parse(await fs.readFile(path.join(ext,'manifest.json'),'utf8'));
  const boot=await readyPackagedWorker(ctx,manifest,unpackedExtensionId(ext));
  const page=await ctx.newPage();
  await page.addInitScript(()=>{
   if(location.pathname!=='/workshop.html')return;
   const Native=globalThis.Worker;
   const waiting=new Map();
   let hold=true,active=0,peak=0,posted=0;
   globalThis.Worker=class extends Native{
    constructor(url,options){
     super(url,options);this.isLibrary=new URL(url,location.href).pathname.endsWith('/backup-preview-worker.mjs');
     if(this.isLibrary){active++;peak=Math.max(peak,active);}
    }
    postMessage(...args){
     if(this.isLibrary&&hold){waiting.set(this,args);return;}
     if(this.isLibrary)posted++;
     return super.postMessage(...args);
    }
    terminate(){
     if(this.isLibrary){this.isLibrary=false;active--;waiting.delete(this);}
     return super.terminate();
    }
   };
   globalThis.budgetProbe={
    read:()=>({active,peak,posted,waiting:waiting.size}),
    hold:()=>{hold=true;},
    release:()=>{hold=false;for(const [worker,args] of waiting)worker.postMessage(...args);waiting.clear();},
   };
  });
  await page.goto(new URL('/workshop.html',boot.url()).href);
  const inputs=['One','Two'].map(name=>Buffer.from('\uFEFF// ==UserScript==\r\n// @name '+name+'\r\n// ==/UserScript==\r\n// sample '+name+'\r\n'));
  const ids=await page.evaluate(async arr=>{
   const lib=await import('/src/workshop/local-library.mjs');
   for(const bytes of arr)await lib.saveLocalCopy(await lib.previewLibraryFile(new Blob([Uint8Array.from(bytes)])));
   return (await lib.listLocalCopies()).map(x=>x.id).sort();
  },inputs.map(x=>[...x]));
  assert.deepEqual(ids,inputs.map(digest).sort());
  await page.getByText('My inactive scripts',{exact:true}).click();
  await page.getByText('Back up or restore inactive copies',{exact:true}).click();
  const audit=page.getByRole('button',{name:'Check saved originals',exact:true});
  const cancelAudit=page.getByRole('button',{name:'Cancel integrity check',exact:true});
  const backup=page.getByRole('button',{name:'Download library backup',exact:true});
  const cancelBackup=page.getByRole('button',{name:'Cancel backup preparation',exact:true});
  const choose=page.getByLabel('Choose a Workshop backup',{exact:true});
  const state=()=>page.evaluate(()=>globalThis.budgetProbe.read());
  await audit.click();
  assert.equal((await state()).active,1);
  if(process.env.MFGX_BASELINE==='1'){
   await backup.click();assert.deepEqual(await state(),{active:2,peak:2,posted:0,waiting:2});
   await cancelBackup.click();await cancelAudit.click();assert.equal((await state()).active,0);
  }else{
   assert.equal(await backup.isEnabled(),false);
   assert.equal(await choose.isEnabled(),false);
   assert.equal(await page.getByLabel('Filter saved scripts',{exact:true}).isEnabled(),true);
   await cancelAudit.click();
   await page.getByText('Integrity check canceled. Nothing changed.',{exact:true}).waitFor();
   assert.equal(await backup.isEnabled(),true);assert.equal((await state()).active,0);
   await backup.click();assert.equal(await audit.isEnabled(),false);
   await cancelBackup.click();
   await page.getByText('Backup preparation canceled. Nothing was downloaded.',{exact:true}).waitFor();
   assert.equal(await audit.isEnabled(),true);assert.equal((await state()).active,0);
  }
  assert.equal(await page.evaluate(()=>chrome.downloads.search({}).then(x=>x.length)),0);
  await page.evaluate(()=>globalThis.budgetProbe.release());
  const [download]=await Promise.all([page.waitForEvent('download'),backup.click()]);
  await page.getByText('Backup saved. No approvals or settings included.',{exact:true}).waitFor();
  const bytes=await fs.readFile(await download.path()),j=JSON.parse(bytes);
  assert.deepEqual(j.files.map(x=>[x.sha256,digest(Buffer.from(x.base64,'base64'))]),ids.map(x=>[x,x]));
  await audit.click();
  await page.getByText('2 of 2 originals matched their saved fingerprints.',{exact:true}).waitFor();
  const baseline=process.env.MFGX_BASELINE==='1';
  if(!baseline){
   await page.evaluate(()=>globalThis.budgetProbe.hold());
   const file={name:'authored-backup.json',mimeType:'application/json',buffer:bytes};
   await choose.setInputFiles(file);
   assert.equal(await choose.isEnabled(),true,'another file can replace an in-progress review');
   assert.equal(await audit.isEnabled(),false);
   await page.getByRole('button',{name:'Cancel backup review',exact:true}).click();
   await page.getByText('Backup review canceled. No copies were restored.',{exact:true}).waitFor();
   assert.equal(await audit.isEnabled(),true);
   await page.evaluate(()=>globalThis.budgetProbe.release());
   await choose.setInputFiles(file);
   await page.getByText('2 verified inactive copies. Review below; nothing has been restored.',{exact:true}).waitFor();
   assert.equal(await page.getByRole('button',{name:'Restore inactive copies',exact:true}).isEnabled(),true);
  }
  const end=await state();
  assert.equal(end.active,0);assert.equal(end.posted,baseline?2:3);assert.equal(end.peak,baseline?2:1);
  assert.equal(await page.evaluate(()=>chrome.downloads.search({}).then(x=>x.length)),1);
  assert.deepEqual(requests,[]);
  console.log(JSON.stringify({browser:ctx.browser()?.version(),peakLibraryWorkers:end.peak,
   postedLibraryRequests:end.posted,backupReviewCancelAndSameFileRetry:!baseline,backupSha256:digest(bytes),exactOriginals:ids,
   nativeDownloads:1,authoredFixtureOnly:true,externalRequests:0}));
 }finally{
  await ctx?.close();
  assert.equal(path.dirname(await fs.realpath(dir)),root);
  await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
