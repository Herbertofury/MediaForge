'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');
(async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mfgx-gif-tail-'));
 const extension=path.resolve(process.env.MFGX_EXTENSION_DIR||path.join(__dirname,'..'));
 const cases=[[210,50,10],[410,40,17],[1010,30,31],[1000,50,50]];
 const fixtures=new Map();
 let browser,server;
 try{
  for(const [ms] of cases){
   const name=path.join(dir,`motion-${ms}.webm`);
   execFileSync('ffmpeg',['-v','error','-f','lavfi','-i',`nullsrc=s=16x16:r=100:d=${ms/1000},geq=lum='32+N':cb=128:cr=128`,'-c:v','libvpx-vp9','-lossless','1',name],{timeout:12000});
   fixtures.set(`/motion-${ms}.webm`,await fs.readFile(name));
  }
  server=http.createServer((req,res)=>{
   const data=fixtures.get(req.url);
   if(!data)return res.writeHead(404).end();
   res.writeHead(200,{'Content-Type':'video/webm','Content-Length':data.length}).end(data);
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launchPersistentContext(path.join(dir,'profile'),{
   channel:'chromium',headless:true,ignoreDefaultArgs:['--disable-extensions'],
   acceptDownloads:true,downloadsPath:path.join(dir,'downloads'),
   args:['--disable-extensions-except='+extension,'--load-extension='+extension]
  });
  const sw=browser.serviceWorkers()[0]||await browser.waitForEvent('serviceworker',{timeout:15000});
  const prefix=sw.url().split('/').slice(0,3).join('/');
  const panel=await browser.newPage();
  await panel.goto(prefix+'/sidepanel.html');
  for(const [ms,fps,count] of cases){
   const url=`${origin}/motion-${ms}.webm`;
   const result=await panel.evaluate(({url,fps})=>chrome.runtime.sendMessage({type:'mfgx:convertGif',record:{url,type:'video'},options:{quality:'clean',fps}}),{url,fps});
   assert.equal(result.ok,true,JSON.stringify(result));
   const workerUrl=prefix+'/converter.html#'+result.jobId;
   let converter;
   for(let i=0;i<100&&!converter;i++){
    converter=browser.pages().find(p=>p.url()===workerUrl);
    if(!converter)await new Promise(r=>setTimeout(r,50));
   }
   assert.ok(converter,'missing converter tab');
   await converter.getByText('GIF saved.',{exact:true}).waitFor({timeout:24000});
   const saved=await panel.evaluate(url=>chrome.downloads.search({state:'complete',query:[new URL(url).pathname.split('/').at(-1).replace('.webm','.gif')]}),url);
   assert.equal(saved.length,1,JSON.stringify(saved));
   const bytes=await fs.readFile(saved[0].filename);
   const decoded=await panel.evaluate(async b64=>{
    const decoder=new ImageDecoder({type:'image/gif',data:Uint8Array.from(atob(b64),c=>c.charCodeAt(0))});
    const canvas=new OffscreenCanvas(16,16), ctx=canvas.getContext('2d');
    const frames=[];
    try{
     await decoder.tracks.ready;
     for(let i=0;i<decoder.tracks.selectedTrack.frameCount;i++){
      const {image}=await decoder.decode({frameIndex:i});
      ctx.drawImage(image,0,0);frames.push([image.duration,ctx.getImageData(0,0,1,1).data[0]]);
      image.close();
     }
     return frames;
    }finally{decoder.close();}
   },bytes.toString('base64'));
   assert.equal(decoded.length,count,JSON.stringify({ms,decoded}));
   assert.equal(decoded.reduce((sum,[hold])=>sum+hold,0),ms*1000);
   assert.ok(decoded.every(([hold],i)=>hold>=20000&&(i===0||decoded[i-1][1]<decoded[i][1])),JSON.stringify({ms,decoded}));
   const expectedLuma=32+Math.floor((count-1)*100/fps)+(ms===210?2:0);
   // VP9 limited-range luma maps to a full-range gray at the canvas.
   assert.ok(Math.abs(decoded[0][1]-Math.round((32-16)*255/219))<=2,JSON.stringify({ms,decoded:decoded[0]}));
   assert.ok(Math.abs(decoded.at(-1)[1]-Math.round((expectedLuma-16)*255/219))<=3,JSON.stringify({ms,last:decoded.at(-1),expectedLuma}));
   console.log(JSON.stringify({durationMs:ms,fps,frames:count,holdsUs:[...new Set(decoded.map(f=>f[0]))],first:decoded[0][1],last:decoded.at(-1)[1]}));
  }
 }finally{
  await browser?.close();
  if(server)await new Promise(r=>server.close(r));
  await fs.rm(dir,{recursive:true,force:true});
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
