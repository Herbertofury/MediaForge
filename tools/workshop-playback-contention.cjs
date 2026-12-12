'use strict';
// Opt-in controlled baseline. This is not field INP, site acceleration, or a release gate.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {createServer}=require('node:http');
const path=require('node:path');
const {once}=require('node:events');
const {createHash}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {chromium}=require('playwright');
const makeFixture=require('./media-playback-fixture.cjs');
const count=1800;
const expected=Array.from({length:count},(_,i)=>'/photo-'+i+'.png');
const rounds=Number(process.env.MFGX_PLAYBACK_ROUNDS||4);
const rate=Number(process.env.MFGX_BENCH_RENDERER_CPU_RATE||1);
const percentile=(values,p)=>+values.slice().sort((a,b)=>a-b)[Math.ceil(values.length*p)-1].toFixed(2);
const stats=values=>({p50:percentile(values,.50),p95:percentile(values,.95),n:values.length});

async function measure(context,worker,origin,active) {
  const page=await context.newPage();
  page.setDefaultTimeout(8000);
  let cdp;
  try {
    if(rate!==1) {
      cdp=await context.newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate',{rate});
    }
    await page.goto(origin,{waitUntil:'domcontentloaded'});
    await page.evaluate(async ()=>{
      const video=document.querySelector('video');
      await video.play();
      const field=document.querySelector('input'),button=document.querySelector('button');
      const record=window.interactions=[];
      function mark(e){
        if(!e.isTrusted)return;
        const handler=performance.now()-e.timeStamp;
        requestAnimationFrame(()=>record.push({type:e.type,handler,frame:performance.now()-e.timeStamp,playing:!video.paused&&!video.ended}));
      }
      field.addEventListener('keydown',mark);
      button.addEventListener('click',e=>{
        document.querySelector('output').value=String(1+Number(document.querySelector('output').value||0));
        mark(e);
      });
    });
    await page.waitForFunction(()=>document.querySelector('video').currentTime>=.2);
    const before=await page.evaluate(()=>{
      const video=document.querySelector('video'),q=video.getVideoPlaybackQuality();
      return {total:q.totalVideoFrames,dropped:q.droppedVideoFrames,time:video.currentTime};
    });
    const tab=worker&&await worker.evaluate(async url=>(await chrome.tabs.query({url}))[0]?.id,origin+'/');
    if(worker)assert.ok(Number.isInteger(tab));
    const start=performance.now();
    let scansPending=active,inputWhilePending=0;
    const scan=active?worker.evaluate(async id=>{
      const result=await chrome.tabs.sendMessage(id,{type:'mfgx:getPageState',force:true},{frameId:0});
      if(!result?.ok)throw Error(result?.error||'Scan failed');
      return result.records.map(row=>[
        row.url,row.type,row.source,row.sources,row.provider,row.original,row.nonDownloadable,row.streamingPage,
        row.adaptiveKind,row.commonsRevision,row.nasaDerivative,row.ext,row.width,row.height,
      ]);
    },tab).then(records=>({records,ms:performance.now()-start})).finally(()=>{scansPending=false;}):Promise.resolve(null);
    const interact=(async()=>{
      for(let i=0;i<6;i++){
        if(scansPending)inputWhilePending++;
        await page.getByRole('textbox',{name:'Search'}).press('a');
        if(scansPending)inputWhilePending++;
        await page.getByRole('button',{name:'Count'}).click();
      }
    })();
    const [scanned]=await Promise.all([scan,interact]);
    if(scanned){
      const paths=scanned.records.map(([url])=>new URL(url).pathname);
      assert.deepEqual(paths.filter(p=>/^\/photo-\d+\.png$/.test(p)),expected);
      assert.ok(paths.includes('/original.mp4'));
      assert.ok(inputWhilePending>0,'expected timed input during the in-flight deep scan');
    }
    assert.equal(await page.getByRole('textbox',{name:'Search'}).inputValue(),'aaaaaa');
    assert.equal(await page.locator('output').textContent(),'6');
    await page.waitForFunction(()=>window.interactions.length===12&&document.querySelector('video').currentTime>=1.25);
    const after=await page.evaluate(()=>{
      const v=document.querySelector('video'),q=v.getVideoPlaybackQuality();
      return {rows:window.interactions,total:q.totalVideoFrames,dropped:q.droppedVideoFrames,time:v.currentTime,
        width:v.videoWidth,height:v.videoHeight};
    });
    assert.deepEqual([after.width,after.height],[1280,720]);
    assert.ok(after.total>before.total,'actual video playback required');
    assert.equal(after.rows.filter(r=>r.type==='click').length,6);
    assert.equal(after.rows.filter(r=>r.type==='keydown').length,6);
    assert.ok(after.rows.every(r=>r.playing),'inputs must finish while the test video is playing');
    return {rows:after.rows,span:after.time-before.time,total:after.total-before.total,
      dropped:after.dropped-before.dropped,scanMs:scanned?.ms??null,inputWhilePending,
      stableRecordSha:scanned?createHash('sha256').update(JSON.stringify(scanned.records)).digest('hex'):null};
  }finally{await cdp?.detach();await page.close();}
}

async function main(){
  assert.ok(Number.isInteger(rounds)&&rounds>=2&&rounds<=12&&rounds%2===0);
  assert.ok(Number.isInteger(rate)&&rate>=1&&rate<=8);
  const parent=await fs.realpath(process.env.MFGX_TEMP_ROOT);
  const owned=await fs.mkdtemp(path.join(parent,'workshop-playback-contention-'));
  const server=createServer();
  const contexts=new Map();
  try {
    const {original}=await makeFixture(owned,process.env.MFGX_FFMPEG||'ffmpeg');
    const port='http://127.0.0.1';
    const html='<!doctype html><link rel="icon" href="data:,"><label>Search <input></label>'+
      '<button type="button">Count</button><output>0</output><video width="320" height="180" muted src="/original.mp4"></video>'+
      '<main>'+expected.map((url,i)=>'<a href="'+url+'">Asset '+i+'</a>').join(' ')+'</main>';
    server.on('request',(req,res)=>{
      if(req.url==='/')return res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'}).end(html);
      if(req.url!=='/original.mp4')return res.writeHead(404).end();
      const value=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||'');
      const headers={'Content-Type':'video/mp4','Cache-Control':'no-store','Accept-Ranges':'bytes'};
      if(!value)return res.writeHead(200,{...headers,'Content-Length':original.length}).end(original);
      const start=+value[1],end=value[2]?Math.min(+value[2],original.length-1):original.length-1;
      if(start>end)return res.writeHead(416,{'Content-Range':'bytes */'+original.length}).end();
      return res.writeHead(206,{...headers,'Content-Length':end-start+1,
        'Content-Range':'bytes '+start+'-'+end+'/'+original.length}).end(original.subarray(start,end+1));
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const origin=port+':'+server.address().port;
    const held=await fs.realpath(process.env.MFGX_EXTENSION_DIR);
    const variant=process.env.MFGX_ALTERNATE_EXTENSION?await fs.realpath(process.env.MFGX_ALTERNATE_EXTENSION):null;
    assert.notEqual(held,variant);
    const modes=[['bare',null,false],['idle',held,false],['held',held,true]];
    if(variant)modes.push(['alternate',variant,true]);
    for(const [mode,extension] of modes){
      const context=await chromium.launchPersistentContext(path.join(owned,mode),{
        headless:true,...(process.env.CHROMIUM?{executablePath:process.env.CHROMIUM}:{channel:'chromium'}),
        args:extension?['--disable-extensions-except='+extension,'--load-extension='+extension]:['--disable-extensions'],
      });
      contexts.set(mode,context);
    }
    const output=Object.fromEntries(modes.map(([mode])=>[mode,[]]));
    const order=(round)=>{
      if(round<0)return modes;
      const shift=round % modes.length;
      const rotated=[...modes.slice(shift),...modes.slice(0,shift)];
      return Math.floor(round/modes.length)%2===0?rotated:rotated.reverse();
    };
    let stableRecordSha;
    for(let r=-1;r<rounds;r++){
      for(const [mode,extension,active] of order(r)) {
        const context=contexts.get(mode);
        const match=w=>w.url().startsWith('chrome-extension:')&&w.url().endsWith('/src/background.js');
        const worker=extension?(context.serviceWorkers().find(match)||
          await context.waitForEvent('serviceworker',{predicate:match,timeout:15000})):null;
        if(worker)for(let i=0;i<40;i++){
          if(await worker.evaluate(()=>Boolean(chrome.tabs?.query)).catch(()=>false))break;
          await new Promise(resolve=>setTimeout(resolve,50));
        }
        const result=await measure(context,worker,origin,active);
        if(result.stableRecordSha){
          stableRecordSha??=result.stableRecordSha;
          assert.equal(result.stableRecordSha,stableRecordSha,'media order, source, dimensions and downloadability must agree');
        }
        if(r>=0)output[mode].push(result);
      }
    }
    console.log(JSON.stringify({rounds,rate,sourceSha256:createHash('sha256').update(original).digest('hex'),
      exactOrderedDiscovery:count,stableMediaMetadataMatched:Boolean(stableRecordSha),trustedInputPerRun:12,
      laneOrder:Array.from({length:rounds},(_,i)=>order(i).map(([mode])=>mode)),
      measurements:Object.fromEntries(Object.entries(output).map(([name,runs])=>[name,{
        keyHandlerMs:stats(runs.flatMap(r=>r.rows.filter(x=>x.type==='keydown').map(x=>x.handler))),
        clickNextFrameMs:stats(runs.flatMap(r=>r.rows.filter(x=>x.type==='click').map(x=>x.frame))),
        playedSeconds:runs.map(r=>+r.span.toFixed(3)),videoFramesAndDropped:runs.map(r=>[r.total,r.dropped]),
        deepScanMs:runs[0].scanMs===null?null:stats(runs.map(r=>r.scanMs)),
        inputsQueuedWhileScanInFlight:runs.map(r=>r.inputWhilePending),
      }]))}));
  }finally{
    await Promise.all([...contexts.values()].map(ctx=>ctx.close()));
    server.closeAllConnections();
    if(server.listening)await new Promise(resolve=>server.close(resolve));
    assert.equal(path.dirname(await fs.realpath(owned)),parent);
    await fs.rm(owned,{recursive:true,force:true,maxRetries:3});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});

