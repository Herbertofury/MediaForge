'use strict';

const assert=require('node:assert/strict'), fs=require('node:fs/promises'), os=require('node:os');
const path=require('node:path'), http=require('node:http'), zlib=require('node:zlib');
const {chromium}=require('playwright');

(async()=>{
 const temp=await fs.mkdtemp(path.join(process.env.MFGX_TEMP_ROOT||os.tmpdir(),'mfgx-zip-selection-'));
 const extension=process.env.MFGX_EXTENSION_DIR||path.resolve(__dirname,'..');
 const media=Buffer.from('local fixture original video bytes');
 let context,server,hits=0;
 try{
   server=http.createServer((req,res)=>{
     if(req.url==='/fixture')return res.writeHead(200,{'Content-Type':'text/html'}).end('<title>ZIP fixture</title>');
     if(req.url!=='/original.mp4')return res.writeHead(404).end();
     hits++;
     res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':media.length}).end(media);
   });
   await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
   const origin='http://127.0.0.1:'+server.address().port;
   context=await chromium.launchPersistentContext(path.join(temp,'profile'),{
     headless:true,channel:'chromium',executablePath:process.env.CHROMIUM||undefined,acceptDownloads:true,
     ignoreDefaultArgs:['--disable-extensions'],downloadsPath:path.join(temp,'downloads'),
     args:['--disable-extensions-except='+extension,'--load-extension='+extension],
   });
   const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:18000});
   const id=new URL(worker.url()).host;
   const source=await context.newPage();
   await source.goto(origin+'/fixture');
   const panel=await context.newPage();
   await panel.goto('chrome-extension://'+id+'/sidepanel.html');
   await source.bringToFront();
   await panel.waitForFunction(url=>pageState?.page?.url===url&&document.querySelector('#pageMeta')?.textContent.includes('deep scan complete'),
     origin+'/fixture',{timeout:10000});
   const cdp=await context.newCDPSession(panel);
   await cdp.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:path.join(temp,'downloads')});
   await panel.evaluate(async origin=>{
     await chrome.storage.local.set({folder:'',saveAs:false,autoProbeSizes:false});
     quickMode='all';
     recordById=new Map([
       ['direct',{type:'video',url:origin+'/original.mp4'}],
       ['page-only',{type:'video',url:'blob:'+origin+'/fixture'}],
       ['unsupported',{type:'video',url:origin+'/player',nonDownloadable:true}],
     ]);
     selected=new Set(recordById.keys());
     syncSelectionUi();
   },origin);
   await panel.locator('#zipSelected').click();
   await panel.getByRole('status').filter({hasText:'2 of 3 selected cannot go in a ZIP'}).waitFor();
   assert.equal(hits,0);
   assert.equal(context.pages().filter(p=>p.url().includes('/zipper.html')).length,0);
   const workerBlocked=await panel.evaluate(async origin=>chrome.runtime.sendMessage({
     type:'mfgx:queueZip',records:[{type:'video',url:origin+'/original.mp4'},{type:'video',url:'blob:'+origin+'/fixture'}],
   }),origin);
   assert.equal(workerBlocked.ok,false);
   assert.match(workerBlocked.error,/every selected item/);
   assert.equal(hits,0);
   await panel.evaluate(()=>{selected=new Set(['direct']);syncSelectionUi();});
   await panel.locator('#zipSelected').click();
   await panel.waitForFunction(()=>!document.querySelector('#zipSelected').classList.contains('busy'),null,{timeout:10000});
   let saved;
   for(let attempt=0;attempt<100&&!saved;attempt++){
     saved=await panel.evaluate(async()=>(await chrome.downloads.search({state:'complete'})).find(row=>row.filename.endsWith('.zip')));
     if(!saved)await new Promise(r=>setTimeout(r,100));
   }
   assert.ok(saved, 'eligible selection failed. '+await panel.locator('#statusPill').innerText());
   assert.equal(hits,1);
   let zip;
   for(let attempt=0;attempt<20;attempt++){
     try{zip=await fs.readFile(saved.filename);break;}
     catch(error){if(attempt===19)throw error;await new Promise(r=>setTimeout(r,100));}
   }
   const end=zip.lastIndexOf(Buffer.from([0x50,0x4b,0x05,0x06]));
   assert.ok(end>=0,'complete ZIP directory');
   assert.equal(zip.readUInt16LE(end+10),1);
   const central=zip.readUInt32LE(end+16);
   assert.equal(zip.readUInt32LE(central),0x02014b50);
   const local=zip.readUInt32LE(central+42);
   assert.equal(zip.readUInt32LE(local),0x04034b50);
   const length=zip.readUInt32LE(central+20), method=zip.readUInt16LE(central+10);
   const start=local+30+zip.readUInt16LE(local+26)+zip.readUInt16LE(local+28);
   const bytes=zip.subarray(start,start+length);
   assert.ok(method===0||method===8);
   assert.deepEqual(method===0?bytes:zlib.inflateRawSync(bytes),media);
   assert.equal(await panel.locator('#zipSelectionNotice').isHidden(),true);
   console.log(JSON.stringify({mixedNotice:'2 of 3',workerRefusedPartial:true,noRequestBeforeDeselect:true,exactZIPBytes:media.length}));
 }finally{
   await context?.close();
   if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
   await fs.rm(temp,{recursive:true,force:true});
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
