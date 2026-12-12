
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {chromium}=require('playwright');

(async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mfgx-x-attribution-'));
 const extension=process.env.MFGX_EXTENSION_DIR || path.resolve(__dirname,'..');
 const home='https://x.com/ClipOwner/media';
 const own='123456789', shared='987654321';
 const makeVideo=(id,size,extra={},filename='test',bitrate)=>({type:'video',media_key:'7_'+id,...extra,
   video_info:{variants:[{content_type:'video/mp4',url:'https://video.twimg.com/ext_tw_video/'+id+'/pu/vid/'+size+'/'+filename+'.mp4',bitrate}]}});
 const post=(items,user)=>({rest_id:own,...(user?{user:{screen_name:user}}:{}),
   legacy:{id_str:own,extended_entities:{media:items}}});
 const photo = (key, id, size) => ({type:'photo',media_key:'3_'+id,media_url_https:'https://pbs.twimg.com/media/'+key+'?format=png&name=small',original_info:size});
 const photoSrc = key => 'https://pbs.twimg.com/media/'+key+'?format=png&name=small';
 const avatar = 'https://pbs.twimg.com/profile_images/120009/SecondPhoto.png';
 const feed={
   photos:post([photo('FirstPhoto','400001',{width:2400,height:1200}),photo('SecondPhoto','400002',{})],'ClipOwner'),
   first:post([makeVideo('120001','640x360',{},'preview',6000000),makeVideo('120002','1280x720',{source_status_id_str:shared})],'ClipOwner'),
   better:post([makeVideo('120001','1280x720')]),
   measured:post([makeVideo('120001','1280x720',{},'measured',2200000)])
 };
 // Deliberately stale attachment dimensions must not let a 640x360 MP4
 // outrank a larger rendition of the very same media object.
 Object.assign(feed.first.legacy.extended_entities.media[0].video_info.variants[0],
   {width:3840,height:2160});
 let context;
 try{
  context=await chromium.launchPersistentContext(path.join(temp,'profile'),{
   channel:'chromium',headless:true,executablePath:process.env.CHROMIUM||undefined,
   ignoreDefaultArgs:['--disable-extensions'],acceptDownloads:false,
   args:['--disable-extensions-except='+extension,'--load-extension='+extension]
  });
  await context.route('**/*',route=>{
   const url=route.request().url();
   if(url.startsWith('chrome-extension://'))return route.continue();
   if(url===home) return route.fulfill({contentType:'text/html',body:
    '<title>Creator fixture</title><main><article><a href="https://other.example/NotOwner/status/111112222"><time>Unrelated</time></a><div data-testid="User-Name"><a href="/ClipOwner/status/'+own+'"><time>Own post</time></a></div><div role="group"><button data-testid="like">Like</button></div></article></main>'});
   if(url.startsWith('https://pbs.twimg.com/'))return route.fulfill({contentType:'image/svg+xml',body:
     '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="teal"/></svg>'});
   const key=new URL(url).pathname.split('/').at(-1);
   if(url.startsWith('https://x.com/i/api/graphql/fixture/') && Object.hasOwn(feed,key))return route.fulfill({json:feed[key]});
   return route.abort();
  });
  const match=worker=>/^chrome-extension:\/\/[a-p]{32}\/src\/background\.js$/.test(worker.url());
  const worker=context.serviceWorkers().find(match)||await context.waitForEvent('serviceworker',{predicate:match,timeout:18000});
  const page=await context.newPage();
  await page.goto(home);
  // DOM readiness and extension IPC registration can complete on different
  // turns in a cold packaged browser. Exercise the actual worker once ready.
  let tab;
  for(let attempt=0;attempt<40&&tab==null;attempt++){
   tab=await worker.evaluate(async url=>chrome.tabs?.query?(await chrome.tabs.query({url}))[0]?.id:undefined,home);
   if(tab==null)await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.ok(Number.isInteger(tab),'The extension worker can see the isolated fixture tab');
  const state=()=>worker.evaluate(async id=>await chrome.tabs.sendMessage(id,{type:'mfgx:getFastPageState'},{frameId:0}),tab);
  const check=async fn=>{
   const until=Date.now()+10000;
   while(Date.now()<until){
    const snapshot=await state();
    if(snapshot.ok && fn(snapshot.records))return snapshot.records;
    await new Promise(resolve=>setTimeout(resolve,40));
   }
   assert.fail('Expected creator metadata did not reach the isolated extension scan');
  };
  assert.equal((await state()).ok,true);
  const observation=await page.evaluate(async()=>{
   let readers=0,textCalls=0;
   const clone=Response.prototype.clone;
   Response.prototype.clone=function(){
    const copy=clone.call(this),nativeReader=copy.body.getReader.bind(copy.body),text=copy.text.bind(copy);
    copy.body.getReader=(...args)=>{readers++;return nativeReader(...args);};
    copy.text=(...args)=>{textCalls++;return text(...args);};
    return copy;
   };
   try {
    const response=await fetch('/i/api/graphql/fixture/first');
    const body=await response.json();
    return {readers,textCalls,post:body.rest_id};
   } finally {Response.prototype.clone=clone;}
  });
  assert.deepEqual(observation,{readers:1,textCalls:0,post:own},'bounded clone and unmodified page response');
  await check(items=>items.some(r=>r.xAuthor==='ClipOwner'&&r.url.includes('/640x360/')));
  await page.evaluate(async()=>await (await fetch('/i/api/graphql/fixture/better')).json());
  const rows=await check(items=>items.some(r=>r.xAuthor==='ClipOwner'&&r.url.includes('/120001/')&&r.url.includes('/1280x720/')));
  const ownRow=rows.find(r=>r.url.includes('/120001/')), sharedRow=rows.find(r=>r.url.includes('/120002/'));
  assert.equal(ownRow.handle,'ClipOwner');
  assert.equal(ownRow.tweetId,own);
  assert.deepEqual(ownRow.xObservedPost,{id:own,author:'ClipOwner'});
  assert.equal(sharedRow.xObservedPost,undefined);
  assert.equal(ownRow.contentPriority,1500,'the real post link, not the external lookalike, binds the visible article');
  assert.equal(ownRow.variants.length,2);
  assert.equal(sharedRow.xAuthor,null);
  assert.equal(sharedRow.xForeignPostId,shared);
  assert.equal(sharedRow.handle,'x');
  assert.equal(rows.some(r=>r.handle==='NotOwner'),false);
  await page.evaluate(async()=>await (await fetch('/i/api/graphql/fixture/measured')).json());
  const final=await check(items=>items.some(r=>r.xAuthor==='ClipOwner'&&r.url.endsWith('/1280x720/measured.mp4')));
  const selected=final.find(r=>r.url.endsWith('/1280x720/measured.mp4'));
  assert.equal(selected.variants.length,3);
  assert.equal(selected.variants[0].bitrate,2200000);
  assert.equal(selected.variants.find(v=>v.url.endsWith('/1280x720/test.mp4')).bitrate,0);
  const [betterDom, foreignDom] = await page.evaluate(() => {
   const article = document.querySelector('article');
   const video = document.createElement('video');
   video.preload = 'none';
   video.src = 'https://video.twimg.com/ext_tw_video/120001/pu/vid/640x360/preview.mp4';
   const urls = ['120001/pu/vid/1920x1080/dom.mp4', '120099/pu/vid/3840x2160/foreign.mp4']
      .map(path => 'https://video.twimg.com/ext_tw_video/'+path);
   for (const url of urls) {
    const source = document.createElement('source');
    source.src = url; source.type = 'video/mp4'; video.append(source);
   }
   article.append(video);
   return urls;
  });
  const merged = await check(items=>items.some(r=>r.url===betterDom && r.xObservedPost?.id===own));
  const chosen = merged.find(r=>r.url===betterDom && r.xObservedPost?.id===own);
  assert.deepEqual([chosen.width, chosen.height, chosen.bitrate], [1920, 1080, 0]);
  assert.deepEqual(chosen.xObservedPost, { id: own, author: 'ClipOwner' });
  assert.equal(chosen.variants.length, 4);
  assert.equal(chosen.variants.some(v=>v.url===foreignDom), false);
  assert.equal(merged.some(r=>r.url!==betterDom && r.xObservedPost?.id===own && r.url.includes('/120001/')), false);
  const deep = await worker.evaluate(async id=>chrome.tabs.sendMessage(id,{type:'mfgx:getPageState',force:true},{frameId:0}),tab);
  assert.ok(deep.records.some(r=>r.url===betterDom && r.xObservedPost?.id===own));
  assert.ok(deep.records.some(r=>r.url===foreignDom && !r.xObservedPost), 'unrelated media stays discoverable, without inheriting creator attribution');
  const panel = await context.newPage();
  await panel.goto(worker.url().split('/').slice(0,3).join('/')+'/sidepanel.html');
  await page.bringToFront();
  const creatorButton = panel.getByRole('button',{name:/@clipowner videos/});
  await creatorButton.click({timeout:10000});
  // The best rendition can already be visible before the click. Wait for
  // the sidebar's next render, not merely for that pre-existing card.
  await panel.waitForFunction(() => /\b1 shown\b/.test(document.querySelector('#selectionStats')?.textContent||''),
    null,{timeout:10000,polling:30});
  assert.equal(await creatorButton.getAttribute('aria-pressed'), 'true');
  const card = panel.locator('.media-card').filter({has:panel.getByText('dom.mp4',{exact:true})});
  await card.waitFor({timeout:10000});
  assert.equal(await panel.locator('.media-card').count(), 1, 'creator scope exposes only the best observed owned attachment');
  assert.ok((await card.innerText()).includes('1920x1080'));
  await worker.evaluate(()=>{
   globalThis.selectedDownloadUrls=[];
   chrome.downloads.download=async options=>{globalThis.selectedDownloadUrls.push(options.url);return 42;};
  });
  await card.getByRole('button',{name:'Download',exact:true}).click();
  for(let i=0;i<75&&!await worker.evaluate(()=>globalThis.selectedDownloadUrls.length);i++)
   await new Promise(resolve=>setTimeout(resolve,40));
  assert.deepEqual(await worker.evaluate(()=>globalThis.selectedDownloadUrls),[betterDom]);
  await page.evaluate(async()=>await (await fetch('/i/api/graphql/fixture/photos')).json());
  await check(rows=>rows.some(row=>row.url.includes('/media/SecondPhoto')));
  await page.evaluate(({avatar,second,third})=>{
   const article=document.querySelector('article');
   for(const [id,src] of Object.entries({avatar,second,third})){
    const img=document.createElement('img');
    img.id=id; img.src=src; img.width=160; img.height=90; img.style.display="block";
    article.append(img);
   }
  },{avatar,second:photoSrc('SecondPhoto'),third:photoSrc('ThirdPhoto')});
  await page.waitForFunction(()=>[...document.querySelectorAll('article img')].every(img=>img.naturalWidth===160));
  const original=src=>src.replace('name=small','name=orig');
  const expected=[betterDom,original(photoSrc('SecondPhoto')),avatar,original(photoSrc('ThirdPhoto'))];
  for(const [index,id] of ['second','avatar','third'].entries()){
   await page.locator('#'+id).hover();
   const toolbar=page.getByRole('button',{name:'Download best/original',exact:true});
   // The pointer event schedules the toolbar for the new image. Wait on its
   // position, not the previous image's already-visible download button.
   const image=await page.locator('#'+id).boundingBox();
   await page.waitForFunction(y=>Math.abs(document.querySelector('#mfgx-hoverbar')?.getBoundingClientRect().top-Math.max(8,Math.min(innerHeight-44,y+10)))<2,image.y,{timeout:8000});
   await toolbar.click();
   for(let n=0;n<75&&(await worker.evaluate(()=>globalThis.selectedDownloadUrls.length))<index+2;n++)
    await new Promise(resolve=>setTimeout(resolve,40));
  }
  assert.deepEqual(await worker.evaluate(()=>globalThis.selectedDownloadUrls),expected,
   'photo hover saves that attachment, not the first photo in its surrounding post');
  console.log(JSON.stringify({exactPhotoHover:true,bestRenditionRequested:true,knownAuthorSurvived:true,repostNotAssigned:true,bestRenditionUpdated:true,retainedAllThreeRenditions:true,bitrateStaysWithItsOwnFile:true,domVariantWinsForSameAsset:true,wrongAssetExcludedFromCreator:true}));

  await page.locator('.mfgx-x-slot').first().waitFor();
  await panel.evaluate(()=>{
    window.forcedFromSettings=0;
    const original=sendTab;
    sendTab=(...args)=>{
      if(args[1]?.type==='mfgx:rescan')window.forcedFromSettings++;
      return original(...args);
    };
  });
  await panel.getByRole('button',{name:'Settings',exact:true}).click();
  const settingsDialog=panel.getByRole('dialog',{name:'Settings'});
  await settingsDialog.getByLabel('GIF frame rate').selectOption('30');
  await panel.waitForFunction(()=>settings.gifFps===30);
  assert.equal(await panel.evaluate(()=>window.forcedFromSettings),0);
  assert.equal(await page.locator('.mfgx-x-slot').count(),1);
  const toggle=settingsDialog.locator('#xButtons');
  await toggle.focus();await toggle.press('Space');
  await page.locator('.mfgx-x-slot').waitFor({state:'detached'});
  await toggle.press('Space');
  await page.locator('.mfgx-x-slot').first().waitFor();
  assert.equal(await panel.evaluate(()=>window.forcedFromSettings),0);
  await panel.evaluate(()=>{probeGeneration=90;metadataProgress.hidden=false;});
  const auto=settingsDialog.locator('#autoProbeSizes');
  await auto.focus();await auto.press('Space');
  await panel.waitForFunction(()=>settings.autoProbeSizes===false&&probeGeneration===91&&metadataProgress.hidden);
  assert.equal(await panel.evaluate(()=>window.forcedFromSettings),0);
  console.log('Settings work boundary: GIF changes do not force discovery, X control toggles work, disabled auto-probes stop further work.');
 }finally{
  await context?.close();
  await fs.rm(temp,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});

