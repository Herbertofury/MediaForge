'use strict';
const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {mkdtemp,realpath,rm}=require('node:fs/promises');
const path=require('node:path');
const {tmpdir}=require('node:os');
const {chromium}=require('playwright');

(async()=>{
  const parent=await realpath(process.env.MFGX_TEMP_ROOT||tmpdir());
  const extension=await realpath(process.env.MFGX_EXTENSION_DIR||'.');
  const owned=await mkdtemp(path.join(parent,'mfgx-css-source-'));
  const seen=[];
  const styles={
    '/assets/outer.css':'@import url("./nested/inner.css");.unused{background-image:url("./photo.svg");filter:url("#local-filter")}',
    '/assets/nested/inner.css':'.unused{background-image:url("../original.webp")}',
  };
  const server=createServer((req,res)=>{
    seen.push(req.url);
    if(req.url==='/page/current'){
      return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(
        '<!doctype html><base href="/alternate/"><link rel="icon" href="data:,">'+
        '<link rel="stylesheet" href="/assets/outer.css"><style>.unused{background-image:url("embedded.svg");filter:url("#local-filter")}</style>'+
        '<div style="--image: url(&quot;declared-inline.svg&quot;)"></div>'+
        '<div style="display:none; background-image:IMAGE-SET(&quot;detail-1x.webp&quot; 1x, &quot;detail-3x.webp&quot; 3x)"></div>'+
        '<div style="display:none; background-image:-webkit-image-set(&quot;legacy-2x.webp&quot; 2x)"></div>'+
        '<div style="display:none; --not-an-image-set: image-set(&quot;untyped-custom.webp&quot; 2x); background-image:image-set(url(&quot;invalid.webp&quot;) nonsense)"></div>'+
        '<video preload="none" src="/existing-video.mp4"></video>');
    }
    if(styles[req.url])return res.writeHead(200,{'Content-Type':'text/css'}).end(styles[req.url]);
    return res.writeHead(404).end();
  });
  let context;
  try{
    await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    const source=origin+'/page/current';
    context=await chromium.launchPersistentContext(path.join(owned,'profile'),{headless:true,
      ...(process.env.CHROMIUM?{executablePath:process.env.CHROMIUM}:{channel:'chromium'}),
      args:['--disable-extensions-except='+extension,'--load-extension='+extension]});
    const worker=context.serviceWorkers().find(w=>w.url().endsWith('/src/background.js'))||
      await context.waitForEvent('serviceworker',{predicate:w=>w.url().endsWith('/src/background.js'),timeout:15000});
    const page=await context.newPage();
    await page.goto(source,{waitUntil:'load'});
    assert.ok(await page.evaluate(()=>Array.from(document.styleSheets).some(s=>s.href?.endsWith('outer.css')&&s.cssRules[0].styleSheet?.cssRules.length)));
    const found=await worker.evaluate(async source=>{
      const [tab]=await chrome.tabs.query({url:source});
      const result=await chrome.tabs.sendMessage(tab.id,{type:'mfgx:getPageState',force:true},{frameId:0});
      if(!result?.ok)throw Error(result?.error||'No snapshot');
      return result.records.map(r=>[new URL(r.url).pathname,r.source]).sort((a,b)=>a[0].localeCompare(b[0]));
    },source);
    assert.deepEqual(found,[
      ['/alternate/declared-inline.svg','inline-css'],['/alternate/detail-1x.webp','inline-css'],
      ['/alternate/detail-3x.webp','inline-css'],['/alternate/embedded.svg','stylesheet'],
      ['/alternate/legacy-2x.webp','inline-css'],
      ['/assets/original.webp','stylesheet'],['/assets/photo.svg','stylesheet'],['/existing-video.mp4','video'],
    ]);
    assert.deepEqual(seen.sort(),['/assets/nested/inner.css','/assets/outer.css','/page/current']);
    console.log('CSS discovery: CSS originals and inline image-set alternatives plus the unchanged video; no assets fetched or fragment/import files shown.');
  }finally{
    await context?.close();
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    assert.equal(path.dirname(await realpath(owned)),parent);
    await rm(owned,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
