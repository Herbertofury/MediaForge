'use strict';
// Opt-in acceptance benchmark. Always install a local/disposable Chromium profile.
// Page timings start after navigation, not browser launch. Heap is the sidebar's
// JS heap, not whole-browser RSS. Timings are evidence, not pass/fail budgets.
const assert=require('node:assert/strict'), fs=require('node:fs/promises'),http=require('node:http'),
 path=require('node:path'),os=require('node:os');
const {chromium}=require('playwright');
const {gzipSync}=require('node:zlib');
const COUNT=20000, ITERATIONS=5;
const thumbnail='<svg xmlns="http://www.w3.org/2000/svg" width="512" height="288"><rect width="512" height="288" fill="#5163a4"/></svg>';
const light=('<div class="decor"><span>Fixture content</span></div>').repeat(2400);
const main='<input aria-label="Resource test input"><header><img src="/brand-logo.svg" width="20" height="20" alt="Brand logo"></header><article><img src="/feature.svg" width="512" height="288" alt="Feature"></article>';
const sub='<img src="/frame.svg" width="512" height="288" alt="Framed">';
const fixture='<title>Discovery benchmark</title><style>.art{background-image:url(/style.svg);width:200px;height:120px}</style><main>'+
 main+'<div class="art"></div><div id="host"></div><iframe src="/frame" title="Frame"></iframe>'+light+
 '</main><script>document.querySelector("#host").attachShadow({mode:"open"}).innerHTML='+
 JSON.stringify('<img src="/shadow.svg" width="512" height="288" alt="Shadow">')+'</script>';
const med=items=>[...items].sort((a,b)=>a-b)[Math.floor(items.length/2)];
const tenth=n=>Math.round(n*10)/10;

(async()=>{
 const parent=await fs.realpath(process.env.MFGX_TEMP_ROOT||os.tmpdir());
 const work=await fs.mkdtemp(path.join(parent,'mfgx-browser-scale-'));
 const extension=await fs.realpath(process.env.MFGX_EXTENSION_DIR||path.resolve(__dirname,'..'));
 const encodedBody=thumbnail.replace('</svg>','<desc>'+'Exact original body '.repeat(1250)+'</desc></svg>');
 const encoded=gzipSync(encodedBody);
 let sizeFixtureCalls=0;
 const sizeRequests=[];
 const server=http.createServer((req,res)=>{
  if(req.url==='/')return res.writeHead(200,{'Content-Type':'text/html'}).end(fixture);
  if(req.url==='/frame')return res.writeHead(200,{'Content-Type':'text/html'}).end(sub);
  if(req.url==='/exact-size.svg'){
   sizeFixtureCalls++;
   sizeRequests.push(req.headers['sec-fetch-dest']||'unspecified');
   return res.writeHead(200,{'Content-Type':'image/svg+xml','Content-Encoding':'gzip','Cache-Control':'no-store','Access-Control-Allow-Origin':'*',
     ...(sizeFixtureCalls===1?{'Timing-Allow-Origin':'*'}:{})}).end(encoded);
  }
  if(req.url==='/partial-size.svg'){
   return res.writeHead(206,{'Content-Type':'image/svg+xml','Content-Range':'bytes 0-31/25131'}).end(encodedBody.slice(0,32));
  }
  if(req.url==='/extensionless-art')return res.writeHead(200,{'Content-Type':'image/svg+xml'}).end(thumbnail);
  if(/^\/noise\.json\?n=\d+$/.test(req.url))return res.writeHead(200,{'Content-Type':'application/json'}).end('{}');
  if(req.url==='/feature.svg')return res.writeHead(200,{'Content-Type':'image/svg+xml'}).end(thumbnail.replace('</svg>','<desc>'+'Full-size fixture media '.repeat(500)+'</desc></svg>'));
  if(/\.svg(?:$|\?)/.test(req.url))return res.writeHead(200,{'Content-Type':'image/svg+xml'}).end(thumbnail);
  res.writeHead(404).end();
 });
 let context;
 try{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port;
  const downloadRoot=path.join(work,'downloads');
  const defaults=path.join(work,'profile','Default');
  await fs.mkdir(downloadRoot);
  await fs.mkdir(defaults,{recursive:true});
  await fs.writeFile(path.join(defaults,'Preferences'),JSON.stringify({
    download:{default_directory:downloadRoot,prompt_for_download:false}
  }),{flag:'wx'});
  context=await chromium.launchPersistentContext(path.join(work,'profile'),{
   channel:'chromium',headless:true,chromiumSandbox:true,acceptDownloads:true,downloadsPath:path.join(work,'downloads'),executablePath:process.env.CHROMIUM||undefined,
   ignoreDefaultArgs:['--disable-extensions'],args:['--disable-extensions-except='+extension,'--load-extension='+extension,'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost']
  });
  await context.route(/^https?:\/\//,route=>{
   const url=new URL(route.request().url());
   return url.port===String(server.address().port) && (url.hostname==='localhost'||url.hostname==='127.0.0.1') ?
     route.continue():route.abort();
  });
  const matches=w=>w.url().endsWith('/src/background.js')&&w.url().startsWith('chrome-extension://');
  const worker=context.serviceWorkers().find(matches)||await context.waitForEvent('serviceworker',{predicate:matches,timeout:18000});
  const source=await context.newPage();
  await source.goto(origin);
  await source.evaluate(async()=>{
   await Promise.all([
    fetch('/network-only.svg').then(r=>r.text()),
    ...Array.from({length:32},(_,i)=>fetch('/noise.json?n='+i).then(r=>r.json())),
    new Promise((resolve,reject)=>{const image=new Image();image.onload=()=>resolve();image.onerror=reject;image.src='/extensionless-art';})
   ]);
   assertRuns();
   function assertRuns(){
    if(performance.getEntriesByType('resource').filter(r=>r.name.includes('/noise.json?')).length!==32)
      throw Error('Noise timing observations must really have occurred');
   }
  });
  await worker.evaluate(()=>chrome.storage.local.set({autoProbeSizes:false}));
  const id=await worker.evaluate(async url=>(await chrome.tabs.query({url}))[0]?.id,origin+'/');
  assert.ok(id);
  const timingUrl='http://localhost:'+server.address().port+'/exact-size.svg';
  const timing=()=>source.evaluate(async url=>{
   await fetch(url,{mode:'cors',cache:'no-store'}).then(response=>response.arrayBuffer());
   const deadline=performance.now()+3000;
   return new Promise((resolve,reject)=>{
    const read=()=>{
     const rows=performance.getEntriesByName(url,'resource');
     if(rows.length>Number(window.__mfgxFixtureTimingCount||0)){
      window.__mfgxFixtureTimingCount=rows.length;
      const entry=rows.at(-1);
      return resolve({bytes:entry.decodedBodySize,encoded:entry.encodedBodySize,transfer:entry.transferSize});
     }
     if(performance.now()>deadline)return reject(Error('Browser did not expose a resource timing entry'));
     setTimeout(read,10);
    };
    read();
   });
  }, timingUrl);
  const observedSize=(url=timingUrl)=>worker.evaluate(async({id,url})=>{
   const state=await chrome.tabs.sendMessage(id,{type:'mfgx:getPageState',force:true},{frameId:0});
   return state.records.find(record=>record.url===url)?.sizeBytes;
  },{id,url});
  const measured=await timing();
  assert.equal(measured.bytes,Buffer.byteLength(encodedBody));
  assert.equal(measured.encoded,encoded.length);
  assert.notEqual(measured.transfer,measured.bytes);
  assert.equal(await observedSize(),measured.bytes,'size must be the exact decoded payload, not network-transfer bytes');
  const opaque=await timing();
  assert.deepEqual(opaque,{bytes:0,encoded:0,transfer:0},'later no-TAO response hides measurements');
  assert.equal(await observedSize(),measured.bytes,'a later unknown size cannot overwrite known exact bytes');
  assert.equal(sizeFixtureCalls,2,'media discovery made no extra request');
  const partialUrl=origin+'/partial-size.svg';
  const partial=await source.evaluate(async url=>{
   const response=await fetch(url,{headers:{Range:'bytes=0-31'}});
   const body=await response.arrayBuffer();
   return [response.status,body.byteLength];
  },partialUrl);
  assert.deepEqual(partial,[206,32]);
  await source.waitForFunction(url=>performance.getEntriesByName(url,'resource').some(r=>r.responseStatus===206&&r.decodedBodySize===32),partialUrl);
  assert.equal(await observedSize(partialUrl),0,'partial response is not the whole asset size');
  const panel=await context.newPage();
  await panel.goto(new URL('/sidepanel.html',worker.url()).href);
  await source.bringToFront();
  await panel.getByText(/deep scan complete/u).waitFor();
  await panel.locator('[data-quick=all]').click();
  const exactCard=panel.locator('.media-card').filter({has:panel.getByText('exact-size.svg',{exact:true})});
  await exactCard.getByRole('button',{name:'Download',exact:true}).click({timeout:6000});
  await panel.getByText(/exact-size\.svg: Saved\./u).waitFor({timeout:12000}).catch(async error=>{
    throw Error((await panel.locator('#singleDownloadStatus').textContent())+' / '+sizeFixtureCalls,{cause:error});
  });
  const entries=await panel.evaluate(url=>chrome.downloads.search({url,state:'complete'}),timingUrl);
  assert.equal(entries.length,1);
  const download=entries[0];
  const file=await fs.realpath(download.filename);
  const local=path.relative(path.join(work,'downloads'),file);
  assert.ok(local&&!path.isAbsolute(local)&&!local.startsWith('..'),'must read only the sandbox file');
  const output=await fs.readFile(file);
  assert.deepEqual(output,Buffer.from(encodedBody));
  assert.equal(sizeFixtureCalls,4,'two explicit fixture reads, one thumbnail and one native save');
  assert.equal(sizeRequests.filter(kind=>kind==='image').length,1,'separately track the visible sidebar preview');
  console.log(JSON.stringify({decodedSize:measured.bytes,partialSizeUnknown:true,opaqueRepeatKeptSize:true,
    savedBytes:output.length,sha256:require('node:crypto').createHash('sha256').update(output).digest('hex'),
    requestDestinations:sizeRequests,discoveryAddedRequests:0,nativeCompletedSaves:entries.length}));
 }finally{
  await context?.close();
  server.closeAllConnections();
  await new Promise(r=>server.close(r));
  assert.equal(path.dirname(await fs.realpath(work)),parent);
  await fs.rm(work,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
