'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { chromium } = require('playwright');

const structured = [
  { '@type':'VideoObject', name:'Typed video', contentUrl:'movie.mp4', thumbnailUrl:[{ '@id':'#metadata-only' },'cover.svg'] },
  { '@type':'AudioObject', name:'Typed audio', contentUrl:['/files/song.mp3','/files/song-lossless.flac','/files/song.mp3'], image:[{ '@id':'#photo' },{ '@type':'ImageObject', url:'/files/cover-art.svg' }] },
  { '@type':'MediaObject', name:'Opaque lossless', contentUrl:'/files/opaque-lossless', encodingFormat:'audio/flac' },
  { '@type':'MediaObject', name:'Opaque with a distinct alternate MIME', contentUrl:'/files/opaque-mixed', encodingFormat:['audio/flac','image/jpeg'] },
  { '@type':'MediaObject', name:'Opaque playlist', contentUrl:'/files/opaque-playlist', encodingFormat:'application/vnd.apple.mpegurl' },
  { '@type':'MediaObject', name:'Explicit JPEG is not FLAC', contentUrl:'/files/explicit.jpg', encodingFormat:'audio/flac' },
  { '@type':'ImageObject', name:'Invalid URL', contentUrl:{ value:'not a URL' }, thumbnailUrl:320 },
  { '@type':'ImageObject', name:'Internal reference', contentUrl:'#document-only', image:false },
  { '@type':'VideoObject', name:'Fallback case', contentUrl:true, contentURL:'/files/fallback.mp4' }
];
const body = '<title>Responsive source fixture</title><base href="/files/">' +
  '<script type="application/ld+json">' + JSON.stringify(structured) + '</script>' +
  '<meta property="og:image" content="/files/og-cover.svg">' +
  '<meta property="og:image:secure_url" content="/files/og-alternate.svg">' +
  '<meta property="og:image:width" content="1200">' +
  '<meta property="og:image:alt" content="caption-that-is-not-a-url">' +
  '<meta property="og:video:type" content="video/mp4">' +
  '<meta property="og:video:url" content="/files/og-video.mp4">' +
  '<meta name="twitter:image" content="/files/card.svg">' +
  '<meta name="twitter:image:alt" content="card-alt-that-is-not-a-url">' +
  '<meta name="twitter:player:width" content="960">' +
  '<meta name="twitter:player:stream" content="/files/card-video.mp4">' +
  '<meta name="twitter:player:stream:content_type" content="video/not-a-file">' +
  '<a href="landscape.svg"><picture>' +
  '<source media="(min-width: 700px)" sizes="250px" srcset="landscape.svg 480w, landscape,best.svg?token=a,b 1800w">' +
  '<source media="(max-width: 699px)" sizes="250px" srcset="portrait.svg 480w, portrait,best.svg 3500w">' +
  '<img id="hero" src="fallback.svg" srcset="fallback.svg 1x, unrelated-fallback.svg 20x" ' +
  'data-src="placeholder.svg" sizes="250px" width="250" height="120" alt="Hero"></picture></a>' +
  '<img src="lazy.svg" srcset="lazy.svg 1x, retina.svg 3x" data-src="preview.svg" width="80" alt="Retina">' +
  '<img src="preview.svg" srcset="preview.svg 1x, resized.svg 3x" data-original="full.svg" width="80" alt="Original">' +
  '<a href="preview.svg"><img src="preview.svg" data-original="wrapped-original.svg" width="80" alt="Wrapped original"></a>' +
  '<a href="independent-full.svg"><img src="preview.svg" srcset="preview.svg 1x, intermediate.svg 2x" width="80" alt="Independent link"></a>' +
  '<a href="appears-elsewhere.svg"><img src="appears-elsewhere.svg" srcset="appears-elsewhere.svg 1x, larger-elsewhere.svg 2x" alt="Other set"></a>' +
  '<img src="appears-elsewhere.svg" alt="Independently visible">' +
  '<a href="inactive-linked-crop.svg"><picture>' +
  '<source sizes="80px" srcset="ambiguous-shared.svg 160w, ambiguous-first.svg 1800w">' +
  '<source sizes="80px" srcset="ambiguous-shared.svg 160w, inactive-linked-crop.svg 3500w">' +
  '<img src="ambiguous-fallback.svg" width="80" alt="Ambiguous crop"></picture></a>' +
  '<img src="plain.svg" srcset="javascript:bad 9000w, ignored.svg 900x bad, plain.svg 1x" width="80" alt="Plain">' +
  '<main><video preload="none" src="fixture-video.webm">' +
  '<track kind="captions" src="english.vtt?revision=1" srclang="en-US" label="English (CC)">' +
  '<track kind="subtitles" src="french.vtt" srclang="fr" label="Français">' +
  '<track kind="chapters" src="chapters.vtt"><track kind="invalid" src="ignored.vtt">' +
  '</video></main><track src="orphan.vtt" srclang="es">' +
  '<iframe title="Inline media" srcdoc="<video preload=none><track src=embedded.vtt srclang=es label=Español></video>"></iframe>' +
  '<iframe title="Private frame" sandbox srcdoc="<video preload=none><track src=opaque-frame.vtt srclang=es></video>"></iframe>';
const bytes = pathname => Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><title>' +
  pathname + '</title><rect width="160" height="90" fill="steelblue"/></svg>');

// 25 ms of locally generated 8 kHz mono silence, encoded as FLAC.
const silence = Buffer.from('ZkxhQwAAACIAyADIAAAMAAAMAfQA8AAAAMinXX1CL9AL8xIIsBPnTYOUhAAALAwAAABMYXZmNjMuMS4xMDABAAAAFAAAAGVuY29kZXI9TGF2ZjYzLjEuMTAw//hkCADHuAAAAJdR', 'base64');

const caption=Buffer.from('\uFEFFWEBVTT\r\n\r\nintro\r\n00:00:00.000 --> 00:00:01.250\r\nCafé fixture.\r\n','utf8');

(async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mfgx-responsive-'));
  const extension = process.env.MFGX_EXTENSION_DIR || path.resolve(__dirname, '..');
  let playlistRequests = 0;
  const captionRequests=[];
  const server = http.createServer((req, res) => {
    if(/\.vtt(?:$|\?)/.test(req.url)){
      captionRequests.push([req.method,req.url]);
      return res.writeHead(200,{'Content-Type':'text/vtt; charset=utf-8','Content-Length':caption.length}).end(caption);
    }
    if (req.url === '/files/opaque-lossless') {
      res.writeHead(200, { 'Content-Type': 'audio/flac' }).end(silence);
      return;
    }
    if (req.url === '/files/opaque-playlist') {
      playlistRequests++;
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }).end('#EXTM3U\n');
      return;
    }
    if (req.url.startsWith('/files/')) {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' }).end(bytes(req.url));
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(body);
    }
  });
  let context;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    context = await chromium.launchPersistentContext(path.join(temp, 'profile'), {
      channel: 'chromium', headless: true, executablePath: process.env.CHROMIUM || undefined,
      ignoreDefaultArgs: ['--disable-extensions'], acceptDownloads: true,
      downloadsPath: path.join(temp, 'downloads'),
      args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension]
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 18000 });
    const page = await context.newPage();
    const cases = [
      { width: 1000, visible: 'landscape.svg', selected: 'landscape,best.svg?token=a,b', pixels: 1800 },
      { width: 500, visible: 'portrait.svg', selected: 'portrait,best.svg', pixels: 3500 }
    ];
    let downloadRecord, playlistRecord;
    for (const fixture of cases) {
      await page.setViewportSize({ width: fixture.width, height: 480 });
      const url = origin + '/fixture-' + fixture.width;
      await page.goto(url);
      assert.equal(await page.locator('#hero').evaluate(img => new URL(img.currentSrc).pathname), '/files/' + fixture.visible);
      const snapshot = await worker.evaluate(async url => {
        const [tab] = await chrome.tabs.query({ url });
        return chrome.tabs.sendMessage(tab.id, { type: 'mfgx:getPageState', force: true }, { frameId: 0 });
      }, url);
      assert.equal(snapshot.ok, true, snapshot.error);
      const fast=await worker.evaluate(async url=>{
        const [tab]=await chrome.tabs.query({url});
        return chrome.tabs.sendMessage(tab.id,{type:'mfgx:getFastPageState'},{frameId:0});
      },url);
      for(const [deep,state] of [[false,fast],[true,snapshot]]){
        const records=state.records.filter(row=>row.type==='subtitle');
        const embedded=records.find(row=>row.source==='embedded-video-text-track');
        if(deep){
          assert.equal(new URL(embedded.url).pathname,'/files/embedded.vtt');
          assert.equal(embedded.title,'Subtitles · Español · es');
        }else assert.equal(embedded,undefined,'inline frames are read on the deep pass only');
        assert.deepEqual(records.filter(row=>row!==embedded).map(row=>[
          new URL(row.url).pathname,row.title,row.mime,row.ext
        ]).sort(),[
          ['/files/english.vtt','Captions · English (CC) · en-US','text/vtt','vtt'],
          ['/files/french.vtt','Subtitles · Français · fr','text/vtt','vtt']
        ]);
        assert.equal(state.records.some(row=>/orphan\.vtt|chapters\.vtt|ignored\.vtt|opaque-frame\.vtt/.test(row.url)),false);
      }
      assert.deepEqual(captionRequests,[]);
      const metadata=new Set(snapshot.records.filter(row=>row.source==='metadata').map(row=>new URL(row.url).pathname));
      assert.deepEqual([...metadata].sort(),
        ['/files/card-video.mp4','/files/card.svg','/files/og-alternate.svg','/files/og-cover.svg','/files/og-video.mp4'].sort(),
        'metadata properties must describe actual media URLs, never dimensions, MIME types or captions');
      const structuredMedia = snapshot.records.filter(row => /^jsonld/.test(row.source));
      assert.deepEqual(structuredMedia.filter(row=>row.source==='jsonld').map(row=>new URL(row.url).pathname).sort(),
        ['/files/explicit.jpg','/files/fallback.mp4','/files/movie.mp4','/files/opaque-lossless','/files/opaque-mixed','/files/opaque-playlist','/files/song-lossless.flac','/files/song.mp3']);
      const video = structuredMedia.find(row=>row.title==='Typed video');
      const audio = structuredMedia.find(row=>row.url===origin+'/files/song-lossless.flac');
      const named = suffix => structuredMedia.find(row => row.url === origin + '/files/' + suffix);
      assert.equal(named('opaque-lossless').type, 'audio', 'declared FLAC is not a picture');
      assert.equal(named('opaque-lossless').ext, 'flac');
      assert.equal(named('opaque-lossless').mime, 'audio/flac');
      assert.equal(named('opaque-mixed').type, 'photo', 'conflicting types yield no new inference');
      assert.equal(named('opaque-mixed').mime || '', '');
      assert.equal(named('explicit.jpg').type, 'photo', 'do not override an explicit image extension');
      assert.equal(named('explicit.jpg').ext, 'jpg');
      assert.equal(named('explicit.jpg').mime || '', '');
      assert.equal(named('opaque-playlist').mime, 'application/vnd.apple.mpegurl');
      downloadRecord = named('opaque-lossless');
      playlistRecord = named('opaque-playlist');
      assert.equal(video.thumb, origin + '/files/cover.svg');
      assert.equal(audio.thumb, origin + '/files/cover-art.svg');
      assert.equal(structuredMedia.some(row=>/%5Bobject|document-only|\/320$|\/true$/.test(row.url)), false);
      const want = origin + '/files/' + fixture.selected;
      const hero = snapshot.records.filter(row => row.alt === 'Hero');
      assert.equal(hero.length, 1);
      assert.equal(hero[0].url, want);
      assert.equal(hero[0].width, fixture.pixels);
      assert.equal(hero[0].height, 0, 'thumbnail height must not be copied to an unprobed rendition');
      assert.equal(hero[0].original, false, 'largest declared rendition is not a proven original');
      const inactive = fixture.width > 700 ? 'portrait,best.svg' : 'landscape,best.svg';
      assert.equal(snapshot.records.some(row => /unrelated-fallback|ignored\.svg|javascript:/.test(row.url) || row.url.includes(inactive)), false);
      assert.equal(snapshot.records.find(row => row.alt === 'Retina').url, origin + '/files/retina.svg');
      assert.equal(snapshot.records.find(row => row.alt === 'Original').url, origin + '/files/full.svg');
      assert.equal(await page.getByAltText('Ambiguous crop').evaluate(img => new URL(img.currentSrc).pathname), '/files/ambiguous-shared.svg');
      const ambiguous = snapshot.records.find(row => row.alt === 'Ambiguous crop');
      assert.equal(ambiguous.url, origin + '/files/ambiguous-shared.svg', 'conflicting groups must keep the displayed image, not the linked alternate crop');
      assert.equal(ambiguous.original, false);
      assert.equal(snapshot.records.find(row => row.url === origin + '/files/inactive-linked-crop.svg')?.responsivePreview, true);
      assert.equal(snapshot.records.find(row => row.alt === 'Plain').url, origin + '/files/plain.svg');
      assert.equal(snapshot.records.find(row => row.alt === 'Wrapped original').url, origin + '/files/wrapped-original.svg');
      assert.equal(snapshot.records.find(row => row.alt === 'Independent link').url, origin + '/files/independent-full.svg');
      assert.equal(snapshot.records.find(row=>row.url===origin+'/files/landscape.svg')?.responsivePreview,true);
      assert.equal(snapshot.records.find(row=>row.url===origin+'/files/appears-elsewhere.svg')?.responsivePreview,false);
      {
        await page.locator('#hero').hover();
        const download = page.getByRole('button', { name: 'Download best/original', exact: true });
        await download.click();
        await page.waitForFunction(() => document.querySelector('#mfgx-toast')?.textContent.includes('Download'), null, { timeout: 12000 });
        const deadline = Date.now() + 12000;
        let row;
        while (Date.now() < deadline) {
          [row] = await worker.evaluate(url => chrome.downloads.search({ url, state: 'complete' }), want);
          if (row) break;
          await new Promise(resolve => setTimeout(resolve, 40));
        }
        assert.ok(row, 'one click must save the selected rendition');
        assert.deepEqual(await fs.readFile(row.filename), bytes('/files/' + fixture.selected));
      }
    }
    const panel=await context.newPage();
    await panel.goto(worker.url().split('/').slice(0,3).join('/')+'/sidepanel.html');
    const answer = await panel.evaluate(record => chrome.runtime.sendMessage({ type: 'mfgx:download', record, saveAs: false }), downloadRecord);
    assert.equal(answer.ok, true, answer.error);
    assert.match(answer.filename, /\.flac$/i);
    let saved;
    for (let attempt = 0; attempt < 100 && !saved; attempt++) {
      [saved] = await panel.evaluate(id => chrome.downloads.search({ id, state: 'complete' }), answer.downloadId);
      if (!saved) await new Promise(resolve => setTimeout(resolve, 40));
    }
    assert.ok(saved, 'opaque audio save must finish');
    assert.deepEqual(await fs.readFile(saved.filename), silence);
    const rejected = await panel.evaluate(record => chrome.runtime.sendMessage({ type: 'mfgx:download', record, saveAs: false }), playlistRecord);
    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /HLS playlist/i);
    assert.equal(playlistRequests, 0, 'playlist must not be downloaded as a complete direct file');
    await page.bringToFront();
    await panel.getByText(/deep scan complete/).waitFor();
    const preview=panel.locator('.media-card').filter({has:panel.getByText('landscape.svg',{exact:true})});
    assert.equal(await preview.count(),0,'linked preview must be absent from default Best content');
    await panel.locator('[data-quick=all]').click();
    await preview.locator('.meta-chip[title="PREVIEW / DERIVATIVE"]').waitFor();
    const checkbox=preview.locator('input[data-select]');
    assert.equal(await checkbox.isChecked(),false);
    await preview.locator('label.card-check').click();
    assert.equal(await checkbox.isChecked(),true,'All still permits selecting a linked rendition');
    await panel.locator('[data-quick=smart]').click();
    await panel.getByLabel('Type',{exact:true}).selectOption('subtitle');
    const cap=panel.locator('.media-card').filter({hasText:'English (CC)'});
    await panel.waitForFunction(()=>document.querySelectorAll('.media-card').length===3);
    await cap.waitFor();
    assert.equal(await panel.locator('.media-card').count(),3);
    assert.equal(await cap.locator('input[data-select]').isChecked(),false);
    assert.equal(await cap.getByRole('button',{name:'View',exact:true}).count(),0);
    assert.deepEqual(captionRequests,[],'opening the gallery and choosing captions must not request them');
    await cap.getByRole('button',{name:'Download',exact:true}).click();
    const captionUrl=origin+'/files/english.vtt?revision=1';
    let savedCaption;
    for(let i=0;i<150&&!savedCaption;i++){
      [savedCaption]=await panel.evaluate(url=>chrome.downloads.search({url,state:'complete'}),captionUrl);
      if(!savedCaption)await new Promise(resolve=>setTimeout(resolve,40));
    }
    assert.ok(savedCaption,'explicit caption save must finish');
    assert.equal(path.dirname(savedCaption.filename),path.join(temp,'downloads'));
    assert.deepEqual(await fs.readFile(savedCaption.filename),caption);
    assert.deepEqual(captionRequests,[['GET','/files/english.vtt?revision=1']]);
    await panel.locator('#clearSelection').click();
    await cap.locator('label.card-check').click();
    const beforeZip=await panel.evaluate(async()=>(await chrome.downloads.search({})).map(row=>row.id));
    await panel.locator('#zipSelected').click();
    let savedZip;
    for(let i=0;i<150&&!savedZip;i++){
      savedZip=await panel.evaluate(async ids=>(await chrome.downloads.search({state:'complete'}))
        .find(row=>!ids.includes(row.id)&&row.url.startsWith('blob:')),beforeZip);
      if(!savedZip)await new Promise(resolve=>setTimeout(resolve,40));
    }
    assert.ok(savedZip,'selected captions must also be exportable without a media conversion');
    assert.equal(path.dirname(savedZip.filename),path.join(temp,'downloads'));
    const zip=await fs.readFile(savedZip.filename);
    const end=zip.lastIndexOf(Buffer.from([0x50,0x4b,0x05,0x06]));
    assert.ok(end>=0&&zip.readUInt16LE(end+10)===1);
    const central=zip.readUInt32LE(end+16), local=zip.readUInt32LE(central+42);
    const nameLength=zip.readUInt16LE(local+26), method=zip.readUInt16LE(central+10);
    assert.match(zip.subarray(local+30,local+30+nameLength).toString(),/english\.vtt$/i);
    const start=local+30+nameLength+zip.readUInt16LE(local+28);
    const entry=zip.subarray(start,start+zip.readUInt32LE(central+20));
    assert.ok(method===0||method===8);
    assert.deepEqual(method===0?entry:zlib.inflateRawSync(entry),caption);
    assert.deepEqual(captionRequests,[['GET','/files/english.vtt?revision=1'],['GET','/files/english.vtt?revision=1']]);
    console.log('Caption sidecars: exact WebVTT bytes, language labels, no preselection, no fetch during discovery, only the explicit track saved.');
    console.log('Embedded caption discovery: same-origin inline frame found during deep scan; opaque sandbox ignored and nothing fetched.');
    console.log(JSON.stringify({ desktopPixels: 1800, mobilePixels: 3500, activeCropOnly: true, sameBytes: true, explicitOriginalBeatsPreview: true, linkedPreviewDoesNotDowngrade: true, separateFullLinkStillWorks: true, previewNotDefaultSelected: true, manualPreviewChoiceWorks: true, sharedThumbnailDoesNotPromoteAlternateCrop: true, typedStructuredUrlsOnly:true, opaqueFlacByteIdentical:true, opaqueHlsNotDirectFile:true }));
  } finally {
    await context?.close();
    server.close();
    await fs.rm(temp, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });

