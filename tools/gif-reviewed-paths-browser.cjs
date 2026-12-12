'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');
const {timing}=require(path.resolve('tools/gif-file-timing.cjs'));
const {readyPackagedWorker,unpackedExtensionId}=require(path.resolve('tools/content-frame-settings-browser.cjs'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const firstFixtureId=271828;

async function main(){
 const [mode,runtime,fixture]=process.argv.slice(2);
 const dir=await fs.mkdtemp(path.join(fixture,'gif-path-browser-'));
 let context;
 try{
  const clips={};
  for(const [color,dim] of [['red','128x96'],['blue','128x96'],['lime','96x72']]){
   const file=path.join(dir,color+'.mp4');
   execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=c='+color+':size='+dim+':rate=20:duration=1.2',
     '-threads','1','-c:v','libaom-av1','-cpu-used','6','-lag-in-frames','0','-pix_fmt','yuv420p','-movflags','+faststart',file],{timeout:15000});
   clips[color]=await fs.readFile(file);
   assert.ok(clips[color].length>128&&clips[color].length<65536);
  }
  context=await chromium.launchPersistentContext(path.join(dir,'profile'),{
    headless:true,channel:'chromium',chromiumSandbox:true,acceptDownloads:true,downloadsPath:path.join(dir,'downloads'),
    executablePath:process.env.CHROMIUM,args:['--load-extension='+runtime,'--disable-extensions-except='+runtime,
      '--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
  });
  const startup=new Set(context.pages()),external=[];
  const mk=(id,dim)=>'https://video.twimg.com/ext_tw_video/'+id+'/pu/vid/'+dim+'/authored.mp4';
  const fixtures=new Map();
  await context.route(/^https?:/u,async route=>{
    const request=new URL(route.request().url()), key=request.href;
    for(const f of fixtures.values()){
      if(key===f.primary){
        const body=clips[f.primaryCount++?'blue':'red'];
        return route.fulfill({status:200,contentType:'video/mp4',body});
      }
      if(key===f.alternate){
        f.alternateCount++;
        if(f.scenario==='cancel')return route.fulfill({status:403,body:'authored refusal'});
        const body=clips[f.alternateCount===1?'lime':'blue'];
        return route.fulfill({status:200,contentType:'video/mp4',body});
      }
    }
    let initial=false;try{initial=startup.has(route.request().frame().page());}catch{}
    if(!initial)external.push(request.origin);
    return route.abort();
  });
  const manifest=JSON.parse(await fs.readFile(path.join(runtime,'manifest.json'),'utf8'));
  const worker=await readyPackagedWorker(context,manifest,unpackedExtensionId(runtime));
  const panel=await context.newPage();await panel.goto(new URL('/sidepanel.html',worker.url()).href);
  const downloads=()=>panel.evaluate(async()=> (await chrome.downloads.search({})).length);
  const results=[];
  assert.ok(['review-paths','alternate','cancel','cap'].includes(mode));
  const scenarios=mode==='review-paths'?['alternate','cancel']:[mode];
  for(const [i,scenario] of scenarios.entries()){
   const id=firstFixtureId+i, primary=mk(id,'128x96'), alternate=mk(id,'96x72');
   const f={scenario,primary,alternate,primaryCount:0,alternateCount:0};
   fixtures.set(id,f);
   const before=await downloads(),opened=context.waitForEvent('page',{timeout:14000});
   const result=await panel.evaluate(({primary,alternate})=>chrome.runtime.sendMessage({type:'mfgx:convertGif',
      record:{url:primary,type:'video',width:128,height:96,variants:alternate?[{url:alternate,width:96,height:72}]:[]},
      options:{quality:'maximum',fps:20,reviewRange:true,saveAs:false}}),{primary,alternate:scenario==='cap'?null:alternate});
   assert.ok(result.ok,JSON.stringify(result));
   const converter=await opened;
   const begin=converter.getByLabel('Start (seconds)'), end=converter.getByLabel('End (seconds)');
   const exportButton=converter.getByRole('button',{name:'Export GIF',exact:true});
   const retry=converter.getByRole('button',{name:'Retry conversion',exact:true});
   const useAlternate=converter.getByRole('button',{name:'Use alternate source',exact:true});
   async function forceRealSeekTimeout(){
     await converter.evaluate(()=>{
       const v=document.getElementById('video'),native=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'currentTime');
       let first=true;
       Object.defineProperty(v,'currentTime',{get:()=>native.get.call(v),set(value){
         if(first){first=false;}
         else native.set.call(v,value);
       },configurable:true});
     });
     const start=Date.now();
     await exportButton.press('Enter');
     await converter.getByText('Timed out waiting for media seeked',{exact:true}).waitFor({timeout:19000});
     assert.ok(Date.now()-start>=11000);
     assert.equal(await downloads(),before,'a timed-out attempt must not save');
   }
   async function sameReviewTimes(){
     await exportButton.waitFor();
     assert.equal(Number(await begin.inputValue()),0.2);
     assert.equal(Number(await end.inputValue()),0.65);
     assert.equal(await downloads(),before,'replacement cannot auto-save');
   }
   async function capture(button,expected){
     const event=converter.waitForEvent('download',{timeout:22000});
     await button.press('Enter');
     await converter.getByText('GIF saved.',{exact:true}).waitFor();
     const bytes=await fs.readFile(await(await event).path());
     const rgb=await panel.evaluate(async b64=>{
       const decoder=new ImageDecoder({type:'image/gif',data:Uint8Array.from(atob(b64),c=>c.charCodeAt(0))});
       try{const {image}=await decoder.decode({frameIndex:0}),ctx=new OffscreenCanvas(1,1).getContext('2d');
         ctx.drawImage(image,0,0,1,1);image.close();return Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3);
       }finally{decoder.close();}
     },bytes.toString('base64'));
     assert.ok(rgb[expected]>180&&rgb.every((v,i)=>i===expected||v<40),JSON.stringify(rgb));
     assert.equal(timing(bytes).durationMs,450);
     assert.equal(await downloads(),before+1);
     return {rgb,gifMs:timing(bytes).durationMs,gifDimensions:[bytes.readUInt16LE(6),bytes.readUInt16LE(8)],outputSha256:hash(bytes)};
   }
   await begin.fill('0.20');await end.fill('0.65');
   await forceRealSeekTimeout();
   assert.deepEqual([f.primaryCount,f.alternateCount],[1,0],'nothing fetched before explicit decision');
   if(scenario==='alternate'){
     await useAlternate.press('Enter');
     await converter.getByText('Preview the alternate video and confirm the clip before exporting.',{exact:true}).waitFor();
     await sameReviewTimes();
     assert.deepEqual([f.primaryCount,f.alternateCount],[1,1]);
     await forceRealSeekTimeout();
     assert.deepEqual([f.primaryCount,f.alternateCount],[1,1],'no covert alternate replacement');
     const output=await capture(retry,1);
     assert.deepEqual(output.gifDimensions,[96,72]);
     assert.deepEqual([f.primaryCount,f.alternateCount],[1,1],'explicit retry reused approved alternate');
     results.push({scenario,counts:[f.primaryCount,f.alternateCount],output});
   }else if(scenario==='cancel'){
     await useAlternate.press('Enter');
     await converter.getByText('Video access was refused (403). Open the original post with authorized access and try again.',{exact:true}).waitFor({timeout:6500}).catch(async error=>{
       throw Error(JSON.stringify({text:await converter.locator('#status').innerText(),counts:[f.primaryCount,f.alternateCount]}),{cause:error});
     });
     assert.deepEqual([f.primaryCount,f.alternateCount],[1,1],'refusal must not retry itself or fall back');
     await retry.press('Enter');
     await sameReviewTimes();
     assert.deepEqual([f.primaryCount,f.alternateCount],[2,1],'discarded reviewed bytes require a new request');
     await converter.getByRole('button',{name:'Cancel',exact:true}).press('Enter');
     await converter.getByText('GIF export canceled. Nothing was saved.',{exact:true}).waitFor();
     assert.equal(await downloads(),before);
     assert.deepEqual([f.primaryCount,f.alternateCount],[2,1]);
     results.push({scenario,counts:[f.primaryCount,f.alternateCount],downloads:0});
   }else{
     await converter.getByText('The video must be opened and reviewed again before saving.',{exact:true}).waitFor();
     await retry.press('Enter');
     await sameReviewTimes();
     assert.deepEqual([f.primaryCount,f.alternateCount],[2,0]);
     const output=await capture(exportButton,2);
     assert.deepEqual(output.gifDimensions,[128,96]);
     assert.deepEqual([f.primaryCount,f.alternateCount],[2,0]);
     results.push({scenario,retentionCapFixtureBytes:128,counts:[f.primaryCount,f.alternateCount],output});
   }
   await converter.close();
  }
  assert.deepEqual(external,[]);
  console.log(JSON.stringify({mode,results,inputHashes:Object.fromEntries(Object.entries(clips).map(([k,v])=>[k,hash(v)])),foreignRequests:0}));
 } finally {
  await context?.close();
  assert.equal(path.dirname(await fs.realpath(dir)),await fs.realpath(fixture));
  await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
 }
}
main().catch(error=>{console.error(error);process.exitCode=1});
