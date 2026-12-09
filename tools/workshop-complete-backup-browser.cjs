'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {chromium}=require('playwright');

(async()=>{
  const tempRoot=process.env.MFGX_TEMP_ROOT||process.env.RUNNER_TEMP;
  assert.ok(tempRoot,'Set MFGX_TEMP_ROOT or use the CI runner temporary directory.');
  const parent=await fs.realpath(tempRoot);
  const owned=await fs.mkdtemp(path.join(parent,'mfgx-full-library-backup-'));
  const extension=await fs.realpath(process.env.MFGX_EXTENSION_DIR);
  const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
  let context;
  try{
    context=await chromium.launchPersistentContext(path.join(owned,'profile'),{headless:true,
      ...(process.env.CHROMIUM?{executablePath:process.env.CHROMIUM}:{channel:'chromium'}),
      downloadsPath:path.join(owned,'downloads'),
      args:['--disable-extensions-except='+extension,'--load-extension='+extension]});
    const startup=new Set(context.pages()), requests=[];
    await context.route(/^https?:\/\//,route=>{
      let initial=false;try{initial=startup.has(route.request().frame().page());}catch{}
      if(!initial)requests.push(route.request().url());return route.abort();
    });
    const match=w=>w.url().startsWith('chrome-extension:')&&w.url().endsWith('/src/background.js');
    const service=context.serviceWorkers().find(match)||await context.waitForEvent('serviceworker',{predicate:match,timeout:15000});
    const page=await context.newPage();
    await page.goto(new URL('/workshop.html',service.url()).href);
    const library=page.getByText('My inactive scripts',{exact:true});
    await library.click();
    const maximum=process.env.MFGX_FULL_BACKUP_MAX==='1';
    const ids=await page.evaluate(async maximum=>{
      const lib=await import('/src/workshop/local-library.mjs'), ids=[];
      for(let i=0;i<lib.MAX_COPIES;i++){
        const header='// ==UserScript==\r\n// @name Archive fixture '+i+'\r\n// ==/UserScript==\r\n// ';
        const size=maximum?lib.MAX_LIBRARY_BYTES:40*1024;
        const text=header+String.fromCharCode(65+i%26).repeat(size-header.length);
        const candidate=await lib.previewLibraryFile(new Blob([text]));
        if(await lib.saveLocalCopy(candidate)!=='saved')throw Error('Fixture could not save each original');
        ids.push(candidate.entry.id);
      }
      return ids.sort();
    },maximum);
    assert.equal(ids.length,120);
    await page.getByText('Back up or restore inactive copies',{exact:true}).click();
    const download=page.getByRole('button',{name:'Download library backup',exact:true});
    const [file]=await Promise.all([page.waitForEvent('download'),download.click()]).catch(async error=>{
      throw Error('Backup status: '+await page.locator('#backup-status').textContent(),{cause:error});
    });
    await page.getByText('Backup saved. No approvals or settings included.',{exact:true}).waitFor();
    const received=await fs.readFile(await file.path());
    assert.ok(received.byteLength>(maximum?38:4)*1024*1024+4096);
    const exportRow=JSON.parse(received);
    assert.deepEqual([exportRow.format,exportRow.version,exportRow.files.length],['mediaforge-inactive-library',2,120]);
    assert.deepEqual(exportRow.files.map(f=>[f.sha256,digest(Buffer.from(f.base64,'base64'))]),ids.map(id=>[id,id]));
    await page.evaluate(async()=>{
      const lib=await import('/src/workshop/local-library.mjs');
      for(const row of await lib.listLocalCopies())await lib.removeLocalCopy(row.id);
    });
    const picker=page.getByLabel('Choose a Workshop backup',{exact:true});
    const restore=page.getByRole('button',{name:'Restore inactive copies',exact:true});
    await picker.setInputFiles({name:'large-foreign.json',mimeType:'application/json',buffer:Buffer.alloc(received.length,65)});
    await page.getByText('Large backup files must be a complete Workshop library export.',{exact:true}).waitFor();
    assert.equal(await restore.isEnabled(),false);
    const broken=JSON.parse(received);broken.files.at(-1).sha256='0'.repeat(64);
    await picker.setInputFiles({name:'corrupt-backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(broken))});
    await page.getByText('A backup file does not match its fingerprint. Nothing was restored.',{exact:true}).waitFor();
    assert.equal(await restore.isEnabled(),false);
    await picker.setInputFiles({name:'workshop-backup.json',mimeType:'application/json',buffer:received});
    await page.getByText('120 verified inactive copies. Review below; nothing has been restored.',{exact:true}).waitFor();
    await page.getByLabel('Expected originals (optional)',{exact:true}).fill('120');
    assert.equal(await page.evaluate(async()=> (await (await import('/src/workshop/local-library.mjs')).listLocalCopies()).length),0);
    await restore.click();
    await page.getByText('120 restored inactive; 0 already saved. No scripts were installed.',{exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(async()=> (await (await import('/src/workshop/local-library.mjs')).listLocalCopies()).map(x=>x.id).sort()),ids);
    assert.deepEqual(requests,[]);
    console.log('Workshop full library backup: saved and restored 120 exact inactive originals; a large foreign file and corrupt native backup left the library untouched.');
  }finally{
    await context?.close();
    assert.equal(path.dirname(await fs.realpath(owned)),parent);
    await fs.rm(owned,{recursive:true,force:true,maxRetries:3});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
