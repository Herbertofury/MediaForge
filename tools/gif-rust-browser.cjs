'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const http=require('node:http');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {chromium}=require('playwright');

(async()=>{
 const temp=await fs.mkdtemp(path.join(process.env.MFGX_TEMP_ROOT||os.tmpdir(),'mfgx-packed-rust-gif-'));
 const candidate=process.env.MFGX_EXTENSION_DIR||path.resolve(__dirname,'..');
 const baseline=process.env.MFGX_BASELINE_EXTENSION;
 const quality=process.env.MFGX_GIF_QUALITY||'maximum';
 assert.ok(['maximum','clean','fast'].includes(quality));
 const sourceFile=path.join(temp,'motion.webm');
 execFileSync(process.env.FFMPEG||'ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=256x192:r=50:d=1','-threads','1','-c:v','libvpx-vp9','-lossless','1',sourceFile],{timeout:12000});
 const source=await fs.readFile(sourceFile);
 const server=http.createServer((req,res)=>{
  if(req.url!=='/motion.webm')return res.writeHead(404).end();
  res.writeHead(200,{'Content-Type':'video/webm','Content-Length':source.length}).end(source);
 });
 try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port+'/motion.webm';
  async function save(extension,name,useRust){
   const context=await chromium.launchPersistentContext(path.join(temp,name),{
    channel:'chromium',headless:true,executablePath:process.env.CHROMIUM||undefined,
    ignoreDefaultArgs:['--disable-extensions'],acceptDownloads:true,downloadsPath:path.join(temp,name,'downloads'),
    args:['--disable-extensions-except='+extension,'--load-extension='+extension]
   });
   try{
    // Observe the native mapper, not just a .wasm request. The blocked leg
    // rejects only the local module fetch in this disposable browser.
    await context.addInitScript(({useRust})=>{
     if(!location.pathname.endsWith('/converter.html'))return;
     globalThis.gifRustFixtureFrames=0;
     const instantiate=WebAssembly.instantiate.bind(WebAssembly);
     WebAssembly.instantiate=async(...args)=>{
      const actual=await instantiate(...args), exports=actual.instance?.exports;
      if(!exports?.reserve||!exports?.map)return actual;
      return {...actual,instance:{exports:{...exports,map(...fields){
       const ok=exports.map(...fields);if(ok===1)globalThis.gifRustFixtureFrames++;return ok;
      }}}};
     };
     if(!useRust){
      const original=fetch.bind(globalThis);
      globalThis.fetch=(target,...args)=>/\/src\/gif-(?:dither|clean-palette)\.wasm$/.test(String(target))
       ? Promise.reject(new TypeError('WASM unavailable in this fixture')):original(target,...args);
     }
    },{useRust});
    const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:16000});
    const prefix=worker.url().split('/').slice(0,3).join('/');
    const panel=await context.newPage();await panel.goto(prefix+'/sidepanel.html');
    const result=await panel.evaluate(({url,quality})=>chrome.runtime.sendMessage({type:'mfgx:convertGif',record:{url,type:'video'},options:{quality,fps:50}}),{url,quality});
    assert.equal(result.ok,true,JSON.stringify(result));
    let converter;
    for(let count=0;count<180&&!converter;count++){
     converter=context.pages().find(page=>page.url()===prefix+'/converter.html#'+result.jobId);
     if(!converter)await new Promise(resolve=>setTimeout(resolve,40));
    }
    assert.ok(converter,'converter tab not found');
    await converter.getByText('GIF saved.',{exact:true}).waitFor({timeout:45000});
    const mapped=await converter.evaluate(()=>globalThis.gifRustFixtureFrames);
    assert.equal(mapped,useRust?50:0,'exact expected mapping backend and frame count');
    const saved=await panel.evaluate(()=>chrome.downloads.search({state:'complete'}));
    assert.equal(saved.length,1);
    const bytes=await fs.readFile(saved[0].filename);
    const gif=await panel.evaluate(async b64=>{
     const decoder=new ImageDecoder({type:'image/gif',data:Uint8Array.from(atob(b64),c=>c.charCodeAt(0))});
     try{
      await decoder.tracks.ready;
      const frames=decoder.tracks.selectedTrack.frameCount;
      let micros=0;
      for(let i=0;i<frames;i++){
       const {image}=await decoder.decode({frameIndex:i});micros+=image.duration;image.close();
      }
      return {frames,micros};
     }finally{decoder.close();}
    },bytes.toString('base64'));
    assert.deepEqual(gif,{frames:50,micros:1000000});
    return bytes;
   }finally{await context.close();}
  }
  const bytes=await save(candidate,'candidate',true);
  assert.deepEqual(bytes,await save(candidate,'blocked',false),'unavailable module changed the GIF output');
  if(baseline)assert.deepEqual(bytes,await save(baseline,'prior',false),'published baseline emitted different bytes');
  console.log(JSON.stringify({quality,packedRustFrames:50,blockedModuleByteExact:true,priorReleaseCompared:Boolean(baseline),bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}));
 }finally{
  await new Promise(resolve=>server.close(resolve));
  await fs.rm(temp,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
