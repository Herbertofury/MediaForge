'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'), path=require('node:path'), os=require('node:os');
const {createHash}=require('node:crypto');
const {chromium}=require('playwright');
const live=process.env.MFGX_MET_LIVE==='1';
const root='https://www.metmuseum.org/art/collection/search/';
const pageUrl=root+'56353';
const image='https://images.metmuseum.org/CRDImages/as/original/DP141067.jpg';
const api='https://collectionapi.metmuseum.org/public/collection/v1/objects/';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

(async()=>{
 const parent=await fs.realpath(process.env.MFGX_TEMP_ROOT||os.tmpdir());
 const temp=await fs.mkdtemp(path.join(parent,'mfgx-met-original-'));
 const extension=process.env.MFGX_EXTENSION_DIR||path.resolve(__dirname,'..');
 let context;
 try{
  context=await chromium.launchPersistentContext(path.join(temp,'profile'),{
   channel:'chromium',headless:true,executablePath:process.env.CHROMIUM||undefined,
   ignoreDefaultArgs:['--disable-extensions'],acceptDownloads:true,downloadsPath:path.join(temp,'downloads'),
   args:['--disable-extensions-except='+extension,'--load-extension='+extension]
  });
  // Use a synthetic object page, even in the optional live leg. The only
  // live requests are the separately documented public API and CC0 JPEG.
  await context.route(root+'*',r=>r.fulfill({contentType:'text/html',
   body:'<title>Met fixture '+new URL(r.request().url()).pathname.split('/').at(-1)+'</title><main>Original image fixture</main>'}));
  const worker=context.serviceWorkers().find(w=>w.url().endsWith('/src/background.js'))||
   await context.waitForEvent('serviceworker',{predicate:w=>w.url().endsWith('/src/background.js'),timeout:16000});
  const page=await context.newPage();
  await page.goto(pageUrl);
  const panel=await context.newPage();
  await panel.goto(worker.url().split('/').slice(0,3).join('/')+'/sidepanel.html');
  await page.bringToFront();
  const button=panel.getByRole('button',{name:'Download Met original'});
  await button.waitFor({timeout:12000});
  await worker.evaluate(({api,root,image,live})=>{
   const fetchOriginal=fetch.bind(globalThis);
   globalThis.metRequests=[];
   globalThis.metDownloads=[];
   globalThis.metDelay=false;
   globalThis.metStatus=200;
   globalThis.fetch=async(url,options)=>{
    if(!String(url).startsWith(api))return fetchOriginal(url,options);
    globalThis.metRequests.push({url,credentials:options.credentials,redirect:options.redirect});
    if(live)return fetchOriginal(url,options);
    if(globalThis.metStatus!==200)return new Response('{}',{status:globalThis.metStatus,headers:{'Content-Type':'application/json'}});
    if(globalThis.metDelay) await new Promise(resolve=>{globalThis.releaseMet=resolve;});
    const id=Number(String(url).slice(api.length));
    return new Response(JSON.stringify({objectID:id,objectURL:root+id,title:'Met fixture',
     isPublicDomain:id===56353,primaryImage:image}),{headers:{'Content-Type':'application/json'}});
   };
   if(!live)chrome.downloads.download=async options=>{globalThis.metDownloads.push(options);return 42;};
  },{api,root,image,live});
  assert.deepEqual(await worker.evaluate(()=>globalThis.metRequests),[]);
  await button.click();
  await panel.getByText(/Original download requested/).waitFor({timeout:12000});
  assert.deepEqual(await worker.evaluate(()=>globalThis.metRequests),[{url:api+'56353',credentials:'omit',redirect:'error'}]);
  if(live){
   let item;
   for(let i=0;i<100&&!item;i++){[item]=await worker.evaluate(url=>chrome.downloads.search({url,state:'complete'}),image);if(!item)await pause(100);}
   assert.ok(item,'public-domain original must finish downloading');
   const reference=await fetch(image,{redirect:'error'});
   assert.equal(reference.headers.get('content-type'),'image/jpeg');
   const actual=await fs.readFile(item.filename);
   assert.deepEqual(actual,Buffer.from(await reference.arrayBuffer()));
   console.log(JSON.stringify({publicMetOriginal:true,bytes:actual.length,sha256:createHash('sha256').update(actual).digest('hex')}));
  }else{
   assert.equal(await worker.evaluate(()=>globalThis.metDownloads[0]?.url),image);
   await worker.evaluate(()=>{globalThis.metStatus=429;});
   await button.click();
   await panel.getByText(/HTTP 429.*Nothing was downloaded.*Try again later/).waitFor();
   assert.equal(await worker.evaluate(()=>globalThis.metDownloads.length),1);
   assert.equal(await worker.evaluate(()=>globalThis.metRequests.length),2,'rate refusal must not retry itself');
   await worker.evaluate(()=>{globalThis.metStatus=403;});
   await button.click();
   await panel.getByText(/refused access \(HTTP 403\).*Nothing was downloaded/).waitFor();
   assert.equal(await worker.evaluate(()=>globalThis.metDownloads.length),1);
   await worker.evaluate(()=>{globalThis.metStatus=200;});
   await page.goto(root+'56354');
   await panel.getByText('Met fixture 56354',{exact:true}).waitFor();
   await button.click();
   await panel.getByText(/did not provide a verified public-domain original/).waitFor();
   assert.equal(await worker.evaluate(()=>globalThis.metDownloads.length),1);
   await page.goto(pageUrl);
   await panel.getByText('Met fixture 56353',{exact:true}).waitFor();
   await worker.evaluate(()=>{globalThis.metDelay=true;});
   await button.click();
   for(let i=0;i<80&&!await worker.evaluate(()=>Boolean(globalThis.releaseMet));i++)await pause(25);
   assert.ok(await worker.evaluate(()=>Boolean(globalThis.releaseMet)),'The delayed catalog request reached the worker');
   await page.goto(root+'56355');
   await worker.evaluate(()=>globalThis.releaseMet());
   await panel.waitForFunction(() => !document.querySelector('#metOriginalDownload').disabled);
   assert.equal(await worker.evaluate(()=>globalThis.metDownloads.length),1,'a stale tab must not start any download');
   console.log(JSON.stringify({explicitOnly:true,primaryNotThumbnail:true,deniedNoDownload:true,staleTabNoDownload:true,
     catalogErrorsVisible:true,rateLimitDidNotRetry:true}));
  }
 }finally{
  await context?.close();
  assert.equal(path.dirname(await fs.realpath(temp)),parent);
  await fs.rm(temp,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
