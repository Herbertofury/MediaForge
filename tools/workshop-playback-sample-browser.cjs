'use strict';
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs/promises');
const {createServer}=require('node:http');
const path=require('node:path');
const {tmpdir}=require('node:os');
const {chromium}=require('playwright');

(async()=>{
  const root=await fs.realpath(process.env.MFGX_TEMP_ROOT||process.env.RUNNER_TEMP||tmpdir());
  const extension=await fs.realpath(process.env.MFGX_EXTENSION_DIR||path.resolve(__dirname,'..'));
  const dir=await fs.mkdtemp(path.join(root,'mfgx-playback-sample-'));
  let context,server;
  try{
    const clip=execFileSync(process.env.FFMPEG||'ffmpeg',[
      '-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=size=160x90:rate=120:duration=15',
      '-an','-vf','format=yuv420p','-c:v','libvpx-vp9','-deadline','realtime','-f','webm','pipe:1',
    ],{maxBuffer:8*1024*1024,timeout:30000});
    let loads=0;
    server=createServer((req,res)=>{
      if(req.url==='/fixture-movie.webm'){
        loads++;
        return res.writeHead(200,{'Content-Type':'video/webm','Content-Length':clip.length}).end(clip);
      }
      if(req.url!=='/')return res.writeHead(404).end();
      return res.writeHead(200,{'Content-Type':'text/html'})
        .end('<!doctype html><title>Local playback proof</title><link rel="icon" href="data:,"><video muted playsinline loop src="/fixture-movie.webm"></video>');
    });
    await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).once('error',reject));
    const url='http://127.0.0.1:'+server.address().port+'/';
    const profile=path.join(dir,'profile');
    const downloads=path.join(dir,'downloads');
    await fs.mkdir(downloads);
    await fs.mkdir(path.join(profile,'Default'),{recursive:true});
    await fs.writeFile(path.join(profile,'Default','Preferences'),JSON.stringify({
      download:{default_directory:downloads,prompt_for_download:false},
    }),{flag:'wx'});
    context=await chromium.launchPersistentContext(profile,{
      channel:'chromium',headless:true,executablePath:process.env.CHROMIUM||undefined,
      args:['--disable-extensions-except='+extension,'--load-extension='+extension],
      ignoreDefaultArgs:['--disable-extensions'],
    });
    const workerMatches=w=>w.url().startsWith('chrome-extension:')&&w.url().endsWith('/src/background.js');
    const worker=context.serviceWorkers().find(workerMatches)||await context.waitForEvent('serviceworker',{predicate:workerMatches,timeout:15000});
    const source=await context.newPage();
    await source.goto(url);
    await source.evaluate(()=>document.querySelector('video').play());
    await source.waitForFunction(()=>document.querySelector('video').getVideoPlaybackQuality().totalVideoFrames>8);
    const tab=await worker.evaluate(async target=>(await chrome.tabs.query({url:target}))[0]?.id,url);
    assert.ok(tab);
    const page=await context.newPage();
    const workshop=new URL('/workshop.html?sourceTab='+tab,worker.url());
    await page.goto(workshop.href);
    await page.getByText('Workshop performance',{exact:true}).click();
    const start=page.getByRole('button',{name:'Measure the source tab',exact:true});
    const status=page.locator('#page-sample-status');
    await page.getByLabel('Give me time to switch to the source tab',{exact:true}).check();
    const begin=async()=>{
      await page.bringToFront();
      await start.click();
      await status.getByText(/^Switch back now to sample a visible tab/).waitFor();
      await source.bringToFront();
    };
    const totalFrames=()=>source.evaluate(()=>document.querySelector('video').getVideoPlaybackQuality().totalVideoFrames);
    const before=await totalFrames();
    await begin();
    await status.getByText(/Video playback: \d+ dropped of \d+ frames over \d+ ms/).waitFor({timeout:6500});
    const shown=(await status.textContent()).match(/Video playback: (\d+) dropped of (\d+) frames over (\d+) ms/);
    assert.ok(shown&&+shown[2]>0&&+shown[1]<=+shown[2]&&+shown[3]>=1500&&+shown[3]<=3200);
    assert.ok(+shown[2]<=await totalFrames()-before,'only in-window frames, not the video lifetime total');
    assert.doesNotMatch(await status.textContent(),/fixture-movie|127\.0\.0\.1/);
    const mediaLoads=loads;
    const rateRow=page.locator('#page-sample-comparison-values').getByText(/Browser-reported video drops per 1,000 frames/);
    await begin();
    const sampleText=/Video playback: (\d+) dropped of (\d+) frames over (\d+) ms/;
    await status.getByText(sampleText).waitFor({timeout:6500});
    await rateRow.waitFor();
    assert.match(await rateRow.textContent(),/\d+ \u2192 \d+/u);
    const latest=(await status.textContent()).match(sampleText);
    const downloadSession=await context.newCDPSession(page);
    await downloadSession.send('Browser.setDownloadBehavior',{behavior:'default'});
    await page.getByRole('button',{name:'Save comparison as JSON',exact:true}).click();
    await page.getByText('Comparison saved. No site or browsing details included.',{exact:true}).waitFor();
    const bytes=await fs.readFile(path.join(downloads,'mediaforge-page-comparison.json'),'utf8');
    const saved=JSON.parse(bytes);
    assert.deepEqual(Object.keys(saved),['format','version','scope','sampleDurationMs','visibility','metrics']);
    assert.deepEqual(saved.metrics.find(row=>row.metric==='playbackDropsPer1000'),{
      metric:'playbackDropsPer1000',unit:'drops-per-1000-frames',
      previous:Math.round(+shown[1]/+shown[2]*1000),current:Math.round(+latest[1]/+latest[2]*1000),
    });
    assert.doesNotMatch(bytes,/fixture-movie|127\.0\.0\.1|playbackKey|[a-f0-9]{24}/u);
    await source.evaluate(()=>{document.querySelector('video').playbackRate=1.25;});
    await begin();
    await status.getByText(sampleText).waitFor({timeout:6500});
    assert.equal(await rateRow.count(),0,'changed playback rate must not be compared');
    await begin();
    await source.waitForTimeout(600);
    await source.evaluate(()=>document.querySelector('video').pause());
    await status.getByText(/Page-level only, no script attribution/).waitFor({timeout:6500});
    assert.doesNotMatch(await status.textContent(),/Video playback:/);
    assert.equal(await rateRow.count(),0);
    assert.equal(loads,mediaLoads,'sampling should not fetch any new media');
    console.log('Workshop playback sample: counted real frames from a 120-fps source; interrupted playback emitted no result or media URL.');
    console.log('Workshop playback comparison: matched windows and numeric JSON verified; changed speed and interruptions excluded; no source identifier exported.');
  }finally{
    await context?.close();
    if(server){
      server.closeAllConnections();
      await new Promise(resolve=>server.close(resolve));
    }
    assert.equal(path.dirname(await fs.realpath(dir)),root);
    await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  }
})().catch(error=>{console.error(error);process.exitCode=1});
