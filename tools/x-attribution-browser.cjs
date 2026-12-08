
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
 const feed={
   first:post([makeVideo('120001','640x360',{},'preview',6000000),makeVideo('120002','1280x720',{source_status_id_str:shared})],'ClipOwner'),
   better:post([makeVideo('120001','1280x720')]),
   measured:post([makeVideo('120001','1280x720',{},'measured',2200000)])
 };
 let context;
 try{
  context=await chromium.launchPersistentContext(path.join(temp,'profile'),{
   channel:'chromium',headless:true,executablePath:process.env.CHROMIUM||undefined,
   ignoreDefaultArgs:['--disable-extensions'],acceptDownloads:false,
   args:['--disable-extensions-except='+extension,'--load-extension='+extension]
  });
  await context.route('**/*',route=>{
   const url=route.request().url();
   if(url===home) return route.fulfill({contentType:'text/html',body:
    '<title>Creator fixture</title><main><article><a href="https://other.example/NotOwner/status/111112222"><time>Unrelated</time></a><div data-testid="User-Name"><a href="/ClipOwner/status/'+own+'"><time>Own post</time></a></div></article></main>'});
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
  await page.evaluate(async()=>await (await fetch('/i/api/graphql/fixture/first')).json());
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
  console.log(JSON.stringify({knownAuthorSurvived:true,repostNotAssigned:true,bestRenditionUpdated:true,retainedAllThreeRenditions:true,bitrateStaysWithItsOwnFile:true}));
 }finally{
  await context?.close();
  await fs.rm(temp,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});

