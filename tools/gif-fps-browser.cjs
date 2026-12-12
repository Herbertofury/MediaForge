'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {chromium}=require('playwright');
const {timing}=require('./gif-file-timing.cjs');
(async()=>{
 const parent=await fs.realpath(process.env.MFGX_TEMP_ROOT||os.tmpdir());
 const dir=await fs.mkdtemp(path.join(parent,'mediaforge-fps-'));
 const runtime=process.env.MFGX_EXTENSION_DIR||path.resolve(__dirname,'..');
 const textured=process.env.MFGX_FPS_TEXTURED==='1';
 const sourceFps=Number(process.env.MFGX_SOURCE_FPS||50);
 assert.ok([50,120].includes(sourceFps)&&!(sourceFps===120&&textured),'Use a 50 FPS fixture or the 120 FPS frame barcode.');
 const variable=process.env.MFGX_GIF_VFR==='1';
 const barcode=sourceFps===120||variable;
 const fixtureName=variable?'motion.mp4':'motion.webm';
 const ffmpeg=process.env.FFMPEG||'ffmpeg';
 // Each value is a presentation time in a 1 ms timebase. The duplicated final
 // frame supplies the last millisecond without introducing a new picture.
 const starts=[0,33,94,153,313,327,333,337,507,747,893,957,999];
 const expectedHolds=[[0,40],[1,60],[2,60],[3,160],[4,20],[7,180],[8,240],[9,140],[10,60],[11,40]];
 assert.ok(!variable||(!textured&&sourceFps===50),'The VFR fixture is separate from the CFR fixtures.');
 const originalProof=process.env.MFGX_ORIGINAL_FPS_PROOF==='1';
 assert.ok(!originalProof||sourceFps===120,'The original-download check uses the 120 FPS fixture.');
 const baseline=process.env.MFGX_PALETTE_BASELINE;
 // Optional controlled comparison: swap only the palette module on loopback.
 const renderFixture=barcode?"nullsrc=s=64x48:r=120:d=1,geq=lum='if(bitand(N,pow(2,floor(X/8))),210,40)':cb=128:cr=128":
   textured?'testsrc2=s=256x192:r=50:d=1':"nullsrc=s=64x48:r=50:d=1,geq=lum='40+3*N+mod(X,12)':cb=128:cr=128";
 const barcodeFilter='scale=8:1:flags=area,format=gray';
 const frameIds=raw=>Array.from({length:raw.length/8},(_,i)=>
   raw.subarray(i*8,i*8+8).reduce((n,value,bit)=>n+(value>125?1<<bit:0),0));
 const allowed=new Set(['/converter.html','/converter.js','/src/download-path.js','/src/x-media.js','/src/gif-utils.mjs','/src/quantize.mjs','/src/gif-dither-wasm.mjs','/src/gif-dither.wasm','/src/gif-clean-palette.wasm','/vendor/gifenc/gifenc.mjs']);
 let browser, server, extensionSession;
 try{
  const source=path.join(dir,fixtureName);
  if(variable){
   const setpts=starts.slice(0,-1).reduceRight((tail,ms,i)=>`if(eq(N,${i}),${ms},${tail})`,String(starts.at(-1)));
   const input="nullsrc=s=64x48:r=1000:d=0.013,geq=lum='if(bitand(min(N,11),pow(2,floor(X/8))),210,40)':cb=128:cr=128";
   execFileSync(ffmpeg,['-v','error','-f','lavfi','-i',input,'-vf',`setpts='${setpts}'`,'-c:v','libaom-av1','-crf','12','-cpu-used','6','-lag-in-frames','0',
    '-pix_fmt','yuv420p','-enc_time_base','1/1000','-fps_mode','passthrough','-video_track_timescale','1000','-movflags','+faststart',source],{timeout:12000});
   const sourceTiming=JSON.parse(execFileSync(process.env.FFPROBE||'ffprobe',['-v','error','-show_entries',
    'frame=best_effort_timestamp_time,duration_time,pkt_duration_time:format=duration','-of','json',source],{timeout:10000}));
   assert.equal(Number(sourceTiming.format.duration),1);
   assert.deepEqual(sourceTiming.frames.map(frame=>[frame.best_effort_timestamp_time,frame.duration_time??frame.pkt_duration_time]
    .map(seconds=>Math.round(Number(seconds)*1000))),starts.map((start,i)=>[start,(starts[i+1]??1000)-start]),
    'verify the variable-rate source is contiguous and exactly one second');
   const raw=execFileSync(ffmpeg,['-v','error','-i',source,'-vf',barcodeFilter,'-enc_time_base','1/1000',
    '-fps_mode','passthrough','-f','rawvideo','pipe:1'],{timeout:10000});
   assert.equal(raw.length,starts.length*8);
   assert.deepEqual(frameIds(raw),starts.map((_,i)=>Math.min(i,11)));
  }else{
   execFileSync(ffmpeg,['-v','error','-f','lavfi','-i',renderFixture,'-c:v','libvpx-vp9','-lossless','1',source],{timeout:12000});
  }
  if(sourceFps===120){
   const raw=execFileSync(process.env.FFMPEG||'ffmpeg',['-v','error','-i',source,'-vf',barcodeFilter,'-fps_mode','passthrough','-f','rawvideo','pipe:1'],{timeout:10000});
   assert.equal(raw.length,120*8);
   assert.deepEqual(frameIds(raw),Array.from({length:120},(_,i)=>i),'input has every distinct 120 FPS frame index');
  }
  server=http.createServer(async(req,res)=>{
   try{
    if(req.url==='/'+fixtureName){
      const file=await fs.readFile(source);
      return res.writeHead(200,{'Content-Type':variable?'video/mp4':'video/webm','Content-Length':file.length}).end(file);
    }
    if(req.url==='/high-fps'&&originalProof)return res.writeHead(200,{'Content-Type':'text/html'}).end(
      '<title>Original high-rate video</title><main><video preload="none" src="/motion.webm"></video></main>');
    if(!allowed.has(req.url)||((req.url==='/src/gif-dither.wasm'||req.url==='/src/gif-clean-palette.wasm')&&process.env.MFGX_HIDE_DITHER_WASM==='1'))return res.writeHead(404).end();
    res.writeHead(200,{'Content-Type':req.url.endsWith('html')?'text/html':req.url.endsWith('wasm')?'application/wasm':'text/javascript'}).end(await fs.readFile(baseline&&req.url==='/src/quantize.mjs'?baseline:path.join(runtime,req.url)));
   }catch{res.end();}
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM||undefined});
  const targets=(process.env.MFGX_FPS_TARGETS||'30,40,50').split(',').map(Number);
  assert.ok(targets.length && targets.every(fps=>[30,40,50].includes(fps)));
  assert.ok(!variable||(targets.length===1&&targets[0]===50),'The VFR hold oracle uses the 50 FPS sampling grid.');
  for(const fps of targets){
   const context=await browser.newContext();
   await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
   await context.addInitScript(({origin,fps,quality,fixtureName})=>{
    window.mediaForgeProof={started:performance.now(),downloads:0,rustFrames:0};
    const instantiate=WebAssembly.instantiate.bind(WebAssembly);
    WebAssembly.instantiate=async(...args)=>{
     const result=await instantiate(...args), exports=result.instance?.exports;
     if(!exports?.map||!exports?.reserve)return result;
     return {...result,instance:{exports:{...exports,map(...inputs){
      const ok=exports.map(...inputs);if(ok===1)window.mediaForgeProof.rustFrames++;return ok;
     }}}};
    };
    const store={get:async key=>({[key]:{sourceUrl:origin+'/'+fixtureName,fps,filename:'proof.gif',quality}})};
    Object.defineProperty(window,'chrome',{value:{storage:{session:store},tabs:{getCurrent(){}},
     downloads:{async download({url}){window.mediaForgeProof.downloads++;const bytes=new Uint8Array(await (await fetch(url)).arrayBuffer());
      window.mediaForgeProof.base64=btoa(Array.from(bytes,b=>String.fromCharCode(b)).join(''));
      window.mediaForgeProof.savedBytes=bytes.length;return 7;},
      search:async({id})=>id===7&&window.mediaForgeProof.savedBytes?[{id,state:'complete',exists:true,
      fileSize:window.mediaForgeProof.savedBytes}]:[],onChanged:{addListener(){},removeListener(){}}},
     runtime:{sendMessage(message){if(message.type==='mfgx:gifDone')window.mediaForgeProof.complete={...message,elapsed:performance.now()-window.mediaForgeProof.started};return Promise.resolve({ok:true});}}}});
   },{origin,fps,fixtureName,quality:process.env.MFGX_GIF_QUALITY||'maximum'});
   const page=await context.newPage();await page.goto(origin+'/converter.html#speed');
   await page.waitForFunction(()=>window.mediaForgeProof?.complete,{},{timeout:155000});
   const result=await page.evaluate(()=>window.mediaForgeProof);
   if(process.env.MFGX_EXPECT_DITHER==='rust')assert.ok(result.rustFrames>0,'GIF export did not actually map frames with Rust');
   if(process.env.MFGX_EXPECT_DITHER==='js')assert.equal(result.rustFrames,0,'expected JS fallback');
   assert.equal(result.complete.ok,true,JSON.stringify(result.complete));assert.equal(result.downloads,1);
   const bytes=Buffer.from(result.base64,'base64'), report=timing(bytes);
   assert.equal(report.frames,variable?expectedHolds.length:fps,JSON.stringify(report));
   assert.equal(report.durationMs,1000);
   assert.ok(Math.min(...report.delays)>=2);
   const gif=path.join(dir,'proof-'+fps+'.gif');
   await fs.writeFile(gif,bytes);
   const decoded=execFileSync(process.env.FFMPEG||'ffmpeg',['-v','error','-ignore_loop','1','-i',gif,'-vf',barcode?barcodeFilter:'scale=1:1,format=gray','-fps_mode','passthrough','-f','rawvideo','pipe:1'],{timeout:10000});
   assert.equal(decoded.length,report.frames*(barcode?8:1));
   let sampledSourceFrames;
   if(variable){
    sampledSourceFrames=frameIds(decoded);
    assert.deepEqual(sampledSourceFrames.map((id,i)=>[id,report.delays[i]*10]),expectedHolds,
     'GIF must collapse repeat samples into the right visible frame holds, without losing elapsed time');
   }else if(barcode){
    sampledSourceFrames=frameIds(decoded);
    assert.ok(sampledSourceFrames.every((id,i)=>i===0||id>sampledSourceFrames[i-1]),'output frame indices must be unique and ordered');
    assert.ok(sampledSourceFrames.every((id,i)=>Math.abs(id-Math.floor(i*sourceFps/fps))<=1),
      'output uses the source frame near each target timestamp: '+sampledSourceFrames.join(','));
   }else if(!textured){
    assert.ok(decoded[0]+85<decoded.at(-1),'changing source frames must stay in order');
    assert.ok(decoded.every((value,i)=>i===0||decoded[i-1]<value),'distinct frames must retain progression');
   }
   console.log(JSON.stringify({...(variable?{variableSource:true,holds:expectedHolds}:{sourceFps}),fps,frames:report.frames,durationMs:report.durationMs,delayTicks:[...new Set(report.delays)],bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),elapsedMs:Math.round(result.complete.elapsed),rustFrames:result.rustFrames,...(barcode?{sampledSourceFrames}:{first:decoded[0],last:decoded.at(-1)})}));
   await context.close();
  }
  if(originalProof){
   await browser.close();browser=null;
   extensionSession=await chromium.launchPersistentContext(path.join(dir,'profile'),{
    channel:'chromium',headless:true,executablePath:process.env.CHROMIUM||undefined,
    ignoreDefaultArgs:['--disable-extensions'],acceptDownloads:true,downloadsPath:path.join(dir,'downloads'),
    args:['--disable-extensions-except='+runtime,'--load-extension='+runtime],
   });
   const worker=extensionSession.serviceWorkers()[0]||await extensionSession.waitForEvent('serviceworker',{timeout:18000});
   const panel=await extensionSession.newPage();
   await panel.goto(new URL('/sidepanel.html',worker.url()).href);
   const site=await extensionSession.newPage();
   await site.goto(origin+'/high-fps');
   await site.bringToFront();
   await panel.getByText('Original high-rate video',{exact:true}).waitFor({timeout:12000});
   const card=panel.locator('.media-card').filter({has:panel.getByText('motion.webm',{exact:true})});
   await card.getByRole('button',{name:'Download',exact:true}).click({timeout:12000});
   await panel.getByText('motion.webm: Saved.',{exact:true}).waitFor({timeout:12000});
   const saved=await panel.evaluate(async url=>(await chrome.downloads.search({url,state:'complete'}))
     .map(({filename,id})=>({filename,id})),origin+'/motion.webm');
   assert.equal(saved.length,1);
   const savedBytes=await fs.readFile(saved[0].filename);
   assert.deepEqual(savedBytes,await fs.readFile(source),'native browser save keeps the original video byte for byte');
   const savedRaw=execFileSync(process.env.FFMPEG||'ffmpeg',['-v','error','-i',saved[0].filename,'-vf',barcodeFilter,
     '-fps_mode','passthrough','-f','rawvideo','pipe:1'],{timeout:10000});
   assert.deepEqual(frameIds(savedRaw),Array.from({length:120},(_,i)=>i));
   await panel.getByRole('button',{name:'Settings',exact:true}).click();
   const hint=panel.locator('#gifMotionHint');
   await hint.waitFor({state:'visible',timeout:12000});
   assert.match(await hint.textContent(),/50 FPS.*Download.*original motion/u);
   assert.equal(await panel.getByRole('combobox',{name:'GIF frame rate',exact:true}).getAttribute('aria-describedby'),'gifMotionHint');
   console.log(JSON.stringify({originalVideo:true,sourceFps,frames:savedRaw.length/8,byteIdentical:true,bytes:savedBytes.length,
     sha256:createHash('sha256').update(savedBytes).digest('hex')}));
  }
 }finally{await browser?.close();await extensionSession?.close();if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}assert.equal(path.dirname(await fs.realpath(dir)),parent);await fs.rm(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
