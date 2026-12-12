'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {createHash}=require('node:crypto'),{chromium}=require('playwright');
const {readyPackagedWorker,unpackedExtensionId}=require('./content-frame-settings-browser.cjs');
const digest=b=>createHash('sha256').update(b).digest('hex');
(async()=>{
 const root=await fs.realpath(process.env.MFGX_TEMP_ROOT), ext=await fs.realpath(process.env.MFGX_EXTENSION_DIR);
 const dir=await fs.mkdtemp(path.join(root,'fixture-'));
 let browser;
 try {
  browser=await chromium.launchPersistentContext(dir,{headless:true,acceptDownloads:true,chromiumSandbox:true,executablePath:process.env.CHROMIUM,
   args:['--load-extension='+ext,'--disable-extensions-except='+ext,'--host-resolver-rules=MAP * ~NOTFOUND']});
  const outside=[], startup=new Set(browser.pages());
  await browser.route(/^https?:\/\//u,route=>{let initial=false;try{initial=startup.has(route.request().frame().page());}catch{}if(!initial)outside.push(route.request().url());return route.abort();});
  const manifest=JSON.parse(await fs.readFile(path.join(ext,'manifest.json'),'utf8'));
  const worker=await readyPackagedWorker(browser,manifest,unpackedExtensionId(ext));
  const page=await browser.newPage(); await page.goto(new URL('/workshop.html',worker.url()).href);
  const source=(n,msg)=>Buffer.from('\uFEFF// ==UserScript==\r\n// @name Authored original custody\r\n// @namespace authored-local\r\n// @version '+n+'\r\n// ==/UserScript==\r\n// '+msg+'\r\n');
  const a=source('1','original'), b=source('2','separate'), broken=Buffer.from(a);broken[broken.length-4]^=1;
  assert.equal(a.length,broken.length);
  const id=digest(a), changed=digest(b), wrong=digest(broken);
  const pick=(el,buffer)=>el.setInputFiles({name:'fixture.user.js',mimeType:'text/javascript',buffer});
  const rows=page.locator('#local-library-rows > li'), current=rows.filter({hasText:id}), newRow=rows.filter({hasText:changed});
  await page.getByText('My inactive scripts',{exact:true}).click();
  const seed=async()=>{
   await pick(page.getByLabel('Local userscript file',{exact:true}),a);
   await page.getByText('Ready to save an inactive copy. Nothing has been installed.',{exact:true}).waitFor();
   await page.getByRole('button',{name:'Save inactive copy',exact:true}).click();
   await page.getByText('Saved inactive copy in this browser.',{exact:true}).waitFor();
  };
  const propose=async()=>{
   await current.getByRole('button',{name:/Use as current header/}).click();
   await page.locator('#compare[open]').waitFor();
   await pick(page.locator('#proposed-file'),b);
   await page.getByText('Proposed header loaded. No script was saved or run.',{exact:true}).waitFor();
   await page.getByRole('button',{name:'Compare declarations',exact:true}).click();
   await page.getByText('File bytes changed.',{exact:true}).waitFor();
  };
  const read=()=>page.evaluate(async ({id,changed})=>{
   const l=await import('/src/workshop/local-library.mjs');
   return Promise.all([id,changed].map(async id=>{const bytes=await l.readLocalCopy(id);return bytes?[...new Uint8Array(bytes)]:null;}));
  },{id,changed});
  await seed(); await propose();
  await page.evaluate(({id,broken})=>new Promise((resolve,reject)=>{
   const open=indexedDB.open('mediaforge-workshop-inactive-v1',1);
   open.onerror=()=>reject(open.error);
   open.onsuccess=()=>{const db=open.result, tx=db.transaction('originals','readwrite');tx.oncomplete=()=>{db.close();resolve();};tx.onerror=()=>{db.close();reject(tx.error);};tx.objectStore('originals').put(Uint8Array.from(broken).buffer,id);};
  }),{id,broken:[...broken]});
  const keep=page.getByRole('button',{name:'Keep proposed copy inactive',exact:true});await keep.click();
  const old=process.env.MFGX_BASELINE==='1';
  const success='Both copies are saved separately. Nothing was installed or run.';
  if(old){
   await page.getByText(success,{exact:true}).waitFor();
   assert.deepEqual(await read(),[[...broken],[...b]]);
   assert.deepEqual(outside,[]);
   console.log(JSON.stringify({baselineFalseSuccess:true,corruptDigest:wrong,newBytesWritten:true}));
   return;
  }
  await page.getByText('The current saved copy no longer matches the reviewed original. No proposed copy was saved. Check saved originals.',{exact:true}).waitFor();
  assert.deepEqual(await read(),[[...broken],null]);
  assert.equal(await rows.count(),1);
  const race=await page.evaluate(async ({id,a,b})=>{
   const l=await import('/src/workshop/local-library.mjs');
   return l.saveLocalCopy(await l.previewLibraryFile(new File([Uint8Array.from(b)],'candidate.user.js')),
    {preserveBaseline:{id,bytes:Uint8Array.from(a).buffer}});
  },{id,a:[...a],b:[...b]});
  assert.equal(race,'baseline-changed');assert.deepEqual(await read(),[[...broken],null]);
  await current.getByRole('button',{name:/Remove saved copy/}).click();
  if(process.env.MFGX_BASELINE!=='1')await page.getByRole('dialog',{name:'Remove inactive copy?',exact:true}).getByRole('button',{name:'Remove inactive copy',exact:true}).click();
  await current.waitFor({state:'detached'});await seed();await propose();await keep.click();
  await page.getByText(success,{exact:true}).waitFor();
  assert.deepEqual(await read(),[[...a],[...b]]);
  for(const [row,expected] of [[current,a],[newRow,b]]){
   const [download]=await Promise.all([page.waitForEvent('download'),row.getByRole('button',{name:/Download copy/}).click()]);
   assert.deepEqual(await fs.readFile(await download.path()),expected);
  }
  assert.deepEqual(outside,[]);
  console.log(JSON.stringify({browser:browser.browser()?.version(),refusedCorruptReviewedBaseline:true,atomicChangedBytesGuard:true,
   preexistingCorruptBytesNotOverwritten:true,proposalNotStoredDuringRefusal:true,explicitRemovalAndReselectRecovered:true,
   baselineSha256:id,separateProposalSha256:changed,byteExactDownloads:true,externalRequests:0}));
 }finally{await browser?.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
