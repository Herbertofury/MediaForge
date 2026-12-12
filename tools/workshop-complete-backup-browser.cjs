'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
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
    async function readSourceArchive(buttonName){
      const button=page.getByRole('button',{name:buttonName,exact:true});
      const [zipFile]=await Promise.all([page.waitForEvent('download'),button.click()]);
      await page.getByText('Original scripts ZIP saved. No approvals or settings included.',{exact:true}).waitFor();
      const python=process.env.MFGX_PYTHON||(process.platform==='win32'?'python':'python3');
      const read=[
        'import hashlib, json, sys, zipfile',
        'with zipfile.ZipFile(sys.argv[1]) as z:',
        '    print(json.dumps([[n,hashlib.sha256(z.read(n)).hexdigest()] for n in z.namelist()]))',
      ].join('\n');
      const rows=JSON.parse(execFileSync(python,['-B','-c',read,await zipFile.path()],{timeout:15000}));
      for(const [name,hash] of rows){
        assert.match(name,/^script-[a-zA-Z0-9-]+\.user\.js$/u);
        assert.ok(name.endsWith(hash+'.user.js'));
      }
      if(process.env.MFGX_KEEP_SOURCE_ZIP==='1'&&buttonName==='Download original scripts ZIP'){
        const retained=path.join(parent,path.basename(owned)+'-source-portable.zip');
        await fs.copyFile(await zipFile.path(),retained,require('node:fs').constants.COPYFILE_EXCL);
        console.log('Retained source portability test archive: '+retained);
      }
      return rows.map(([,hash])=>hash).sort();
    }
    assert.deepEqual(await readSourceArchive('Download original scripts ZIP'),ids);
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
    await page.getByText('120 verified inactive copies. Review below; nothing has been restored.',{exact:true}).waitFor().catch(async error=>{
      throw Error('Restore status: '+await page.locator('#backup-status').textContent(),{cause:error});
    });
    await page.getByLabel('Expected originals (optional)',{exact:true}).fill('120');
    assert.equal(await page.evaluate(async()=> (await (await import('/src/workshop/local-library.mjs')).listLocalCopies()).length),0);
    await restore.click();
    await page.getByText('120 restored inactive; 0 already saved. No scripts were installed.',{exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(async()=> (await (await import('/src/workshop/local-library.mjs')).listLocalCopies()).map(x=>x.id).sort()),ids);
    const choice=page.locator('input[data-backup-copy]').first();
    await choice.check();
    assert.deepEqual(await readSourceArchive('Download selected scripts ZIP'),[await choice.getAttribute('data-backup-copy')]);
    await page.getByRole('button',{name:'Clear backup selection',exact:true}).click();
    const missing=ids[0];
    const changeFixtureBody=({id,base64=null})=>page.evaluate(async ({id,base64})=>{
      const db=await new Promise((resolve,reject)=>{
        const request=indexedDB.open('mediaforge-workshop-inactive-v1',1);
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>reject(request.error);
      });
      try{
        await new Promise((resolve,reject)=>{
          const tx=db.transaction('originals','readwrite');
          tx.oncomplete=()=>resolve();
          tx.onabort=()=>reject(tx.error);
          // Fixture-owned data only; leave the matching metadata row.
          const files=tx.objectStore('originals');
          if(base64===null)files.delete(id);
          else files.put(Uint8Array.from(atob(base64),c=>c.charCodeAt(0)).buffer,id);
        });
      }finally{db.close();}
    },{id,base64});
    const stored=id=>page.evaluate(async id=>{
      const lib=await import('/src/workshop/local-library.mjs');
      const result=await lib.readLocalCopy(id);
      return result instanceof ArrayBuffer?Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',result)),b=>b.toString(16).padStart(2,'0')).join(''):null;
    },id);
    await changeFixtureBody({id:missing});
    assert.equal(await stored(missing),null);
    const metadataBefore=await page.evaluate(async()=> (await (await import('/src/workshop/local-library.mjs')).listLocalCopies()));
    assert.equal(metadataBefore.length,120);
    const mismatched=exportRow.files[1];
    const changed=Buffer.from(mismatched.base64,'base64');
    changed[changed.length-1]^=1;
    await changeFixtureBody({id:mismatched.sha256,base64:changed.toString('base64')});
    let refusedDownloads=0;
    const sawRefusedDownload=()=>{refusedDownloads++;};
    page.on('download',sawRefusedDownload);
    await page.evaluate(()=>{
      const original=URL.createObjectURL;
      const probe=globalThis.__workshopCopyProbe={original,count:0};
      URL.createObjectURL=function(...args){probe.count++;return Reflect.apply(original,this,args);};
    });
    const filter=page.locator('#local-library-query');
    try{
      for(const [id,message] of [[missing,'Original file is missing. Nothing was downloaded. Restore a verified backup.'],
        [mismatched.sha256,'Stored bytes do not match the saved fingerprint. Nothing was downloaded. Check saved originals.']]){
        await filter.fill(id.slice(0,12));
        const row=page.locator('#local-library-rows').getByText('SHA-256 '+id,{exact:true}).locator('xpath=..');
        await row.getByRole('button',{name:/^Download copy of /}).click();
        await page.locator('#local-library-status').filter({hasText:message}).waitFor();
      }
      assert.equal(await page.evaluate(()=>globalThis.__workshopCopyProbe.count),0);
      assert.equal(refusedDownloads,0);
    }finally{
      page.off('download',sawRefusedDownload);
      await page.evaluate(()=>{
        URL.createObjectURL=globalThis.__workshopCopyProbe.original;
        delete globalThis.__workshopCopyProbe;
      });
      await filter.fill('');
    }
    const audit=page.getByRole('button',{name:'Check saved originals',exact:true});
    await audit.click();
    await page.getByText('118 of 120 originals matched their saved fingerprints. See the affected copies below. Nothing changed.',{exact:true}).waitFor();
    const issueText=await page.locator('#library-audit-issues li').allTextContents();
    assert.equal(issueText.length,2);
    assert.ok(issueText.some(text=>text.includes(missing.slice(0,12))&&text.includes('Original file missing.')));
    assert.ok(issueText.some(text=>text.includes(mismatched.sha256.slice(0,12))&&text.includes('Stored bytes do not match.')));
    assert.equal(await stored(missing),null);
    assert.equal(await stored(mismatched.sha256),digest(changed),'the audit never repairs or replaces data');
    await changeFixtureBody({id:mismatched.sha256,base64:mismatched.base64});
    const extra=Buffer.from('// ==UserScript==\n// @name Capacity guard\n// ==/UserScript==\n');
    const impossible=Buffer.from(JSON.stringify({format:'mediaforge-inactive-library',version:1,files:[
      exportRow.files.find(entry=>entry.sha256===missing),{sha256:digest(extra),base64:extra.toString('base64')},
    ]}));
    await picker.setInputFiles({name:'capacity-with-recovery.json',mimeType:'application/json',buffer:impossible});
    await page.getByText('2 verified inactive copies. Review below; nothing has been restored.',{exact:true}).waitFor();
    await restore.click();
    await page.getByText(/^Not enough room for the selected copies/).waitFor();
    assert.equal(await stored(missing),null,'capacity refusal cannot apply the recovery alone');
    await picker.setInputFiles({name:'recovery.json',mimeType:'application/json',buffer:received});
    await page.getByText('120 verified inactive copies. Review below; nothing has been restored.',{exact:true}).waitFor();
    await restore.click();
    await page.getByText('0 restored inactive; 119 already saved. 1 missing original recovered. No scripts were installed.',{exact:true}).waitFor();
    assert.equal(await stored(missing),missing);
    assert.deepEqual(await page.evaluate(async()=> (await (await import('/src/workshop/local-library.mjs')).listLocalCopies())),metadataBefore);
    await audit.click();
    await page.getByText('120 of 120 originals matched their saved fingerprints.',{exact:true}).waitFor();
    assert.equal(await page.locator('#library-audit-issues').isVisible(),false);
    console.log('Workshop library integrity: missing and same-size modified originals identified off-thread; audit made no writes; restored library all matched.');
    console.log('Workshop full library recovery: capacity refusal made no writes; a verified backup recovered only the missing exact source and preserved all metadata.');
    const orphan=metadataBefore[0];
    const novel=Buffer.from('// ==UserScript==\n// @name Orphan capacity candidate\n// ==/UserScript==\n');
    const novelId=digest(novel);
    assert.ok(!ids.includes(novelId));
    const toggleFixtureOrphan=(teardown)=>page.evaluate(async ({orphan,novelId,teardown})=>{
      const db=await new Promise((resolve,reject)=>{
        const open=indexedDB.open('mediaforge-workshop-inactive-v1',1);
        open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error);
      });
      try{
        await new Promise((resolve,reject)=>{
          const tx=db.transaction(['metadata','originals'],'readwrite');
          tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
          const meta=tx.objectStore('metadata');
          if(teardown){
            meta.put(orphan);
            meta.delete(novelId);
            tx.objectStore('originals').delete(novelId);
          }else meta.delete(orphan.id);
        });
      }finally{db.close();}
    },{orphan,novelId,teardown});
    const verifyNoNewCopy=async()=>{
      assert.equal(await stored(novelId),null);
      assert.equal(await stored(orphan.id),orphan.id);
      const current=await page.evaluate(async()=> (await (await import('/src/workshop/local-library.mjs')).listLocalCopies()));
      assert.deepEqual(current,metadataBefore.filter(entry=>entry.id!==orphan.id));
    };
    await toggleFixtureOrphan(false);
    try{
      const probe=await context.newPage();
      try{
        await probe.goto(page.url());
        await probe.getByText('My inactive scripts',{exact:true}).click();
        await probe.getByText('Back up or restore inactive copies',{exact:true}).click();
        await probe.getByRole('button',{name:'Check saved originals',exact:true}).click();
        const expectedAudit='119 of 119 originals matched their saved fingerprints. 1 stored original has no library entry. Original storage: 120 of 120 slots used. Nothing changed.';
        await probe.getByText(expectedAudit,{exact:true}).waitFor();
        assert.doesNotMatch(await probe.locator('#library-audit-status').textContent(),new RegExp(orphan.id.slice(0,12),'u'));
        await verifyNoNewCopy();
        const localBackup=Buffer.from(JSON.stringify({format:'mediaforge-inactive-library',version:1,
          files:[{sha256:novelId,base64:novel.toString('base64')}]}));
        await probe.getByLabel('Choose a Workshop backup',{exact:true}).setInputFiles({name:'orphan-capacity.json',mimeType:'application/json',buffer:localBackup});
        await probe.getByText('1 verified inactive copy. Review below; nothing has been restored.',{exact:true}).waitFor();
        await probe.getByRole('button',{name:'Restore inactive copies',exact:true}).click();
        await probe.getByText('Not enough room for the selected copies. Select fewer or free space, then retry. Nothing was restored.',{exact:true}).waitFor();
        await verifyNoNewCopy();
        await probe.getByLabel('Local userscript file',{exact:true}).setInputFiles({name:'orphan-capacity.user.js',mimeType:'text/javascript',buffer:novel});
        await probe.getByText('Ready to save an inactive copy. Nothing has been installed.',{exact:true}).waitFor();
        await probe.locator('#local-library-save').click();
        await probe.getByText('The library holds up to 120 copies. Remove one, then retry.',{exact:true}).waitFor();
        await verifyNoNewCopy();

        const orphanSource=exportRow.files.find(({sha256})=>sha256===orphan.id);
        const missingSource=exportRow.files.find(({sha256})=>sha256!==orphan.id);
        assert.ok(orphanSource&&missingSource);
        const corrupted=Buffer.from(orphanSource.base64,'base64');
        corrupted[corrupted.length-1]^=1;
        const mixedBackup=Buffer.from(JSON.stringify({format:'mediaforge-inactive-library',version:1,
          files:[orphanSource,missingSource]}));
        const readEntries=()=>page.evaluate(async()=>
          (await import('/src/workshop/local-library.mjs')).listLocalCopies());
        const withoutOrphan=metadataBefore.filter(entry=>entry.id!==orphan.id);
        const restoreMixed=async name=>{
          await probe.getByLabel('Choose a Workshop backup',{exact:true}).setInputFiles({
            name,buffer:mixedBackup,mimeType:'application/json'});
          await probe.getByText('2 verified inactive copies. Review below; nothing has been restored.',{exact:true}).waitFor();
          await probe.getByRole('button',{name:'Restore inactive copies',exact:true}).click();
        };
        try{
          await changeFixtureBody({id:missingSource.sha256});
          await changeFixtureBody({id:orphan.id,base64:corrupted.toString('base64')});
          await restoreMixed('orphan-mixed-conflict.json');
          await probe.getByText('The library has source records without matching entries. No copies were restored or overwritten.',{exact:true}).waitFor();
          assert.equal(await stored(orphan.id),digest(corrupted));
          assert.equal(await stored(missingSource.sha256),null);
          assert.deepEqual(await readEntries(),withoutOrphan);

          await changeFixtureBody({id:orphan.id,base64:orphanSource.base64});
          await restoreMixed('orphan-mixed-exact.json');
          await probe.getByText('1 restored inactive; 0 already saved. 1 missing original recovered. No scripts were installed.',{exact:true}).waitFor();
          assert.equal(await stored(orphan.id),orphan.id);
          assert.equal(await stored(missingSource.sha256),missingSource.sha256);
          const restored=await readEntries();
          assert.equal(restored.length,120);
          assert.deepEqual(restored.filter(entry=>entry.id!==orphan.id),withoutOrphan);
        }finally{
          await changeFixtureBody({id:orphan.id,base64:orphanSource.base64});
          await changeFixtureBody({id:missingSource.sha256,base64:missingSource.base64});
        }
        console.log('Workshop exact orphan relink: retained original bytes, recovered a missing body, and refused the mixed batch atomically on mismatch.');
      }finally{await probe.close();}
    }finally{await toggleFixtureOrphan(true);}
    assert.deepEqual(await page.evaluate(async()=> (await (await import('/src/workshop/local-library.mjs')).listLocalCopies())),metadataBefore);
    console.log('Workshop physical capacity: both save and restore refused a new original while an unmatched original still occupied a slot.');
    const repair=exportRow.files[2];
    const originalBody=Buffer.from(repair.base64,'base64'), damaged=Buffer.from(originalBody);
    damaged[damaged.length-1]^=1;
    await changeFixtureBody({id:repair.sha256});
    let recoveryProbe;
    try{
      recoveryProbe=await context.newPage();
      await recoveryProbe.goto(page.url());
      await recoveryProbe.getByText('My inactive scripts',{exact:true}).click();
      const saveFromDisk=async()=>{
        await recoveryProbe.getByLabel('Local userscript file',{exact:true}).setInputFiles({
          name:'repair-source.user.js',mimeType:'text/javascript',buffer:originalBody});
        await recoveryProbe.getByText('Ready to save an inactive copy. Nothing has been installed.',{exact:true}).waitFor();
        await recoveryProbe.locator('#local-library-save').click();
      };
      await saveFromDisk();
      await recoveryProbe.getByText('Missing original recovered from the selected bytes. Nothing was installed or run.',{exact:true}).waitFor();
      assert.equal(await stored(repair.sha256),repair.sha256);
      await changeFixtureBody({id:repair.sha256,base64:damaged.toString('base64')});
      await saveFromDisk();
      await recoveryProbe.getByText('The saved copy does not match these bytes. Nothing was overwritten. Check saved originals.',{exact:true}).waitFor();
      assert.equal(await stored(repair.sha256),digest(damaged));
      assert.deepEqual(await page.evaluate(async()=> (await (await import('/src/workshop/local-library.mjs')).listLocalCopies())),metadataBefore);
    }finally{
      await changeFixtureBody({id:repair.sha256,base64:repair.base64});
      await recoveryProbe?.close();
    }
    console.log('Workshop explicit original recovery: restored an exact missing body at 120 entries and refused to overwrite existing altered bytes.');
    if(process.env.MFGX_FULL_MANAGER==='1'){
      const {buildStoredZip}=require('../src/zip-core.js');
      const originals=Array.from({length:120},(_,i)=>{
        const name='Manager source '+String(i).padStart(3,'0');
        const bytes=Buffer.from('// ==UserScript==\r\n// @name '+name+'\r\n// ==/UserScript==\r\nwindow.managerBackupExecuted=true;\r\n');
        return {name,bytes,id:digest(bytes)};
      });
      const manifest=Object.fromEntries(originals.map(({name},i)=>[name,{position:120-i,config:{enabled:1}}]));
      const files=originals.map(({name,bytes})=>({name:name+'.user.js',data:bytes}));
      files.push({name:'violentmonkey',data:Buffer.from(JSON.stringify({scripts:manifest,values:{unsafe:'ignored'}}))});
      const zip=Buffer.from(await buildStoredZip(files).arrayBuffer());
      const makeJson=rows=>Buffer.from(JSON.stringify({version:'1',scripts:rows.map(({bytes})=>({source:bytes.toString('base64'),enabled:true}))}));
      const clearLibrary=()=>page.evaluate(async()=>{
        const lib=await import('/src/workshop/local-library.mjs');
        for(const copy of await lib.listLocalCopies())await lib.removeLocalCopy(copy.id);
      });
      await clearLibrary();
      await picker.setInputFiles({name:'over-capacity.json',mimeType:'application/json',buffer:makeJson([...originals,originals[0]])});
      await page.getByText('Choose a Tampermonkey File export version 1 with 1 to 120 originals.',{exact:true}).waitFor();
      assert.equal(await restore.isEnabled(),false);
      const cliInput=path.join(owned,'cli-manager.zip'),cliOutput=path.join(owned,'cli-reviewed.json');
      await fs.writeFile(cliInput,zip,{flag:'wx'});
      const python=process.env.MFGX_PYTHON||(process.platform==='win32'?'python':'python3');
      execFileSync(python,['-B',path.join(__dirname,'workshop_vm_backup.py'),cliInput,
        '--expected-count','120','--inactive-backup',cliOutput],{timeout:20000});
      const converted=await fs.readFile(cliOutput);
      assert.equal(JSON.parse(converted).version,2);
      assert.deepEqual(await fs.readFile(cliInput),zip);
      const fireSources=originals.map(({name,bytes},i)=>{
        const js=(i%3===0?'\uFEFF':'')+bytes.toString('utf8')+'// caf\u00e9 '+i+'\r\n';
        return {name,js,id:digest(Buffer.from(js,'utf8'))};
      });
      const fireSettings=(rows,withStyle=false)=>Buffer.from(JSON.stringify({
        autoUpdateInterval:0,sync:false,counter:true,globalExclude:'',cspExclude:'',
        template:{js:'not an original',css:''},
        ...Object.fromEntries(rows.map(({name,js},i)=>['_'+name,
          {name,js,css:'',enabled:i%2===0,storage:{fixture:'must not be restored'}}])),
        ...(withStyle?{_SkippedStyle:{name:'SkippedStyle',enabled:true,css:'body { --firemonkey-fixture: red; }'}}:{})
      }));
      const fireFull=fireSettings(fireSources);
      const fireMixed=fireSettings(fireSources.slice(0,119),true);
      const fireMarker='FireMonkey Settings export. Settings, values and permissions will not be restored.';
      const fireExpected=fireSources.map(row=>row.id).sort();
      await picker.setInputFiles({name:'firemonkey-mixed.json',buffer:fireMixed,mimeType:'application/json'});
      await page.getByText('119 verified inactive copies. Review below; nothing has been restored.',{exact:false}).waitFor();
      await page.getByText('1 userstyle was skipped.',{exact:false}).waitFor();
      await picker.setInputFiles({name:'firemonkey-over-capacity.json',buffer:fireSettings(fireSources,true),mimeType:'application/json'});
      await page.getByText('Choose a FireMonkey Settings export with 1 to 120 entries.',{exact:true}).waitFor();
      assert.equal(await restore.isEnabled(),false);
      assert.equal(await page.evaluate(async()=> (await (await import('/src/workshop/local-library.mjs')).listLocalCopies()).length),0);
      const fireInput=path.join(owned,'firemonkey-full-settings.json'),fireInventory=path.join(owned,'firemonkey.sha256'),
        fireOutput=path.join(owned,'firemonkey-reviewed.json');
      await fs.writeFile(fireInput,fireFull,{flag:'wx'});
      await fs.writeFile(fireInventory,fireExpected.join('\n')+'\n',{flag:'wx'});
      execFileSync(python,['-B',path.join(__dirname,'workshop_vm_backup.py'),fireInput,'--manager','firemonkey-json',
        '--expected-count','120','--expected-sha256',fireInventory,'--inactive-backup',fireOutput],{timeout:20000});
      const fireConverted=await fs.readFile(fireOutput);
      assert.equal(JSON.parse(fireConverted).version,2);
      assert.deepEqual(await fs.readFile(fireInput),fireFull);
      const baseExpected=originals.map(row=>row.id).sort();
      for(const [name,buffer,marker,expected=baseExpected] of [
        ['manager.zip',zip,'Violentmonkey local backup.'],
        ['manager.json',makeJson(originals),'Tampermonkey File export.'],
        ['cli-reviewed.json',converted,null],
        ['firemonkey-full.json',fireFull,fireMarker,fireExpected],
        ['firemonkey-reviewed.json',fireConverted,null,fireExpected],
      ]){
        await picker.setInputFiles({name,buffer,mimeType:'application/octet-stream'});
        await page.getByText('120 verified inactive copies. Review below; nothing has been restored.',{exact:false}).waitFor();
        if(marker)await page.getByText(marker,{exact:false}).waitFor();
        assert.equal(await page.evaluate(async()=> (await (await import('/src/workshop/local-library.mjs')).listLocalCopies()).length),0);
        await restore.click();
        await page.getByText('120 restored inactive; 0 already saved. No scripts were installed.',{exact:true}).waitFor();
        const output=await page.evaluate(async()=>{
          const lib=await import('/src/workshop/local-library.mjs');
          const ids=[];
          for(const {id} of await lib.listLocalCopies()){
            const hash=await crypto.subtle.digest('SHA-256',await lib.readLocalCopy(id));
            ids.push([...new Uint8Array(hash)].map(byte=>byte.toString(16).padStart(2,'0')).join(''));
          }
          return ids.sort();
        });
        assert.deepEqual(output,expected);
        assert.equal(await page.evaluate(()=>Boolean(window.managerBackupExecuted)),false);
        await clearLibrary();
      }
      console.log('Workshop manager full count: loaded 120 exact inactive originals each from Violentmonkey and Tampermonkey fixtures; refused a 121-copy backup.');
      console.log('Workshop CLI backup: 120 originals converted without modifying the ZIP and restored with exact digests in the packaged browser.');
      console.log('Workshop synthetic FireMonkey 3.12-shaped backup: 120 exact originals restored through both Settings JSON and CLI conversion; mixed userstyle skipped and over-capacity input refused.');
    }
    const syntheticDir=process.env.MFGX_SYNTHETIC_GM_FIXTURE_DIR;
    if(process.env.MFGX_VENDOR_ARCHIVE||syntheticDir){
      assert.ok(!(syntheticDir&&process.env.MFGX_VENDOR_ARCHIVE),'Select either authored or official archive evidence.');
      const label=syntheticDir?'Greasemonkey':{scriptcat:'ScriptCat',violentmonkey:'Violentmonkey'}[process.env.MFGX_VENDOR_MANAGER];
      assert.ok(label,'Supported archive fixture only');
      const evidence=syntheticDir?'synthetic Greasemonkey 4.14-shaped':'real '+label;
      const archive=await fs.readFile(syntheticDir?path.join(syntheticDir,'greasemonkey-full.zip'):process.env.MFGX_VENDOR_ARCHIVE);
      const converted=await fs.readFile(syntheticDir?path.join(syntheticDir,'greasemonkey-full.json'):process.env.MFGX_VENDOR_CONVERTED);
      const inventoryPath=syntheticDir?path.join(syntheticDir,'greasemonkey-full.sha256'):process.env.MFGX_VENDOR_EXPECTED_INVENTORY;
      const review=JSON.parse(converted);
      const count=review.files.length;
      assert.equal(review.version,2);
      assert.ok(count>=13&&count<=120);
      if(syntheticDir)assert.equal(count,120);
      const hashes=review.files.map(f=>[f.sha256,digest(Buffer.from(f.base64,'base64'))]);
      assert.ok(hashes.every(([recorded,actual])=>recorded===actual));
      const expected=hashes.map(([hash])=>hash).sort();
      const clear=()=>page.evaluate(async()=>{
        const lib=await import('/src/workshop/local-library.mjs');
        for(const {id} of await lib.listLocalCopies())await lib.removeLocalCopy(id);
      });
      await clear();
      if(syntheticDir){
        const over=await fs.readFile(path.join(syntheticDir,'greasemonkey-over-entries.zip'));
        // Authored ZIPs have no archive comment; inspect EOCD counts to prove the boundary.
        assert.equal(archive.readUInt32LE(archive.length-22),0x06054b50);
        assert.equal(over.readUInt32LE(over.length-22),0x06054b50);
        assert.equal(archive.readUInt16LE(archive.length-12),512);
        assert.equal(over.readUInt16LE(over.length-12),514);
        await picker.setInputFiles({name:'synthetic-gm-over-entries.zip',buffer:over,mimeType:'application/zip'});
        await page.getByText('ZIP exceeds the 512-entry limit (folders and companion files count). The local converter has the same limit. Use a smaller backup if available. Nothing was restored.',{exact:true}).waitFor();
        assert.equal(await restore.isEnabled(),false);
        assert.equal(await page.evaluate(async()=> (await (await import('/src/workshop/local-library.mjs')).listLocalCopies()).length),0);
      }
      const countInput=page.getByLabel('Expected originals (optional)',{exact:true});
      let fingerprints,inventory;
      if(inventoryPath){
        inventory=(await fs.readFile(inventoryPath,'utf8')).trimEnd().split(/\r?\n/u);
        assert.deepEqual([...inventory].sort(),expected,'independent originals must agree with the converter');
        await page.getByText('Verify exact originals (optional)',{exact:true}).click();
        fingerprints=page.getByLabel('Expected SHA-256 fingerprints',{exact:true});
      }
      for(const [file,buffer,detect] of [
        [syntheticDir?'synthetic-gm-full.zip':'official.zip',archive,syntheticDir?'Greasemonkey 4 local backup.':label+' local backup.'],
        ['converted.json',converted,null],
      ]){
        await countInput.fill(String(count-1));
        await picker.setInputFiles({name:file,mimeType:'application/octet-stream',buffer});
        await page.getByText(count+' verified inactive copies. Review below; nothing has been restored.',{exact:false}).waitFor();
        if(detect)await page.getByText(detect,{exact:false}).waitFor();
        if(syntheticDir)assert.match(await page.locator('#backup-count-status').innerText(),/Expected 119 originals, but this backup contains 120\. Nothing was restored\./u);
        assert.equal(await restore.isEnabled(),false);
        await countInput.fill(String(count));
        if(fingerprints){
          const changed=['0'.repeat(64),...inventory.slice(1)].join('\n');
          assert.ok(!inventory.includes('0'.repeat(64)));
          await fingerprints.fill(changed);
          await page.locator('#backup-inventory-status').getByText(/1 missing, 1 unexpected/).waitFor();
          assert.equal(await restore.isEnabled(),false,'equal source counts do not approve different bytes');
          await fingerprints.fill([...inventory].reverse().join('\n')+'\n');
          await page.locator('#backup-inventory-status').getByText('All '+count+' originals match the fingerprint inventory.',{exact:true}).waitFor();
        }
        assert.equal(await restore.isEnabled(),true);
        assert.equal(await page.evaluate(async()=> (await (await import('/src/workshop/local-library.mjs')).listLocalCopies()).length),0);
        await restore.click();
        await page.getByText(count+' restored inactive; 0 already saved. No scripts were installed.',{exact:true}).waitFor();
        const restored=await page.evaluate(async()=>{
          const lib=await import('/src/workshop/local-library.mjs');
          return await Promise.all((await lib.listLocalCopies()).map(async({id})=>{
            const hash=await crypto.subtle.digest('SHA-256',await lib.readLocalCopy(id));
            return [...new Uint8Array(hash)].map(n=>n.toString(16).padStart(2,'0')).join('');
          }));
        });
        assert.deepEqual(restored.sort(),expected);
        if(syntheticDir)assert.equal(await page.evaluate(()=>Boolean(globalThis.managerBackupExecuted)),false);
        await clear();
      }
      console.log('Workshop '+evidence+' archive: '+count+' inactive originals matched through direct ZIP and CLI conversion; wrong counts wrote nothing.');
      if(fingerprints)console.log('Workshop '+evidence+' inventory: '+count+' independent fingerprints; same-count substitution refused, corrected inventory restored exact bytes.');
      if(syntheticDir)console.log('Workshop synthetic Greasemonkey ZIP entries: 512 retained all 120 exact originals; 514 refused without output or restore.');
    }
    assert.deepEqual(requests,[]);
    console.log('Workshop full library backup: saved and restored 120 exact inactive originals; a large foreign file and corrupt native backup left the library untouched.');
  }finally{
    await context?.close();
    assert.equal(path.dirname(await fs.realpath(owned)),parent);
    await fs.rm(owned,{recursive:true,force:true,maxRetries:3});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
