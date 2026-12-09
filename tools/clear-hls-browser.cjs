'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const disk=require('node:fs');
const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');

(async()=>{
  const parent=path.resolve(process.env.MFGX_TEMP_ROOT||os.tmpdir());
  const temp=await fs.mkdtemp(path.join(parent,'mfgx-clear-hls-'));
  let context,server;
  try {
    const ff=process.env.MFGX_FFMPEG||'ffmpeg';
    const probe=process.env.MFGX_FFPROBE||'ffprobe';
    execFileSync(ff,['-v','error','-f','lavfi','-i','testsrc2=size=1280x720:rate=120:duration=2',
      '-f','lavfi','-i','sine=frequency=587:sample_rate=48000:duration=2','-c:v','libx264','-preset','veryfast',
      '-pix_fmt','yuv420p','-g','120','-sc_threshold','0','-threads','2','-c:a','aac','-b:a','96k',
      '-hls_time','1','-hls_playlist_type','vod','-hls_segment_type','fmp4','-hls_fmp4_init_filename','init.mp4',
      '-hls_segment_filename','part%d.m4s','selected.m3u8'],{cwd:temp,stdio:'pipe',timeout:30000});
    const selected=await fs.readFile(path.join(temp,'selected.m3u8'),'utf8');
    const init=await fs.readFile(path.join(temp,'init.mp4'));
    const childAssets=new Map();
    for(const name of (await fs.readdir(temp)).filter(name=>/^part\d+\.m4s$/.test(name)).sort())
      childAssets.set('/'+name,await fs.readFile(path.join(temp,name)));
    assert.equal(childAssets.size,2);
    const original=Buffer.concat([init,...childAssets.values()]);
    const codec='CODECS="avc1.64002a,mp4a.40.2"';
    const master=Buffer.from('#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=320x180,FRAME-RATE=30,'+codec+
      '\npreview.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1280x720,FRAME-RATE=120,'+codec+'\nselected.m3u8\n');
    const averageMaster=Buffer.from('#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-STREAM-INF:BANDWIDTH=8900000,AVERAGE-BANDWIDTH=600000,RESOLUTION=1280x720,FRAME-RATE=120,'+codec+
      '\nspike-preview.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,AVERAGE-BANDWIDTH=5650000,RESOLUTION=1280x720,FRAME-RATE=120,'+codec+'\nselected.m3u8\n');
    const large=process.env.MFGX_TEST_LARGE==='1';
    let largeExpected,largeInit,largeList,largeParts;
    if(large){
      // Authored 6-second fixture made larger than the old memory ceiling using
      // valid trailing ISO BMFF free boxes; not a quality/compression benchmark.
      execFileSync(ff,['-v','error','-f','lavfi','-i','testsrc2=size=640x360:rate=30:duration=6',
        '-f','lavfi','-i','sine=frequency=587:sample_rate=48000:duration=6','-c:v','libx264','-preset','veryfast',
        '-pix_fmt','yuv420p','-g','30','-sc_threshold','0','-threads','2','-c:a','aac','-b:a','96k',
        '-hls_time','1','-hls_playlist_type','vod','-hls_segment_type','fmp4','-hls_fmp4_init_filename','large-init.mp4',
        '-hls_segment_filename','large-part%d.m4s','large.m3u8'],{cwd:temp,stdio:'pipe',timeout:30000});
      largeInit=await fs.readFile(path.join(temp,'large-init.mp4'));
      largeList=await fs.readFile(path.join(temp,'large.m3u8'));
      const pad=Buffer.alloc(12*1024*1024);
      pad.writeUInt32BE(pad.length);pad.write('free',4);
      const digest=createHash('sha256').update(largeInit);
      let total=largeInit.length;
      largeParts=new Map();
      for(const name of (await fs.readdir(temp)).filter(n=>/^large-part\d+\.m4s$/.test(n)).sort()){
        const bytes=Buffer.concat([await fs.readFile(path.join(temp,name)),pad]);
        digest.update(bytes);total+=bytes.length;
        largeParts.set('/'+name,bytes);
      }
      assert.equal(largeParts.size,6);
      assert.ok(total>64*1024*1024);
      largeExpected={total,hash:digest.digest('hex')};
    }
    let offset=init.length;
    const rangeRows=['#EXTM3U','#EXT-X-VERSION:7','#EXT-X-TARGETDURATION:1',
      '#EXT-X-MAP:URI="archive.mp4",BYTERANGE="'+init.length+'@0"'];
    const requestedRanges=['bytes=0-'+(init.length-1)];
    for(const part of childAssets.values()){
      rangeRows.push('#EXTINF:1,','#EXT-X-BYTERANGE:'+part.length+(offset===init.length?'@'+offset:''),'archive.mp4');
      requestedRanges.push('bytes='+offset+'-'+(offset+part.length-1));
      offset+=part.length;
    }
    rangeRows.push('#EXT-X-ENDLIST');
    assert.equal(offset,original.length);
    // Genuine clear AV1 and HEVC with in-band AAC. These do not use the
    // H.264/AAC split muxer. Keep the container bytes and decode the result.
    const inband=[];
    const x265=['libx265','-preset','ultrafast','-x265-params',
      'log-level=error:pools=2:keyint=24:min-keyint=24:scenecut=0','-tag:v','hvc1'];
    for(const [name,encoder,range,trc,id] of [
      ['av1',['libaom-av1','-cpu-used','8','-g','24']],
      ['hevc',x265],
      ['hevc-pq',x265,'PQ','smpte2084',16],
      ['hevc-hlg',x265,'HLG','arib-std-b67',18],
    ]){
      const colors=range?[ '-pix_fmt','yuv420p10le','-colorspace','bt2020nc','-color_primaries','bt2020','-color_trc',trc,
        '-bsf:v','hevc_metadata=colour_primaries=9:transfer_characteristics='+id+':matrix_coefficients=9',
        '-hls_segment_options','movflags=+write_colr']: [];
      const input='testsrc2=size=320x180:rate=24:duration=2'+(range?
        ',format=yuv420p10le,setparams=range=limited:color_primaries=bt2020:color_trc='+trc+':colorspace=bt2020nc':'');
      execFileSync(ff,['-v','error','-f','lavfi','-i',input,
        '-f','lavfi','-i','sine=frequency=660:sample_rate=48000:duration=2','-c:v',...encoder,
        '-threads','2','-b:v','260k','-c:a','aac','-b:a','96k',
        '-hls_time','1','-hls_playlist_type','vod','-hls_segment_type','fmp4','-hls_flags','single_file',...colors,
        '-hls_segment_filename',name+'-source.mp4','-master_pl_name',name+'-top.m3u8',name+'-child.m3u8'],
        {cwd:temp,stdio:'pipe',timeout:30000});
      const file=await fs.readFile(path.join(temp,name+'-source.mp4'));
      const child=await fs.readFile(path.join(temp,name+'-child.m3u8'));
      let top=name.startsWith('hevc')?await fs.readFile(path.join(temp,name+'-top.m3u8')):
        Buffer.from('#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-STREAM-INF:BANDWIDTH=380000,RESOLUTION=320x180\nav1-child.m3u8\n');
      if(name.startsWith('hevc'))assert.match(top.toString(),/CODECS="hvc1\..+,mp4a\.40\.2"/);
      if(range){
        const text=top.toString().replace(/,VIDEO-RANGE=[^,\r\n]+/,'').replace('CODECS=','VIDEO-RANGE='+range+',CODECS=');
        top=Buffer.from(text);
      }
      inband.push({name,codec:name.startsWith('hevc')?'hevc':name,file,child,top,range,trc});
    }
    const hits=[];
    const data=new Map([
      ...inband.flatMap(({name,file,child,top})=>[['/'+name+'-source.mp4',file],
        ['/'+name+'-child.m3u8',child],['/'+name+'-top.m3u8',top]]),
      ['/ranged.m3u8',Buffer.from(rangeRows.join('\n'))],
      ['/master-no-fps.m3u8',Buffer.from(master.toString('utf8').replace('FRAME-RATE=120,','').replace('selected.m3u8','ranged.m3u8'))],
      ['/whole-range.m3u8',Buffer.from(rangeRows.join('\n').replaceAll('archive.mp4','whole.mp4'))],
      ['/whole-invalid.m3u8',Buffer.from(rangeRows.join('\n').replaceAll('archive.mp4','whole-broken.mp4'))],
      ['/stale-range.m3u8',Buffer.from(rangeRows.join('\n').replaceAll('archive.mp4','changed.mp4'))],
      ['/good.m3u8',master], ['/average-proof.m3u8',averageMaster], ['/selected.m3u8',Buffer.from(selected)], ['/init.mp4',init],...childAssets,
      ['/locked.m3u8',Buffer.from(selected.replace('#EXTINF:','#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:'))],
      ['/short.m3u8',Buffer.from(selected.replace('part0.m4s','short.m4s'))],
      ['/offsite.m3u8',Buffer.from(selected.replace('part0.m4s','https://example.invalid/must-not-request.m4s'))],
      ['/cancel.m3u8',Buffer.from(selected.replace('part0.m4s','hold.m4s'))],
      ['/refused.m3u8',Buffer.from(selected.replace('part0.m4s','refused.m4s'))],
      ['/repeated.m3u8',Buffer.from(selected.replace('part1.m4s','repeated.m4s'))],
      ['/repeated.m4s',childAssets.get('/part0.m4s')],
    ]);
    const dashFixture=path.join(temp,'owned-dash');
    await fs.mkdir(dashFixture);
    const py=process.env.MFGX_PYTHON||(process.platform==='win32'?'python':'python3');
    execFileSync(py,['-B','-c','import sys; from pathlib import Path; sys.path.insert(0,sys.argv[1]); from compare_dash_fixture import build, shared_templates; root=Path(sys.argv[2]); build(root); shared_templates(root)',
      path.join(__dirname,'hls-plan'),dashFixture],{timeout:50000});
    for(const name of await fs.readdir(dashFixture))if(/\.m4s$/.test(name))data.set('/'+name,await fs.readFile(path.join(dashFixture,name)));
    const dashOriginal=await fs.readFile(path.join(dashFixture,'crowded.mpd'));
    data.set('/dash-original.mpd',dashOriginal);
    data.set('/dash-shared.mpd',await fs.readFile(path.join(dashFixture,'shared.mpd')));
    data.set('/dash-protected.mpd',Buffer.from(dashOriginal.toString().replace('</AdaptationSet>','<ContentProtection/></AdaptationSet>')));
    const timeFixture=path.join(temp,'owned-dash-time');
    await fs.mkdir(timeFixture);
    execFileSync(py,['-B','-c','import sys; from pathlib import Path; sys.path.insert(0,sys.argv[1]); from compare_dash_fixture import build; build(Path(sys.argv[2]),time_names=True)',
      path.join(__dirname,'hls-plan'),timeFixture],{timeout:50000});
    for(const name of await fs.readdir(timeFixture))if(/^time-.+\.m4s$/.test(name))data.set('/'+name,await fs.readFile(path.join(timeFixture,name)));
    data.set('/dash-time.mpd',await fs.readFile(path.join(timeFixture,'crowded.mpd')));
    for(const name of ['init-stream0.m4s','init-stream1.m4s','init-stream2.m4s']){
      assert.deepEqual(await fs.readFile(path.join(timeFixture,name)),data.get('/'+name));
    }
    if(large){
      data.set('/large.m3u8',largeList);
      data.set('/large-init.mp4',largeInit);
      for(const [name,bytes] of largeParts)data.set(name,bytes);
    }
    const splitProofs=[];
    const splitCases=[];
    if(process.env.MFGX_TEST_SPLIT==='1'){
      const python=process.env.MFGX_PYTHON||(process.platform==='win32'?'python':'python3');
      const script=path.join(__dirname,'hls-browser-mux','fixture.py');
      for(const mode of ['baseline','bframes','delayed','vfr',...(large?['long']:[])]){
        const work=path.join(temp,'fixture-'+mode);
        execFileSync(python,[script,'build',work,mode],{timeout:65000});
        const prefix='split-'+mode+'-';
        const names=(await fs.readdir(work)).filter(name=>/\.(m3u8|m4s)$/.test(name));
        for(const name of names){
          let body=await fs.readFile(path.join(work,name));
          if(name.endsWith('.m3u8'))
            body=Buffer.from(body.toString('ascii').replace(/[\w.-]+\.(?:m3u8|m4s)/g,name=>prefix+name));
          data.set('/'+prefix+name,body);
        }
        splitCases.push({prefix,work,python,script});
      }
      const prefix=splitCases[3].prefix;
      const audio=Buffer.from(data.get('/'+prefix+'audio.m3u8')).toString('ascii');
      const audioNames=audio.split(/\r?\n/).filter(line=>line.endsWith('.m4s')&&!line.startsWith('#'));
      const fragment=audioNames.at(-1);
      const originalPart=data.get('/'+fragment);
      assert.ok(originalPart.length>128);
      data.set('/broken-audio.m4s',originalPart.subarray(0,-64));
      data.set('/broken-audio.m3u8',Buffer.from(audio.replace(fragment,'broken-audio.m4s')));
      const master=data.get('/'+prefix+'source.m3u8').toString('ascii');
      data.set('/broken-split.m3u8',Buffer.from(master.replace(prefix+'audio.m3u8','broken-audio.m3u8')));
      const video=data.get('/'+prefix+'video.m3u8').toString('ascii');
      const firstVideo=video.split(/\r?\n/).find(line=>!line.startsWith('#')&&line.endsWith('.m4s'));
      assert.ok(firstVideo);
      data.set('/cancel-split.m3u8',Buffer.from(master.replace(prefix+'video.m3u8','held-split-video.m3u8')));
      data.set('/held-split-video.m3u8',Buffer.from(video.replace(firstVideo,'hold.m4s')));

    }
    for(const name of ['once','always','after']){
      data.set('/retry-'+name+'.m3u8',Buffer.from(selected.replace('part0.m4s','retry-'+name+'.m4s')));
      data.set('/retry-'+name+'.m4s',childAssets.get('/part0.m4s'));
    }
    server=http.createServer((req,res)=>{
      const name=new URL(req.url,'http://localhost').pathname;
      if(name.startsWith('/page-')){
        const key=name.slice(6);
        const extension=key.startsWith('dash-')?'.mpd':'.m3u8';
        return res.writeHead(200,{'Content-Type':'text/html'}).end(
          '<!doctype html><title>Stream fixture: '+key+'</title><main><video width="300" height="150" preload="none" src="/'+key+extension+'"></video></main>');
      }
      if(name==='/favicon.ico')return res.writeHead(404).end();
      hits.push([name,req.headers.cookie||'',req.headers.referer||'',req.headers.range||'']);
      if(name==='/whole.mp4'||name==='/whole-broken.mp4'){
        assert.equal(req.headers.range,requestedRanges[0]);
        const bytes=name==='/whole.mp4' ? original : Buffer.from(original);
        if(name==='/whole-broken.mp4') {
          // Corrupt the box at the start of the final declared MP4 slice,
          // but keep both the advertised length and the byte count intact.
          const [,from]=/^bytes=(\d+)-/.exec(requestedRanges[2]).map(Number);
          bytes.fill(0,from,from+8);
        }
        res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':bytes.length});
        for(let offset=0;offset<bytes.length;offset+=65521)res.write(bytes.subarray(offset,offset+65521));
        return res.end();
      }
      if(name==='/archive.mp4'||name==='/changed.mp4'){
        const match=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range||'');
        if(!match||!requestedRanges.includes(match[0]))return res.writeHead(416).end();
        const from=Number(match[1]),to=Number(match[2]);
        const etag=name==='/changed.mp4'&&from>0?'"different"':'"one"';
        return res.writeHead(206,{'Content-Type':'video/mp4','Content-Length':to-from+1,
          'Content-Range':'bytes '+from+'-'+to+'/'+original.length,ETag:etag}).end(original.subarray(from,to+1));
      }
      if(name==='/retry-always.m4s'||
          name==='/retry-once.m4s'&&hits.filter(([path])=>path===name).length===1){
        return res.writeHead(503,{'Content-Length':0}).end();
      }
      if(name==='/retry-after.m4s')return res.writeHead(503,{'Content-Length':0,'Retry-After':'2'}).end();
      if(name==='/refused.m4s')return res.writeHead(403,{'Content-Length':0}).end();
      if(name==='/short.m4s')return res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':16,'Connection':'close'}).end('short');
      if(name==='/hold.m4s')return res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':100}).write('waiting');
      const b=data.get(name);
      if(!b)return res.writeHead(404).end();
      return res.writeHead(200,{'Content-Type':name.endsWith('.m3u8')?'application/vnd.apple.mpegurl':name.endsWith('.mpd')?'application/dash+xml':'video/mp4','Content-Length':b.length,'Cache-Control':'no-store'}).end(b);
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    const extension=process.env.MFGX_EXTENSION_DIR||path.resolve(__dirname,'..');
    context=await chromium.launchPersistentContext(path.join(temp,'profile'),{
      channel:'chromium',headless:true,executablePath:process.env.CHROMIUM||undefined,
      ignoreDefaultArgs:['--disable-extensions'],acceptDownloads:true,downloadsPath:path.join(temp,'downloads'),
      args:['--disable-extensions-except='+extension,'--load-extension='+extension],
    });
    const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:18000});
    const ext=worker.url().split('/').slice(0,3).join('/');
    const source=await context.newPage();
    const cdp=await context.newCDPSession(source);
    await cdp.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:path.join(temp,'downloads')});
    await context.addCookies([{name:'fixture_session',value:'must-not-be-sent',url:origin}]);
    const panel=await context.newPage();
    await panel.goto(ext+'/sidepanel.html');
    await panel.getByRole('button',{name:'Settings',exact:true}).click();
    const folder=panel.locator('#folder');
    await folder.fill('../Transfers/COM1/Originals');
    await folder.blur();
    let savedFolder;
    for(let attempt=0;attempt<50&&savedFolder!=='../Transfers/COM1/Originals';attempt++){
      savedFolder=await panel.evaluate(async()=> (await chrome.storage.local.get('folder')).folder);
      if(savedFolder!=='../Transfers/COM1/Originals')await new Promise(r=>setTimeout(r,50));
    }
    assert.equal(savedFolder,'../Transfers/COM1/Originals');
    await panel.getByRole('button',{name:'Close settings',exact:true}).click();
    await panel.evaluate(()=>{
      const download=chrome.downloads.download.bind(chrome.downloads);
      window.requestedDownloads=[];
      chrome.downloads.download=options=>{
        window.requestedDownloads.push({filename:options.filename,saveAs:options.saveAs});
        return download(options);
      };
    });
    const status=panel.locator('#streamStatus');
    for(const [key,message,want] of [
      ['good',/Stream MP4 saved.*1280x720 at 120 fps/,['/good.m3u8','/selected.m3u8','/init.mp4','/part0.m4s','/part1.m4s']],
      ['locked',/outside the supported clear MP4/,['/locked.m3u8']],
      ['short',/stream could not be read|response was incomplete|before its declared length/i,['/short.m3u8','/init.mp4','/short.m4s']],
      ['offsite',/outside the original site/,['/offsite.m3u8']],
      ['refused',/site refused or limited/,['/refused.m3u8','/init.mp4','/refused.m4s']],
      ['repeated',/fragment sequence is missing, repeated, or out of order/,['/repeated.m3u8','/init.mp4','/part0.m4s','/repeated.m4s']],
    ]){
      await source.goto(origin+'/page-'+key);
      await source.bringToFront();
      const card=panel.locator('.media-card').filter({hasText:key+'.m3u8'});
      const button=card.getByRole('button',{name:'Save stream MP4',exact:true});
      await button.waitFor({timeout:10000});
      if(key==='good'){
        assert.equal(await card.getByRole('button',{name:'Save as…',exact:true}).isEnabled(),true,
          'a supported stream must offer the same per-item Save as choice as direct files');
        assert.match(await button.getAttribute('title'),/without re-encoding/i);
      }
      hits.length=0;
      await button.click();
      await panel.waitForFunction(regex=>new RegExp(regex,'i').test(document.querySelector('#streamStatus')?.textContent),message.source,{timeout:18000});
      assert.match(await status.textContent(),message,key);
      assert.deepEqual(hits.map(x=>x[0]),want,key);
      assert.ok(hits.every(([,cookie,referer])=>!cookie&&!referer),JSON.stringify(hits));
      const list=await worker.evaluate(()=>chrome.downloads.search({}));
      assert.equal(list.length,1,'only the verified positive stream may create a download');
      if(key==='good'){
        const saved=list[0];assert.equal(saved.state,'complete');assert.equal(saved.fileSize,original.length);
        const requested=await panel.evaluate(()=>window.requestedDownloads);
        assert.equal(requested.length,1);
        assert.match(requested[0].filename,/^Transfers\/_COM1\/Originals\/Stream-[^/]+\.mp4$/);
        assert.equal(requested[0].saveAs,false);
        let contents;
        for(let i=0;i<40;i++){
          try{contents=await fs.readFile(saved.filename);break;}catch(e){if(e.code!=='ENOENT')throw e;}
          await new Promise(resolve=>setTimeout(resolve,50));
        }
        assert.deepEqual(contents,original,'verify complete original bytes from disk');
        const result=JSON.parse(execFileSync(probe,['-v','error','-count_frames','-show_streams','-of','json',saved.filename],{timeout:30000}));
        const video=result.streams.find(s=>s.codec_type==='video');
        assert.deepEqual([video?.width,video?.height,video?.avg_frame_rate,+video?.nb_read_frames],[1280,720,'120/1',240]);
        assert.ok(result.streams.some(s=>s.codec_type==='audio'&&s.codec_name==='aac'&&+s.nb_read_frames>0));
      }
    }
    await source.goto(origin+'/page-average-proof');
    await source.bringToFront();
    const averageSave=panel.locator('.media-card').filter({hasText:'average-proof.m3u8'})
      .getByRole('button',{name:'Save stream MP4',exact:true});
    await averageSave.waitFor({timeout:10000});
    const beforeAverage=(await worker.evaluate(()=>chrome.downloads.search({}))).map(row=>row.id);
    hits.length=0;
    await averageSave.click();
    await panel.waitForFunction(()=>/Stream MP4 saved.*1280x720 at 120 fps/.test(document.querySelector('#streamStatus').textContent),null,{timeout:15000});
    const averageRows=(await worker.evaluate(()=>chrome.downloads.search({}))).filter(row=>!beforeAverage.includes(row.id));
    assert.equal(averageRows.length,1);assert.equal(averageRows[0].state,'complete');
    assert.deepEqual(await fs.readFile(averageRows[0].filename),original);
    assert.deepEqual(hits.map(row=>row[0]),['/average-proof.m3u8','/selected.m3u8','/init.mp4','/part0.m4s','/part1.m4s']);
    console.log('Clear HLS bitrate tie: higher average wins over the peak-spike variant; exact 120 fps originals saved without alternate requests.');
    for(const [key,message,resource,want] of [
      ['ranged',/Stream MP4 saved/, '/archive.mp4',requestedRanges],
      ['master-no-fps',/1280x720 \(frame rate not reported\)/, '/archive.mp4',requestedRanges],
      ['whole-range',/Stream MP4 saved/, '/whole.mp4',requestedRanges.slice(0,1)],
      ['whole-invalid',/An MP4 fragment is incomplete/, '/whole-broken.mp4',requestedRanges.slice(0,1)],
      ['stale-range',/byte-range response was incomplete or the source changed/, '/changed.mp4',requestedRanges.slice(0,2)],
    ]){
      await source.goto(origin+'/page-'+key);
      await source.bringToFront();
      const prompt=key==='whole-range';
      const action=panel.locator('.media-card').filter({hasText:key+'.m3u8'}).getByRole('button',
        {name:prompt?'Save as…':'Save stream MP4',exact:true});
      await action.waitFor({timeout:10000});
      const before=(await worker.evaluate(()=>chrome.downloads.search({}))).map(x=>x.id);
      hits.length=0;
      if(prompt){
        // A scripting-only click must not initiate a media fetch or chooser.
        await action.evaluate(el=>el.click());
        assert.deepEqual(hits,[]);
      }
      await action.click();
      await panel.waitForFunction(regex=>new RegExp(regex,'i').test(document.querySelector('#streamStatus')?.textContent),message.source,{timeout:18000});
      assert.deepEqual(hits,[['/'+key+'.m3u8','','',''],
        ...(key==='master-no-fps'?[['/ranged.m3u8','','','']]:[]),
        ...want.map(range=>[resource,'','',range])]);
      const rows=(await worker.evaluate(()=>chrome.downloads.search({}))).filter(x=>!before.includes(x.id));
      if(key==='ranged'||key==='whole-range'||key==='master-no-fps'){
        assert.equal(rows.length,1);
        assert.equal(rows[0].state,'complete');
        for(let i=0;i<40;i++){
          try{await fs.stat(rows[0].filename);break;}catch(e){if(e.code!=='ENOENT')throw e;}
          await new Promise(resolve=>setTimeout(resolve,50));
        }
        assert.deepEqual(await fs.readFile(rows[0].filename),original);
        const requested=await panel.evaluate(()=>window.requestedDownloads.at(-1));
        assert.equal(requested.saveAs,prompt);
        if(prompt){
          assert.match(requested.filename,/^Transfers\/_COM1\/Originals\/Stream-[^/]+\.mp4$/);
          assert.equal(Boolean(await panel.evaluate(async()=> (await chrome.storage.local.get('saveAs')).saveAs)),false);
        }
      }else assert.equal(rows.length,0);
      const left=await panel.evaluate(async()=>{
        const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('mediaforge-clear-hls-v1');
        const names=[]; for await(const name of dir.keys()) names.push(name); return names;
      });
      assert.deepEqual(left,[]);
    }
    const originalCodecProofs=[];
    for(const {name,codec,file,top,range,trc} of inband){
      await source.goto(origin+'/page-'+name+'-top');
      await source.bringToFront();
      const action=panel.locator('.media-card').filter({hasText:name+'-top.m3u8'}).getByRole('button',{name:'Save stream MP4',exact:true});
      await action.waitFor({timeout:10000});
      const before=(await worker.evaluate(()=>chrome.downloads.search({}))).map(x=>x.id);
      hits.length=0;
      await action.click();
      const topPath='/'+name+'-top.m3u8';
      for(let tries=0;tries<150&&!hits.some(([name])=>name===topPath);tries++)
        await new Promise(resolve=>setTimeout(resolve,50));
      assert.ok(hits.some(([name])=>name===topPath),codec+' did not request its own playlist');
      const fps=/(?:^|,)FRAME-RATE=(\d+(?:\.\d+)?)(?:[\r\n,]|$)/m.exec(top.toString());
      const expected='Stream MP4 saved  /  320x180'+(fps?' at '+Number(fps[1])+' fps':' (frame rate not reported)')+(range?' / HDR '+range:'')+'.';
      try {
        await panel.waitForFunction(value=>document.querySelector('#streamStatus').textContent===value,
          expected,{timeout:18000});
      } catch(error) {
        throw new Error(name+' stream diagnostic: expected '+expected+'; status '+await status.textContent()+
          '; observed paths '+JSON.stringify(hits.map(([name])=>name))+'; authored manifest '+ JSON.stringify(top.toString()),
          {cause:error});
      }
      const saved=(await worker.evaluate(()=>chrome.downloads.search({state:'complete'}))).find(x=>!before.includes(x.id));
      assert.ok(saved?.filename);
      assert.deepEqual(hits.map(x=>x[0]),['/'+name+'-top.m3u8','/'+name+'-child.m3u8','/'+name+'-source.mp4']);
      assert.ok(hits.every(([,cookie,referer])=>!cookie&&!referer));
      for(let i=0;i<40;i++){
        try{await fs.stat(saved.filename);break;}catch(e){if(e.code!=='ENOENT')throw e;}
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      assert.deepEqual(await fs.readFile(saved.filename),file);
      const streams=JSON.parse(execFileSync(probe,['-v','error','-count_frames','-show_streams','-of','json',saved.filename],{timeout:30000})).streams;
      const video=streams.find(s=>s.codec_name===codec), audio=streams.find(s=>s.codec_name==='aac');
      assert.equal(+video.nb_read_frames,48);
      assert.ok(+audio.nb_read_frames>0);
      if(range)assert.deepEqual([video.pix_fmt,video.color_primaries,video.color_transfer,video.color_space],
        ['yuv420p10le','bt2020',trc,'bt2020nc']);
      originalCodecProofs.push({name,codec,bytes:file.length,frames:+video.nb_read_frames,audioFrames:+audio.nb_read_frames,range});
    }
    const reference=path.join(dashFixture,'reference.mp4');
    execFileSync(ff,['-v','error','-protocol_whitelist','file','-i','crowded.mpd','-map','0:v:0','-map','0:a:0','-c','copy',reference],
      {cwd:dashFixture,timeout:30000});
    const dashProof={};
    const dashHashes=[];
    for(const key of ['dash-original','dash-time','dash-shared','dash-protected']){
      await source.goto(origin+'/page-'+key);
      await source.bringToFront();
      const action=panel.locator('.media-card').filter({hasText:key+'.mpd'}).getByRole('button',{name:'Save stream MP4',exact:true});
      await action.waitFor({timeout:10000});
      const before=(await worker.evaluate(()=>chrome.downloads.search({}))).map(x=>x.id);
      hits.length=0;
      await action.click();
      for(let tries=0;tries<150&&!hits.some(([name])=>name==='/'+key+'.mpd');tries++)
        await new Promise(resolve=>setTimeout(resolve,50));
      assert.ok(hits.some(([name])=>name==='/'+key+'.mpd'));
      const expected=key!=='dash-protected'?/Stream MP4 saved.*1280x720 at 120 fps/:/not a supported clear, complete MP4/;
      try{await panel.waitForFunction(re=>new RegExp(re).test(document.querySelector('#streamStatus').textContent),expected.source,{timeout:25000});}
      catch(error){throw new Error(key+': '+await status.textContent()+'; paths='+JSON.stringify(hits.map(([url])=>url)),{cause:error});}
      assert.ok(hits.every(([,cookie,referer])=>!cookie&&!referer));
      const newFiles=(await worker.evaluate(()=>chrome.downloads.search({state:'complete'}))).filter(x=>!before.includes(x.id));
      if(key==='dash-protected'){
        assert.equal(newFiles.length,0);
        assert.deepEqual(hits.map(x=>x[0]),['/dash-protected.mpd']);
        continue;
      }
      assert.equal(newFiles.length,1);
      const paths=hits.map(x=>x[0]);
      const parts=key==='dash-time'?
        ['/time-0-0.m4s','/time-0-15360.m4s','/time-2-0.m4s','/time-2-47104.m4s','/time-2-95232.m4s']:
        ['/chunk-stream0-00001.m4s','/chunk-stream0-00002.m4s',
          '/chunk-stream2-00001.m4s','/chunk-stream2-00002.m4s','/chunk-stream2-00003.m4s'];
      assert.deepEqual(paths.slice().sort(),['/'+key+'.mpd','/init-stream0.m4s','/init-stream2.m4s',...parts].sort());
      const dest=newFiles[0].filename;
      for(let i=0;i<40;i++){
        try{await fs.stat(dest);break;}catch(e){if(e.code!=='ENOENT')throw e;}
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      const frameProof=file=>execFileSync(ff,['-v','error','-i',file,'-map','0:v:0','-f','framemd5','-'],
        {timeout:30000}).toString('ascii').split(/\r?\n/).filter(line=>/^\d/.test(line));
      const audioProof=file=>execFileSync(ff,['-v','error','-i',file,'-map','0:a:0','-f','s16le','-'],{timeout:30000});
      const video=frameProof(dest),audio=audioProof(dest);
      assert.equal(video.length,240);assert.deepEqual(video,frameProof(reference));
      assert.deepEqual(audio,audioProof(reference));
      const digest=createHash('sha256');
      for await(const bytes of disk.createReadStream(dest))digest.update(bytes);
      dashHashes.push(digest.digest('hex'));
      dashProof[key]={frames:video.length,pcmBytes:audio.length,sourceRequests:paths.length};
    }
    assert.equal(dashHashes.length,3);assert.equal(new Set(dashHashes).size,1);
    const retryProof={};
    for(const [name,count,saves] of [['once',2,true],['always',2,false],['after',1,false]]){
      const key='retry-'+name;
      await source.goto(origin+'/page-'+key);
      await source.bringToFront();
      const control=panel.locator('.media-card').filter({hasText:key+'.m3u8'}).getByRole('button',{name:'Save stream MP4',exact:true});
      await control.waitFor({timeout:10000});
      const before=(await worker.evaluate(()=>chrome.downloads.search({}))).map(row=>row.id);
      hits.length=0;
      await control.click();
      for(let n=0;n<150&&!hits.some(([path])=>path==='/'+key+'.m3u8');n++)
        await new Promise(resolve=>setTimeout(resolve,40));
      assert.ok(hits.some(([path])=>path==='/'+key+'.m3u8'));
      const message=(saves?/Stream MP4 saved/:/stream response was incomplete or too large/i).source;
      await panel.waitForFunction(pattern=>new RegExp(pattern,'i').test(document.querySelector('#streamStatus').textContent),message,{timeout:18000});
      const rows=(await worker.evaluate(()=>chrome.downloads.search({}))).filter(row=>!before.includes(row.id));
      assert.equal(rows.length,Number(saves));
      assert.deepEqual(hits.map(([path])=>path),['/'+key+'.m3u8','/init.mp4',
        ...Array(count).fill('/'+key+'.m4s'),...(saves?['/part1.m4s']:[])]);
      assert.ok(hits.every(([,cookie,referer])=>!cookie&&!referer));
      if(saves){
        let bytes;
        for(let i=0;i<40;i++){
          try{bytes=await fs.readFile(rows[0].filename);break;}catch(error){if(error.code!=='ENOENT')throw error;}
          await new Promise(resolve=>setTimeout(resolve,50));
        }
        assert.deepEqual(bytes,original);
      }
      retryProof[name]={attempts:count,saved:saves};
    }
    const completedBeforeCancel=(await worker.evaluate(()=>chrome.downloads.search({}))).map(x=>x.id).sort();
    await source.goto(origin+'/page-cancel');
    await source.bringToFront();
    const button=panel.locator('.media-card').filter({hasText:'cancel.m3u8'}).getByRole('button',{name:'Save stream MP4',exact:true});
    await button.waitFor({timeout:10000});
    hits.length=0;
    await button.click();
    for(let tries=0;tries<100&&!hits.some(([name])=>name==='/hold.m4s');tries++)
      await new Promise(resolve=>setTimeout(resolve,50));
    assert.ok(hits.some(([name])=>name==='/hold.m4s'));
    await panel.getByRole('button',{name:'Cancel stream',exact:true}).click();
    await panel.waitForFunction(()=>document.querySelector('#streamStatus').textContent.includes('Stream canceled'));
    assert.deepEqual(hits.map(x=>x[0]),['/cancel.m3u8','/init.mp4','/hold.m4s']);
    assert.deepEqual((await worker.evaluate(()=>chrome.downloads.search({}))).map(x=>x.id).sort(),completedBeforeCancel);
    let largeBytes=null;
    if(large){
      const stage=async()=>panel.evaluate(async()=>{
        const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('mediaforge-clear-hls-v1');
        const files=[];
        for await(const [name] of dir.entries())files.push(name);
        return files.sort();
      });
      assert.deepEqual(await stage(),[]);
      await panel.evaluate(async()=>{
        const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('mediaforge-clear-hls-v1');
        for(const name of ['pending.mp4','control.keep']){
          const sink=await (await dir.getFileHandle(name,{create:true})).createWritable();
          await sink.write(name+' scratch marker');await sink.close();
        }
      });
      await source.goto(origin+'/page-large');
      await source.bringToFront();
      const button=panel.locator('.media-card').filter({hasText:'large.m3u8'}).getByRole('button',{name:'Save stream MP4',exact:true});
      await button.waitFor({timeout:10000});
      hits.length=0;
      await button.click();
      await panel.waitForFunction(()=>document.querySelector('#streamStatus').textContent==='Stream MP4 saved.',null,{timeout:45000});
      const rows=await worker.evaluate(()=>chrome.downloads.search({state:'complete'}));
      assert.equal(rows.length,completedBeforeCancel.length+1);
      const saved=rows.find(r=>!completedBeforeCancel.includes(r.id));
      assert.equal(saved?.fileSize,largeExpected.total);
      assert.deepEqual(hits.map(x=>x[0]),['/large.m3u8','/large-init.mp4',...largeParts.keys()]);
      for(let i=0;i<40;i++){
        try{await fs.stat(saved.filename);break;}catch(e){if(e.code!=='ENOENT')throw e;}
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      const digest=createHash('sha256');
      for await(const chunk of disk.createReadStream(saved.filename))digest.update(chunk);
      assert.equal(digest.digest('hex'),largeExpected.hash);
      largeBytes=saved.fileSize;
      const valid=JSON.parse(execFileSync(probe,['-v','error','-count_frames','-show_streams','-of','json',saved.filename],{timeout:30000}));
      assert.equal(+valid.streams.find(s=>s.codec_type==='video').nb_read_frames,180);
      assert.equal(valid.streams.find(s=>s.codec_type==='audio').codec_name,'aac');
      assert.deepEqual(await stage(),['control.keep']);
    }
    const splitStage=()=>panel.evaluate(async()=>{
      const root=await navigator.storage.getDirectory();
      const d=await root.getDirectoryHandle('mediaforge-clear-hls-v1');
      const files=[];
      for await(const [name] of d.entries())if(name.startsWith('pending-split-'))files.push(name);
      return files;
    });
    if(splitCases.length){
      await source.goto(origin+'/page-cancel-split');
      await source.bringToFront();
      const held=panel.locator('.media-card').filter({hasText:'cancel-split.m3u8'}).getByRole('button',{name:'Save stream MP4',exact:true});
      await held.waitFor({timeout:10000});
      const before=(await worker.evaluate(()=>chrome.downloads.search({}))).length;
      hits.length=0;
      await held.click();
      for(let tries=0;tries<100&&!hits.some(([name])=>name==='/hold.m4s');tries++)
        await new Promise(resolve=>setTimeout(resolve,50));
      assert.ok(hits.some(([name])=>name==='/hold.m4s'));
      await panel.getByRole('button',{name:'Cancel stream',exact:true}).click();
      await panel.waitForFunction(()=>document.querySelector('#streamStatus').textContent.includes('Stream canceled'));
      assert.equal((await worker.evaluate(()=>chrome.downloads.search({}))).length,before);
      assert.deepEqual(await splitStage(),[]);
    }
    for(const {prefix,work,python,script} of splitCases){
      const item=prefix+'source';
      await source.goto(origin+'/page-'+item);
      await source.bringToFront();
      const action=panel.locator('.media-card').filter({hasText:item+'.m3u8'}).getByRole('button',{name:'Save stream MP4',exact:true});
      await action.waitFor({timeout:10000});
      hits.length=0;
      const before=(await worker.evaluate(()=>chrome.downloads.search({}))).map(x=>x.id);
      await action.click();
      await panel.waitForFunction(()=>/Stream MP4 saved.*1280x720 at 120 fps/.test(document.querySelector('#streamStatus').textContent),null,{timeout:25000});
      const saved=(await worker.evaluate(()=>chrome.downloads.search({state:'complete'}))).find(x=>!before.includes(x.id));
      assert.ok(saved?.filename);
      if(prefix==='split-long-')assert.ok(saved.fileSize>64*1024*1024);
      assert.deepEqual(await splitStage(),[]);
      assert.equal(hits.filter(([name])=>name==='/'+item+'.m3u8').length,1);
      assert.ok(!hits.some(([name])=>name.includes('never-fetch-preview')));
      assert.ok(hits.every(([,cookie,referer])=>!cookie&&!referer),JSON.stringify(hits));
      splitProofs.push(JSON.parse(execFileSync(python,[script,'compare',work,saved.filename],{encoding:'utf8',timeout:45000})));
    }
    if(splitCases.length){
      await source.goto(origin+'/page-broken-split');
      await source.bringToFront();
      const action=panel.locator('.media-card').filter({hasText:'broken-split.m3u8'}).getByRole('button',{name:'Save stream MP4',exact:true});
      await action.waitFor({timeout:10000});
      const before=(await worker.evaluate(()=>chrome.downloads.search({}))).length;
      hits.length=0;
      await action.click();
      await panel.waitForFunction(()=>document.querySelector('#streamStatus').textContent.includes('An MP4 fragment is incomplete'),null,{timeout:15000});
      assert.ok(hits.some(([name])=>name==='/broken-audio.m4s'));
      assert.ok(!hits.some(([name])=>name.includes('never-fetch-preview')));
      assert.equal((await worker.evaluate(()=>chrome.downloads.search({}))).length,before);
    }
    await source.goto(origin+'/page-good');
    await source.bringToFront();
    const memorySave=panel.locator('.media-card').filter({hasText:'good.m3u8'}).getByRole('button',{name:'Save stream MP4',exact:true});
    await memorySave.waitFor();
    await panel.evaluate(()=>{
      window.fixtureStorageAttempts=0;
      Object.defineProperty(navigator.storage,'getDirectory',{configurable:true,value:async()=>{
        window.fixtureStorageAttempts++;
        throw new DOMException('Fixture storage refused','SecurityError');
      }});
    });
    const beforeMemory=(await worker.evaluate(()=>chrome.downloads.search({}))).map(row=>row.id);
    hits.length=0;
    await memorySave.click();
    const memoryRetry=panel.getByRole('button',{name:'Retry in memory (64 MiB limit)',exact:true});
    await memoryRetry.waitFor();
    assert.match(await status.textContent(),/Temporary browser storage was unavailable. Nothing was saved./);
    assert.deepEqual(hits,[]);
    assert.deepEqual((await worker.evaluate(()=>chrome.downloads.search({}))).map(row=>row.id),beforeMemory);
    await memoryRetry.evaluate(button=>button.click());
    assert.deepEqual(hits,[]);
    await memoryRetry.click();
    await panel.waitForFunction(()=>/Stream MP4 saved.*1280x720 at 120 fps/.test(document.querySelector('#streamStatus').textContent),null,{timeout:15000});
    const memoryRows=(await worker.evaluate(()=>chrome.downloads.search({}))).filter(row=>!beforeMemory.includes(row.id));
    assert.equal(memoryRows.length,1);assert.equal(memoryRows[0].state,'complete');
    assert.deepEqual(await fs.readFile(memoryRows[0].filename),original);
    assert.deepEqual(hits.map(row=>row[0]),['/good.m3u8','/selected.m3u8','/init.mp4','/part0.m4s','/part1.m4s']);
    assert.equal(await panel.evaluate(()=>window.fixtureStorageAttempts),1);
    console.log('Explicit memory stream retry: storage refused before requests, trusted retry reused the same source without touching storage and saved exact MP4 bytes.');

    console.log(JSON.stringify({dashProof,retryProof,splitProofs,oneClickVerified:true,perItemSaveAs:true,unreportedFpsKept:true,originalCodecProofs,originalBytes:original.length,rangedBytes:original.length,changedRangeNoOutput:true,wholeRangeBytes:original.length,wholeRangeFileRequests:1,invalidWholeNoOutput:true,selected:'720p120',decodedFrames:240,segments:2,guardedRejections:5,cancelledBeforeOutput:true,previewRequests:0,cookieForwarding:false,largeBytes}));
  }finally{
    await context?.close();
    if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    assert.equal(path.dirname(await fs.realpath(temp)),await fs.realpath(parent));
    await fs.rm(temp,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
