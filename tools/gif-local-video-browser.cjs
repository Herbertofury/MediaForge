'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {execFileSync}=require('node:child_process'),{chromium}=require('playwright');
const {timing}=require('./gif-file-timing.cjs');
const {readyPackagedWorker,unpackedExtensionId}=require('./content-frame-settings-browser.cjs');
const {createHash}=require('node:crypto');
(async()=>{
 const ext=await fs.realpath(process.env.MFGX_EXTENSION_DIR);
 const root=await fs.realpath(process.env.MFGX_TEMP_ROOT);
 const dir=await fs.mkdtemp(path.join(root,'gif-'));
 const file=path.join(dir,'local-sample.webm');
 execFileSync(process.env.FFMPEG||'ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=32x24:rate=20:duration=1.2',
  '-threads','1','-c:v','libvpx-vp9','-deadline','realtime',file],{timeout:15000});
 const profile=path.join(dir,'profile'),downloads=path.join(dir,'downloads');
 await fs.mkdir(path.join(profile,'Default'),{recursive:true});await fs.mkdir(downloads);
 await fs.writeFile(path.join(profile,'Default','Preferences'),JSON.stringify({
  download:{default_directory:downloads,prompt_for_download:false},
 }),{flag:'wx'});
 const context=await chromium.launchPersistentContext(profile,{
  headless:true,chromiumSandbox:true,acceptDownloads:true,executablePath:process.env.CHROMIUM||undefined,
  args:['--load-extension='+ext,'--disable-extensions-except='+ext,'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1']});
 try{
  const startup=new Set(context.pages()),external=[];
  await context.route(/^https?:\/\//u,r=>{
   let initial=false;try{initial=startup.has(r.request().frame().page());}catch{}
   if(!initial)external.push(r.request().url());return r.abort();
  });
  const manifest=JSON.parse(await fs.readFile(path.join(ext,'manifest.json'),'utf8'));
  const worker=await readyPackagedWorker(context,manifest,unpackedExtensionId(ext));
  const panel=await context.newPage();await panel.goto(new URL('/sidepanel.html',worker.url()).href);
  const link=panel.getByRole('link',{name:/Convert local video to GIF/u});
  if(process.env.MFGX_BASELINE==='1'){
   assert.equal(await link.count(),0);
   console.log(JSON.stringify({browser:context.browser()?.version(),baselineNoOfflineConverterEntry:true}));return;
  }
  const prefs={gifFps:20,gifMaxWidth:16,gifQuality:'clean',saveAs:false,folder:'Authored clips'};
  await panel.evaluate(prefs=>chrome.storage.local.set(prefs),prefs);
  const state=()=>panel.evaluate(async()=>({
   settings:await chrome.storage.local.get(null),
   localJobs:Object.keys(await chrome.storage.session.get(null)).filter(k=>/gif/i.test(k)),
   saves:(await chrome.downloads.search({})).length,
  }));
  const before=await state();assert.equal(before.saves,0);
  const [converter]=await Promise.all([context.waitForEvent('page',{timeout:10000}),link.press('Enter')]);
  await converter.waitForURL(url=>url.protocol==='chrome-extension:'&&url.pathname==='/converter.html'&&url.search==='?local=1');
  const picker=converter.getByLabel('Choose a local video',{exact:true});
  const review=converter.getByRole('button',{name:'Review selected video',exact:true});
  await picker.setInputFiles({name:'not-video.txt',mimeType:'text/plain',buffer:Buffer.from('inert wrong format')});
  await review.press('Enter');
  await converter.getByText(/Choose a nonempty MP4/u).waitFor({timeout:6000});
  assert.deepEqual(await state(),before);
  await picker.setInputFiles({name:'broken.webm',mimeType:'video/webm',buffer:Buffer.from('Not an encoded video')});
  await review.press('Enter');
  await converter.getByText(/Media loadedmetadata failed/u).waitFor({timeout:16000});
  await picker.waitFor();
  assert.equal(await converter.locator('#video').getAttribute('src'),null);
  assert.deepEqual(await state(),before);
  await picker.setInputFiles(file);
  assert.deepEqual(await state(),before);
  await review.press('Enter');
  await converter.getByText('Preview the video and choose what to export.',{exact:true}).waitFor({timeout:14000});
  assert.deepEqual(await converter.locator('#video').evaluate(v=>[v.currentSrc.startsWith('blob:'),v.videoWidth,v.videoHeight]),[true,32,24]);
  assert.deepEqual(await state(),before);
  await converter.getByRole('button',{name:'Cancel',exact:true}).press('Enter');
  await picker.waitFor();
  await converter.getByText('GIF export canceled. Nothing was saved.',{exact:true}).waitFor();
  assert.equal(await converter.locator('#video').getAttribute('src'),null);
  assert.deepEqual(await state(),before);
  await picker.setInputFiles(file);
  await review.press('Enter');
  await converter.getByText('Preview the video and choose what to export.',{exact:true}).waitFor({timeout:14000});
  await converter.getByLabel('Start (seconds)',{exact:true}).fill('.20');
  await converter.getByLabel('End (seconds)',{exact:true}).fill('.70');
  await converter.getByLabel('End (seconds)',{exact:true}).press('Enter');
  assert.equal(await converter.getByRole('button',{name:'Export GIF',exact:true}).isVisible(),true);
  assert.deepEqual(await state(),before);
  const native=await context.newCDPSession(converter);
  await native.send('Browser.setDownloadBehavior',{behavior:'default'});
  await converter.getByRole('button',{name:'Export GIF',exact:true}).press('Enter');
  await converter.getByText('GIF saved.',{exact:true}).waitFor({timeout:18000});
  const filename='local-sample-clip.gif';
  const gif=await fs.readFile(path.join(downloads,prefs.folder,filename));
  assert.equal(gif.subarray(0,6).toString(),'GIF89a');
  assert.deepEqual([gif.readUInt16LE(6),gif.readUInt16LE(8)],[16,12]);
  assert.equal(timing(gif).durationMs,500);
  await converter.getByText('GIF saved.',{exact:true}).waitFor();
  await converter.reload();
  await picker.waitFor();
  assert.equal(await converter.locator('#video').getAttribute('src'),null);
  assert.deepEqual(await state(),{...before,saves:1});
  assert.deepEqual(external,[]);
  console.log(JSON.stringify({browser:context.browser()?.version(),offlineFilePicker:true,wrongFileRefused:true,decodeFailureReturnedToPicker:true,
   sourceDecoded:[32,24],explicitClip:[.2,.7],nativeGif:[16,12],durationMs:500,filename,
   cancelSavedNothing:true,fieldEnterDidNotExport:true,gifSha256:createHash('sha256').update(gif).digest('hex'),
   noFileOrJobPersisted:true,settingsUnchanged:true,externalRequests:0}));
 }finally{
  await context.close();
  assert.equal(path.dirname(await fs.realpath(dir)),root);
  await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
