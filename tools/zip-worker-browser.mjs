import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
import { chromium } from 'playwright';

const root=path.resolve(import.meta.dirname,'..'),out=path.join(root,'artifacts/zip-worker');
await fs.mkdir(out,{recursive:true});
const temp=await fs.mkdtemp(path.join(process.env.MFGX_TEMP_ROOT||os.tmpdir(),'mediaforge-zip-browser-'));
const packaged=process.env.MFGX_EXTENSION_DIR,extension=packaged||path.join(temp,'extension');
const excluded=new Set(['.git','.github','node_modules','local-evidence','artifacts']);
if(!packaged){
await fs.cp(root,extension,{recursive:true,filter:p=>!path.relative(root,p).split(path.sep).some(part=>excluded.has(part))});
await fs.copyFile(path.join(root,'manifest.chromium.json'),path.join(extension,'manifest.json'));
}
const sourceIdentity={};
for(const p of ['zipper.js','src/x-media.js','src/x-media-page.js','src/zip-core.js','src/zip-stream.js','vendor/zipjs/zip-core.min.js','manifest.json','converter.js'])sourceIdentity[p]=crypto.createHash('sha256').update(await fs.readFile(path.join(extension,p))).digest('hex');
// Locally generated 16x16 red WebM fixture (ffmpeg lavfi color, 5fps, 0.2s).
const gifSource=Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAIAEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggHq7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjEuNy4xMDNXQYxMYXZmNjEuNy4xMDNEiYhAaQAAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WIT3AqSJPVH2ycgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QL68IA4JCwgRC6gRCagQJVsIRVuYEBElTDZ/tzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYxLjcuMTAzc3PWY8CLY8WIT3AqSJPVH2xnyKFFo4dFTkNPREVSRIeUTGF2YzYxLjE5LjEwMSBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAwLjIwMDAwMDAwMAAfQ7Z1wueBAKO9gQAAgPACAJ0BKhAAEAAARwiFhYiFhIgCAgJ1qgP4A/oCDU0YAP79bvP/45k3MMT/jm3/8WE8DijI//FRABxTu2uRu4+zgQC3iveBAfGCAaPwgQM=','base64');
// Synthetic red, then blue: 16×16 VP9, 5 fps, 0.6 s apiece.
const clipSource=Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAJqEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggJU7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjEuNy4xMDNXQYxMYXZmNjEuNy4xMDNEiYhAksAAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WIiihR4/RJjeacgQAitZyDdW5kiIEAhoVWX1ZQOYOBASPjg4QL68IA4JCwgRC6gRCagQJVsIRVuYEBElTDZ0B/c3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2MS43LjEwM3Nz2mPAi2PFiIooUeP0SY3mZ8ilRaOHRU5DT0RFUkSHmExhdmM2MS4xOS4xMDEgbGlidnB4LXZwOWfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDEuMjAwMDAwMDAwAB9DtnVApueBAKOrgQAAgIJJg0IAAPAA9gA4JBwYSgAAMGAAABC///cdr////1/f////8irAAKOTgQDIAIYAQJKcAFAAAAMgAABCQKOTgQGQAIYAQJKcAE7gAAMgAABCQKOggQJYAIYAQJKcAFAAAAMgAAAAyf/09wKf//9kB//jQACjk4EDIACGAECSnABNQAADIAAAQkCjk4ED6ACGAECSnABQAAADIAAAQkAcU7trkbuPs4EAt4r3gQHxggGo8IED','base64');
let unavailable=true,partial=false;const bodies={'/one':Buffer.from('complete original one'),'\/two':Buffer.from('complete original two')};
const server=http.createServer((req,res)=>{if(req.url==='/two'&&unavailable){res.writeHead(403);res.end('fixture access expired');return;}const body=req.url==='/gif-source'?gifSource:req.url==='/clip-source.webm'?clipSource:bodies[req.url];if(!body){res.writeHead(404);res.end();return;}if(req.url==='/two'&&partial){const last=partial==='full'?body.length-1:3;res.writeHead(206,{'Content-Range':`bytes 0-${last}/${body.length}`,'Content-Type':'application/octet-stream'});res.end(body.subarray(0,last+1));return;}const send=()=>{res.writeHead(200,{'Content-Type':(req.url==='/gif-source'||req.url==='/clip-source.webm')?'video/webm':'application/octet-stream'});res.end(body);};if(req.url==='/one')setTimeout(send,100);else send();});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
function gifDelayTotal(bytes){
 let i=13,delay=0;
 if(bytes[10]&128)i+=3*(1<<((bytes[10]&7)+1));
 const skip=()=>{while(bytes[i])i+=1+bytes[i];i++;};
 while(i<bytes.length){
  const type=bytes[i++];if(type===0x3b)return delay;
  if(type===0x21){if(bytes[i++]===0xf9)delay+=bytes.readUInt16LE(i+2);skip();}
  else if(type===0x2c){const flags=bytes[i+8];i+=9;if(flags&128)i+=3*(1<<((flags&7)+1));i++;skip();}
  else throw new Error('Unexpected GIF block '+type);
 }
 throw new Error('Missing GIF trailer');
}
let context;const evidence={sourceIdentity,checks:{},errors:[]};
try{
 context=await chromium.launchPersistentContext(path.join(temp,'profile'),{...(process.env.CHROMIUM?{executablePath:process.env.CHROMIUM}:{channel:'chromium'}),headless:true,acceptDownloads:true,downloadsPath:path.join(temp,'downloads'),args:[`--disable-extensions-except=${extension}`,`--load-extension=${extension}`]});
 const expectedWorker = path.posix.join('/', JSON.parse(await fs.readFile(path.join(extension,'manifest.json'),'utf8')).background.service_worker);
 const isExtensionWorker=target=>{const url=new URL(target.url());return url.protocol==='chrome-extension:'&&url.pathname===expectedWorker;};
 const worker=context.serviceWorkers().find(isExtensionWorker)||
   await context.waitForEvent('serviceworker',{predicate:isExtensionWorker,timeout:18000});
 const id=new URL(worker.url()).host;evidence.extensionId=id;evidence.loadedExtensionPath=extension;
 // Observe receipts and seed jobs from a fully loaded trusted extension page.
 // A Playwright worker target may arrive before its extension bindings exist.
 const control=await context.newPage();
 await control.goto(`chrome-extension://${id}/manifest.json`);
 await control.evaluate(()=>{
   globalThis.zipReceipts=[];
   chrome.runtime.onMessage.addListener(message=>{
     if(['mfgx:zipDone','mfgx:gifDone'].includes(message.type))globalThis.zipReceipts.push(message);
   });
 });
 async function receiptFor(jobId){for(let i=0;i<100;i++){const result=await control.evaluate(id=>globalThis.zipReceipts.find(m=>m.jobId===id),jobId);if(result)return result;await new Promise(r=>setTimeout(r,50));}throw new Error(`ZIP receipt missing: ${jobId}`);}
 const longName='a'.repeat(236)+'.txt',secondName='a'.repeat(232)+' (2).txt';
 const records=[{url:origin+'/one',filename:longName},{url:origin+'/two',filename:longName}];
 async function openJob(jobId){await control.evaluate(async({jobId,records})=>chrome.storage.session.set({[`zipJob:${jobId}`]:{id:jobId,records,filename:`${jobId}.zip`,saveAs:false}}),{jobId,records});const page=await context.newPage();page.on('pageerror',e=>evidence.errors.push(String(e)));await page.goto(`chrome-extension://${id}/zipper.html#${jobId}`);return page;}
 const failedPage=await openJob('incomplete');
 await failedPage.waitForFunction(()=>document.querySelector('#status').textContent.includes('No archive was downloaded'));
 const failedReceipt=await receiptFor('incomplete');
 assert.equal(failedReceipt.ok,false);assert.match(failedReceipt.error,/selected file 2 of 2/);
 assert.equal((await control.evaluate(()=>chrome.downloads.search({}))).length,0);
 await failedPage.screenshot({path:path.join(out,'incomplete.png')});evidence.checks.incompleteSelectionCreatesNoDownload=true;
 unavailable=false;partial=true;const partialPage=await openJob('partial');
 await partialPage.waitForFunction(()=>document.querySelector('#status').textContent.includes('No archive was downloaded'));
 const partialReceipt=await receiptFor('partial');assert.equal(partialReceipt.ok,false);assert.match(partialReceipt.error,/partial response/);
 assert.equal((await control.evaluate(()=>chrome.downloads.search({}))).length,0);
 await partialPage.screenshot({path:path.join(out,'partial.png')});evidence.checks.partialHttpResponseCreatesNoDownload=true;
 partial='full';const successPage=await openJob('complete');
 await successPage.waitForFunction(()=>document.querySelector('#status').textContent.includes('ZIP saved'));
 const receipt=await receiptFor('complete');
 assert.equal(receipt.ok,true);assert.equal(receipt.count,2);assert.equal(receipt.failed,0);assert.equal(receipt.mode,'disk-stream');
 const [download]=await control.evaluate(id=>chrome.downloads.search({id}),receipt.downloadId);
 assert.equal(download?.state,'complete');const bytes=await fs.readFile(download.filename);
 execFileSync('unzip',['-tqq',download.filename]);
 const names=execFileSync('unzip',['-Z1',download.filename],{encoding:'utf8'}).trim().split('\n');
 assert.deepEqual(names,[longName,secondName]);
 assert.deepEqual(execFileSync('unzip',['-p',download.filename,longName]),bodies['/one']);
 assert.deepEqual(execFileSync('unzip',['-p',download.filename,secondName]),bodies['/two']);
 await successPage.waitForFunction(async()=>{
   const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('mediaforge-zip-v1');
   for await(const _ of dir.keys())return false;
   return true;
 });
 evidence.checks.temporaryArchiveCleaned=true;
 await fs.writeFile(path.join(out,'verified-complete.zip'),bytes);
 await successPage.screenshot({path:path.join(out,'complete.png')});
 evidence.checks.restoredAccessDownloadsCompleteSelection=true;evidence.checks.originalBytesAndCRCsMatch=true;evidence.checks.successReceiptRequiresCompletedDownload=true;evidence.checks.longDuplicateNamesRetainSelectionOrder=true;
 await context.addInitScript(()=>{
   if(!location.href.endsWith('/zipper.html#hidden-memory'))return;
   Object.defineProperty(navigator.storage,'getDirectory',{value:undefined,configurable:true});
   window.requestAnimationFrame=()=>{throw Error('Memory ZIP must not require paint.');};
 });
 const noPaint=await openJob('hidden-memory');
 await noPaint.waitForFunction(()=>document.querySelector('#status').textContent.includes('ZIP saved'),null,{polling:50});
 const memoryReceipt=await receiptFor('hidden-memory');
 assert.equal(memoryReceipt.mode,'memory-zip32');
 const [memoryDownload]=await control.evaluate(id=>chrome.downloads.search({id}),memoryReceipt.downloadId);
 assert.equal(memoryDownload.state,'complete');
 execFileSync('unzip',['-tqq',memoryDownload.filename]);
 assert.deepEqual(execFileSync('unzip',['-p',memoryDownload.filename,longName]),bodies['/one']);
 assert.deepEqual(execFileSync('unzip',['-p',memoryDownload.filename,secondName]),bodies['/two']);
 evidence.checks.memoryArchiveCompletesWithoutAnimationFrames=true;
 console.log('Memory ZIP: fallback completed without animation frames and both source files matched byte for byte.');
 const gifJob='gif-complete';
 await control.evaluate(async({gifJob,origin})=>chrome.storage.session.set({[`gifJob:${gifJob}`]:{sourceUrl:origin+'/gif-source',filename:'verified.gif',fps:5,saveAs:false}}),{gifJob,origin});
 const gifPage=await context.newPage();gifPage.on('pageerror',e=>evidence.errors.push(String(e)));
 await gifPage.goto(`chrome-extension://${id}/converter.html#${gifJob}`);
 await gifPage.waitForFunction(()=>document.querySelector('#status').textContent.includes('GIF saved'),{},{timeout:30000});
 const gifReceipt=await receiptFor(gifJob);assert.equal(gifReceipt.ok,true);
 const [gifDownload]=await control.evaluate(id=>chrome.downloads.search({id}),gifReceipt.downloadId);
 assert.equal(gifDownload.state,'complete');const gifBytes=await fs.readFile(gifDownload.filename);
 assert.equal(gifBytes.subarray(0,6).toString(),'GIF89a');assert.equal(gifBytes.at(-1),0x3b);
 await fs.writeFile(path.join(out,'verified.gif'),gifBytes);await gifPage.screenshot({path:path.join(out,'gif-complete.png')});
 evidence.checks.gifSuccessRequiresCompletedBrowserDownload=true;
 async function verifyJobCleared(key){
   for(let i=0;i<100;i++){
     if(!await control.evaluate(async k=>Object.hasOwn(await chrome.storage.session.get(k),k),key))return;
     await new Promise(resolve=>setTimeout(resolve,25));
   }
   throw new Error('Completed worker retained its job: '+key);
 }
 await verifyJobCleared('gifJob:'+gifJob);
 await verifyJobCleared('zipJob:complete');
 const driver=await context.newPage();
 await driver.goto(`chrome-extension://${id}/sidepanel.html`);
 async function openClip(){
   const editorEvent=context.waitForEvent('page').then(editor=>({editor}),error=>({error}));
   const queue=await driver.evaluate(url=>chrome.runtime.sendMessage({type:'mfgx:convertGif',record:{url,type:'video',filename:'colors.webm'},options:{reviewRange:true,fps:5,saveAs:false}}),origin+'/clip-source.webm');
   assert.equal(queue.ok,true,queue.error);
   const {editor,error}=await editorEvent;if(error)throw error; editor.on('pageerror',e=>evidence.errors.push(String(e)));
   await editor.locator('#clip-editor').waitFor({state:'visible'});
   assert.equal(await editor.locator('#clip-start').evaluate(el=>document.activeElement===el),true);
   assert.equal(await editor.locator('#video').evaluate(el=>el.controls),true);
   // The editor keeps its resumable source until the worker acknowledges cancellation or save.
   const resumable=await control.evaluate(async job=>(await chrome.storage.session.get('gifJob:'+job))['gifJob:'+job],queue.jobId);
   assert.equal(resumable?.reviewRange,true);
   assert.equal(resumable?.sourceUrl,origin+'/clip-source.webm');
   return {editor,jobId:queue.jobId};
 }
 const before=await control.evaluate(async()=> (await chrome.downloads.search({})).length);
 const canceled=await openClip();
 await canceled.editor.getByRole('button',{name:'Cancel',exact:true}).click();
 const canceledReceipt=await receiptFor(canceled.jobId);
 assert.equal(canceledReceipt.cancelled,true);
 await verifyJobCleared('gifJob:'+canceled.jobId);
 assert.equal((await control.evaluate(()=>chrome.downloads.search({}))).length,before);
 const edit=await openClip();
 await edit.editor.locator('#clip-start').fill('1.1');
 await edit.editor.locator('#clip-end').fill('0.7');
 await edit.editor.getByRole('button',{name:'Export GIF',exact:true}).click();
 await edit.editor.locator('#clip-error').waitFor({state:'visible'});
 assert.match(await edit.editor.locator('#clip-error').textContent(),/End time must be after start/);
 assert.equal((await control.evaluate(()=>chrome.downloads.search({}))).length,before);
 await edit.editor.getByRole('button',{name:'Use full video'}).click();
 assert.equal(await edit.editor.locator('#clip-start').inputValue(),'0');
 assert.equal(await edit.editor.locator('#clip-end').inputValue(),'');
 await edit.editor.locator('#video').evaluate(el=>{el.currentTime=0.8;});
 await edit.editor.getByRole('button',{name:'Set start from playhead'}).click();
 assert.equal(await edit.editor.locator('#clip-start').inputValue(),'0.8');
 await edit.editor.locator('#clip-end').fill('1.1');
 await edit.editor.screenshot({path:path.join(out,'gif-clip-editor.png')});
 await edit.editor.getByRole('button',{name:'Export GIF',exact:true}).click();
 await edit.editor.waitForFunction(()=>document.querySelector('#status').textContent.includes('GIF saved'),{},{timeout:35000});
 const clipReceipt=await receiptFor(edit.jobId);
 assert.equal(clipReceipt.ok,true);assert.equal(clipReceipt.startSeconds,0.8);assert.equal(clipReceipt.endSeconds,1.1);
 await verifyJobCleared('gifJob:'+edit.jobId);
 assert.ok(clipReceipt.filename.endsWith('-clip.gif'));
 const [clipDownload]=await control.evaluate(downloadId=>chrome.downloads.search({id:downloadId}),clipReceipt.downloadId);
 assert.equal(clipDownload.state,'complete');
 const clipBytes=await fs.readFile(clipDownload.filename);
 assert.equal(gifDelayTotal(clipBytes),30);
 const pixel=await driver.evaluate(async encoded=>{
  const bitmap=await createImageBitmap(await (await fetch('data:image/gif;base64,'+encoded)).blob());
  const canvas=new OffscreenCanvas(16,16), ctx=canvas.getContext('2d');ctx.drawImage(bitmap,0,0);
  const rgba=[...ctx.getImageData(6,6,1,1).data];bitmap.close();return rgba;
 },clipBytes.toString('base64'));
 assert.ok(pixel[2]>200&&pixel[0]<25&&pixel[1]<25&&pixel[3]===255, 'expected blue clip, got '+pixel);
 await fs.writeFile(path.join(out,'verified-trimmed.gif'),clipBytes);
 evidence.checks.gifClipRejectsInvalidRangeAndCancelDoesNotDownload=true;
 evidence.checks.gifClipSelectedBlueFramesAndExactCentisecondDuration=true;
 // Actual content script and MAIN-world interceptor, with only synthetic
 // routes for this X origin and CDN. No account or live request is used.
 const postId='1999999999999910011',nearbyId='1999999999999910022';
 const high='https://video.twimg.com/ext_tw_video/29999999001/pu/vid/1920x1080/original.mp4';
 const low='https://video.twimg.com/ext_tw_video/29999999001/pu/vid/640x360/fallback.mp4';
 const unrelated='https://video.twimg.com/ext_tw_video/29999999002/pu/vid/1920x1080/unrelated.mp4';
 let refresh=false, denied=false, lateDecode=false, attempts=[];
 const xPage=await context.newPage();
 xPage.on('pageerror',e=>evidence.errors.push(String(e)));
 await context.route('https://video.twimg.com/**',route=>{
   const link=route.request().url();attempts.push(link);
   if(lateDecode&&(link===high||link===low))return route.fulfill({status:200,contentType:'video/webm',body:clipSource});
   if(link===high&&denied)return route.fulfill({status:403,body:'Fixture access refused'});
   if(link===high)return route.fulfill({status:206,headers:{'Content-Range':`bytes 0-3/${gifSource.length}`},contentType:'video/webm',body:gifSource.subarray(0,4)});
   if(link===low)return route.fulfill({status:200,contentType:'video/webm',body:gifSource});
   return route.abort();
 });
 await context.route('https://x.com/**',route=>{
   const url=new URL(route.request().url());
   const variant=(url,width,height)=>({url,width,height,content_type:'video/mp4'});
   if(url.pathname==='/i/api/graphql/fixture/TweetDetail'){
     const media=[{type:'video',media_key:'7_selected',video_info:{variants:[
       variant(high,1920,1080),...(refresh?[variant(low,640,360),variant(unrelated,1900,1000)]:[])
     ]}}];
     return route.fulfill({json:{data:{tweet:{rest_id:postId,legacy:{extended_entities:{media}}}}}});
   }
   if(url.pathname==='/fixture/status/'+postId){
     const article=id=>'<article data-testid="tweet" id="post-'+id+'"><a href="/fixture/status/'+id+'"><time>Fixture</time></a><div role="group"><button data-testid="like">Like</button></div></article>';
     return route.fulfill({contentType:'text/html',body:'<!doctype html><main>'+article(postId)+article(nearbyId)+'</main>'});
   }
   return route.abort();
 });
 await xPage.goto('https://x.com/fixture/status/'+postId);
 await xPage.waitForFunction(()=>Boolean(window.__MFGX_INTERCEPTOR__&&window.fetch.__mfgxWrapped),{},{timeout:5000});
 const inline=xPage.locator('#post-'+postId+' .mfgx-x-gif');
 const fetchPost=()=>xPage.evaluate(()=>fetch('/i/api/graphql/fixture/TweetDetail').then(r=>r.json()));
 await fetchPost();
 await inline.waitFor({state:'visible'});
 assert.equal(await xPage.locator('#post-'+nearbyId+' .mfgx-x-gif').count(),0);
 refresh=true;
 await xPage.evaluate(async expected=>{
   const observation=new Promise((resolve,reject)=>{
     const timer=setTimeout(()=>reject(new Error('Late rendition update was not published')),3000);
     const listener=event=>{
       if(event.data?.source!=='mediaforge-gx/page/v1'||!event.data.items?.some(item=>item.variants?.some(v=>v.url===expected)))return;
       clearTimeout(timer);window.removeEventListener('message',listener);
       // Let the isolated-world listener consume the same posted message.
       setTimeout(resolve,0);
     };
     window.addEventListener('message',listener);
   });
   await fetch('/i/api/graphql/fixture/TweetDetail');await observation;
 },low);
 const newConverter=context.waitForEvent('page');
 await inline.click();
 const choice=await newConverter;
 const alternate=choice.getByRole('button',{name:'Use alternate source'});
 await alternate.waitFor({timeout:20000});
 assert.deepEqual(attempts,[high],'lower-ranked bytes were requested before the user chose them');
 await alternate.click();
 await xPage.waitForFunction(()=>document.querySelector('#mfgx-toast')?.textContent==='GIF saved',{},{timeout:35000});
 assert.deepEqual(attempts,[high,low]);
 const savedX=await control.evaluate(id=>globalThis.zipReceipts.find(r=>r.type==='mfgx:gifDone'&&r.filename?.includes(id)),postId);
 assert.equal(savedX.ok,true);
 const [xGif]=await control.evaluate(id=>chrome.downloads.search({id}),savedX.downloadId);
 assert.equal(xGif.state,'complete');
 const xGifBytes=await fs.readFile(xGif.filename);
 assert.equal(xGifBytes.subarray(0,6).toString(),'GIF89a');
 assert.equal(gifDelayTotal(xGifBytes),20);
 await fs.writeFile(path.join(out,'verified-x-rendition.gif'),xGifBytes);
 evidence.checks.lateOrdinaryXVideoUsesCurrentPostRenditionAndSavesFullGif=true;
 // An explicit refusal is not retried as if it were a short or stale file.
 denied=true;attempts=[];
 const downloadsBeforeRefusal=await control.evaluate(async()=> (await chrome.downloads.search({})).length);
 await inline.click();
 await xPage.waitForFunction(()=>document.querySelector('#mfgx-toast')?.textContent.includes('Video access was refused (403)'),{},{timeout:15000});
 assert.deepEqual(attempts,[high]);
 assert.equal((await control.evaluate(()=>chrome.downloads.search({}))).length,downloadsBeforeRefusal);
 evidence.checks.xRefusalDoesNotTryAlternateOrCreateDownload=true;
 // Inject just one late media error while real Chromium decodes the fixture.
 // Nothing on the live X origin is contacted; only the same attachment can retry.
 const lateJob='x-late-decode';
 lateDecode=true;denied=false;attempts=[];
 const downloadsBeforeRetry=await control.evaluate(async()=> (await chrome.downloads.search({})).length);
 await control.evaluate(({jobId,high,low,unrelated})=>chrome.storage.session.set({[`gifJob:${jobId}`]:{
   sourceUrl:high,filename:'verified-late-decode.gif',fps:5,saveAs:false,
   record:{variants:[{url:low,width:640,height:360},{url:unrelated,width:1920,height:1080}]},
 }}),{jobId:lateJob,high,low,unrelated});
 const latePage=await context.newPage();
 latePage.on('pageerror',error=>evidence.errors.push(String(error)));
 await latePage.addInitScript(()=>{
   if(location.hash!=='#x-late-decode')return;
   const time=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'currentTime');
   Object.defineProperty(HTMLMediaElement.prototype,'currentTime',{...time,set(value){
     if(!globalThis.injectedLateSeek&&value>=0.39&&this.readyState>=2&&this.currentTime>=0.19){
       globalThis.injectedLateSeek={from:this.currentTime,to:value,size:[this.videoWidth,this.videoHeight]};
       queueMicrotask(()=>this.dispatchEvent(new Event('error')));return;
     }
     time.set.call(this,value);
   }});
 });
 await latePage.goto(`chrome-extension://${id}/converter.html#${lateJob}`);
 const lateAlternate=latePage.getByRole('button',{name:'Use alternate source'});
 await lateAlternate.waitFor({timeout:20000});
 assert.deepEqual(attempts,[high]);
 assert.equal((await control.evaluate(async()=> (await chrome.downloads.search({})).length)),downloadsBeforeRetry);
 await lateAlternate.click();
 await latePage.waitForFunction(()=>document.querySelector('#status').textContent.includes('GIF saved'),{},{timeout:35000});
 assert.deepEqual(attempts,[high,low]);
 const injected=await latePage.evaluate(()=>globalThis.injectedLateSeek);
 assert.deepEqual(injected.size,[16,16]);assert.ok(injected.from>=0.19&&injected.to>=0.39);
 const outcomes=await control.evaluate(id=>globalThis.zipReceipts.filter(r=>r.jobId===id),lateJob);
 assert.deepEqual(outcomes.map(r=>r.ok),[false,true]);
 const recovered=outcomes.at(-1);
 const [recoveredDownload]=await control.evaluate(id=>chrome.downloads.search({id}),recovered.downloadId);
 assert.equal(recoveredDownload.state,'complete');
 assert.equal((await control.evaluate(async()=> (await chrome.downloads.search({})).length)),downloadsBeforeRetry+1);
 const recoveredBytes=await fs.readFile(recoveredDownload.filename);
 assert.equal(gifDelayTotal(recoveredBytes),120);
 const samples=await driver.evaluate(async encoded=>{
   const decoder=new ImageDecoder({data:Uint8Array.from(atob(encoded),char=>char.charCodeAt(0)),type:'image/gif'});
   await decoder.tracks.ready;
   const track=decoder.tracks.selectedTrack;
   const canvas=new OffscreenCanvas(16,16),ctx=canvas.getContext('2d');
   const pixels=[];
   for(const frameIndex of [0,track.frameCount-1]){
     const {image}=await decoder.decode({frameIndex});
     ctx.drawImage(image,0,0);image.close();
     pixels.push([...ctx.getImageData(6,6,1,1).data]);
   }
   decoder.close();return pixels;
 },recoveredBytes.toString('base64'));
 assert.ok(samples[0][0]>200&&samples[0][2]<25,'expected red opening sample: '+samples[0]);
 assert.ok(samples[1][2]>200&&samples[1][0]<25,'expected blue final sample: '+samples[1]);
 await fs.writeFile(path.join(out,'verified-late-decode.gif'),recoveredBytes);
 evidence.checks.xLateDecodeRestartsAndSavesExactlyOneCompleteGif=true;
 evidence.lateDecode={injected,samples,centiseconds:120};



 evidence.gifSha256=crypto.createHash('sha256').update(gifBytes).digest('hex');
 evidence.archiveSha256=crypto.createHash('sha256').update(bytes).digest('hex');assert.deepEqual(evidence.errors,[]);
}catch(error){evidence.failure=String(error.stack||error);console.error(evidence.failure);throw error;}
finally{await fs.writeFile(path.join(out,'evidence.json'),JSON.stringify(evidence,null,2));await context?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await fs.rm(temp,{recursive:true,force:true});}
console.log(JSON.stringify(evidence));
