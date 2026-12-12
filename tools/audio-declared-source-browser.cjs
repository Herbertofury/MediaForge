'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {createServer}=require('node:http'),{createHash}=require('node:crypto'),{chromium}=require('playwright');
const {readyPackagedWorker,unpackedExtensionId}=require('./content-frame-settings-browser.cjs');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const samples=256, wav=Buffer.alloc(44+samples*2);
wav.write('RIFF',0);wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);
wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(samples*2,40);
for(let i=0;i<samples;i++)wav.writeInt16LE(Math.round(3000*Math.sin(i/4)),44+i*2);
const opaque=Buffer.from(wav);
for(let i=0;i<samples;i++)opaque.writeInt16LE(Math.round(1900*Math.sin(i/6)),44+i*2);
const pageHtml='<link rel="icon" href="data:,"><title>Authored audio sources</title><main>'+
 '<audio preload="none" controls><source src="/file/primary" type="audio/wav"><source src="/file/alternate" type="audio/ogg; codecs=opus"></audio>'+
 '<audio preload="none" controls><source src="/file/conflict" type="audio/wav"><source src="/file/conflict" type="audio/ogg"></audio>'+
 '<audio preload="none" controls src="/file/parent"><source src="/file/parent" type="audio/wav"></audio>'+
 '<audio preload="none" controls><source src="/file/explicit.flac" type="audio/wav"></audio></main>';
(async()=>{
 const ext=await fs.realpath(process.env.MFGX_EXTENSION_DIR);
 const root=await fs.realpath(process.env.MFGX_TEMP_ROOT);
 const owned=await fs.mkdtemp(path.join(root,'audio-'));
 const profile=path.join(owned,'profile'),downloads=path.join(owned,'downloads');
 await fs.mkdir(path.join(profile,'Default'),{recursive:true});await fs.mkdir(downloads);
 await fs.writeFile(path.join(profile,'Default','Preferences'),JSON.stringify({download:{default_directory:downloads,prompt_for_download:false}}),{flag:'wx'});
 const hits=[],offsite=[];
 const web=createServer((req,res)=>{
  if(req.url==='/')return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(pageHtml);
  hits.push([req.method,req.url]);
  const body=req.url==='/file/primary'?wav:req.url==='/file/conflict'?opaque:null;
  if(!body)return res.writeHead(404).end();
  res.writeHead(200,{'Content-Type':'application/octet-stream','X-Content-Type-Options':'nosniff','Content-Length':body.length,'Cache-Control':'no-store'});
  return res.end(req.method==='HEAD'?undefined:body);
 });
 let context;
 try{
  await new Promise((resolve,reject)=>web.listen(0,'127.0.0.1',resolve).once('error',reject));
  const origin='http://127.0.0.1:'+web.address().port;
  context=await chromium.launchPersistentContext(profile,{headless:true,chromiumSandbox:true,acceptDownloads:true,
   executablePath:process.env.CHROMIUM,
   args:['--load-extension='+ext,'--disable-extensions-except='+ext,'--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1']});
  context.setDefaultTimeout(12000);
  const start=new Set(context.pages());
  await context.route(/^https?:\/\//u,r=>{
   if(new URL(r.request().url()).origin===origin)return r.continue();
   let initial=false;try{initial=start.has(r.request().frame().page());}catch{}
   if(!initial)offsite.push(new URL(r.request().url()).origin);return r.abort();
  });
  const manifest=JSON.parse(await fs.readFile(path.join(ext,'manifest.json'),'utf8'));
  const worker=await readyPackagedWorker(context,manifest,unpackedExtensionId(ext));
  await worker.evaluate(()=>chrome.storage.local.set({autoProbeSizes:false,saveAs:false,folder:'Authored audio'}));
  const source=await context.newPage();await source.goto(origin);
  const panel=await context.newPage();await panel.goto(new URL('/sidepanel.html',worker.url()).href);
  const native=await context.newCDPSession(panel);await native.send('Browser.setDownloadBehavior',{behavior:'default'});
  await source.bringToFront();
  await panel.locator('#pageMeta').getByText(/deep scan complete/u).waitFor();
  await panel.locator('[data-quick=all]').click();
  const observed=await panel.evaluate(()=>Object.fromEntries(records.filter(r=>r.type==='audio'&&new URL(r.url).pathname.startsWith('/file/'))
    .map(r=>[new URL(r.url).pathname,r.ext])));
  const baseline=process.env.MFGX_BASELINE==='1';
  const expected={'/file/primary':baseline?'mp3':'wav','/file/alternate':baseline?'mp3':'ogg','/file/conflict':baseline?'mp3':'bin','/file/parent':baseline?'mp3':'bin','/file/explicit.flac':'flac'};
  assert.deepEqual(observed,expected);
  assert.deepEqual(hits,[],'discover format without speculative network');
  const reports=[];
  for(const [asset,expectedExt,body] of [['primary',baseline?'.mp3':'.wav',wav],['conflict',baseline?'.mp3':'.bin',opaque]]){
   const button=panel.locator('.media-card').filter({hasText:'/file/'+asset}).getByRole('button',{name:'Download',exact:true});
   await button.press('Enter');
   let nativeFile;
   for(let i=0;!nativeFile&&i<100;i++){
    [nativeFile]=await worker.evaluate(url=>chrome.downloads.search({url,state:'complete'}),origin+'/file/'+asset);
    if(!nativeFile)await new Promise(resolve=>setTimeout(resolve,60));
   }
   assert.ok(nativeFile);
   assert.equal(path.extname(nativeFile.filename),expectedExt);
   const local=await fs.realpath(nativeFile.filename);
   const relative=path.relative(await fs.realpath(downloads),local);
   assert.ok(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative));
   const saved=await fs.readFile(local);
   assert.deepEqual(saved,body);
   assert.equal(saved.readUInt32LE(24),8000);
   assert.equal(saved.readUInt32LE(40),samples*2);
   reports.push({asset,extension:path.extname(local),bytes:saved.length,sha256:sha(saved),sampleRate:8000,samples});
  }
  assert.deepEqual(hits,[['GET','/file/primary'],['GET','/file/conflict']]);
  assert.deepEqual(offsite,[]);
  console.log(JSON.stringify({browser:context.browser()?.version(),baseline,reports,observed,byteExact:true,assetGets:2,offsiteRequests:0}));
 }finally{
  await context?.close();web.closeAllConnections();
  if(web.listening)await new Promise(r=>web.close(r));
  assert.equal(path.dirname(await fs.realpath(owned)),root);
  await fs.rm(owned,{recursive:true,force:true,maxRetries:3});
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
