'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {chromium}=require('playwright');

(async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mfgx-tiktok-'));
 const extension=process.env.MFGX_EXTENSION_DIR || path.resolve(__dirname,'..');
 const origin='https://www.tiktok.com';
 const video=origin+'/@fixture/video/6718335390845095173', photo=origin+'/@fixture/photo/6718335390845095174';
 const cdn='https://media.tiktokcdn.com/';
 const main=(url,markup)=>'<section id="media-card-1"><a href="'+url+'">Post link</a>'+markup+'</section>';
 const other=main(origin+'/@other/video/9999999999999999999','<a download href="'+cdn+'different-post.mp4">Other post download</a>');
 const preview='<video src="'+cdn+'playback-preview.mp4" preload="none"></video>';
 const exposed='<a download href="'+cdn+'declared-file.mp4?sig=unchanged">Save</a>';
 const ambiguous=main(video,'<a href="'+origin+'/@other/video/9999999999999999999'+'">Another post</a>'+
  '<a download href="'+cdn+'ambiguous.mp4">Ambiguous save</a>');
 const overBudget=main(video,'<a href="/generic">Generic</a>'.repeat(32)+
  '<a href="'+origin+'/@other/video/9999999999999999999'+'">Late other post</a>'+
  '<a download href="'+cdn+'over-budget.mp4">Unreviewed save</a>');
 let context;
 try {
  context=await chromium.launchPersistentContext(path.join(temp,'profile'),{
   channel:'chromium',headless:true,executablePath:process.env.CHROMIUM||undefined,
   ignoreDefaultArgs:['--disable-extensions'],args:['--disable-extensions-except='+extension,'--load-extension='+extension]
  });
  await context.route('**/*',route=>{
   const u=route.request().url();
   if(u.startsWith('chrome-extension://'))return route.continue();
   if(u===video+'?case=allowed')return route.fulfill({contentType:'text/html',body:'<title>Fixture</title>'+other+main(video,
    preview+exposed+'<a hidden download href="'+cdn+'hidden.mp4">Unavailable</a><a download href="https://tiktokcdn.com.evil.invalid/not.mp4">Not TikTok</a>')});
   if(u===video+'?case=repeated')return route.fulfill({contentType:'text/html',body:'<title>Fixture</title>'+
     ambiguous+overBudget+main(video,preview)+main(video,exposed)+main(video,exposed)});
   if(u===video+'?case=blocked')return route.fulfill({contentType:'text/html',body:'<title>Fixture</title>'+other+main(video,preview)});
   if(u===photo)return route.fulfill({contentType:'text/html',body:'<title>Fixture</title>'+other+main(photo,
    '<a download href="'+cdn+'one.jpg">Slide one</a><a download href="'+cdn+'two.webp">Slide two</a><a href="'+cdn+'preview.jpg">Preview</a>')});
   return route.abort();
  });
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:18000});
  const page=await context.newPage();
  for(const [url,expected,canonical] of [
   [video+'?case=allowed',[cdn+'declared-file.mp4?sig=unchanged'],video],
   [video+'?case=repeated',[cdn+'declared-file.mp4?sig=unchanged'],video],
   [video+'?case=blocked',[],video],
   [photo,[cdn+'one.jpg',cdn+'two.webp'],photo]
  ]){
   await page.goto(url);
   for(const type of ['mfgx:getFastPageState','mfgx:getPageState']){
    const state=await worker.evaluate(async ({url,type})=>{
     const [tab]=await chrome.tabs.query({url});
     return chrome.tabs.sendMessage(tab.id,{type,force:true},{frameId:0});
    },{url,type});
    assert.ok(state.ok,state.error);
    assert.deepEqual(state.records.filter(x=>!x.nonDownloadable).map(x=>x.url),expected);
    const pageRecord=state.records.find(x=>x.nonDownloadable);
    assert.equal(pageRecord.url,canonical);
    assert.ok(state.records.every(x=>x.original===false),'Never promote a direct link to uploader original without proof');
    assert.ok(state.records.every(x=>!x.url.includes('playback-preview')&&!x.url.includes('different-post')));
   }
  }
  console.log(JSON.stringify({tiktokExplicitSaveOnly:true,unrelatedPostExcluded:true,stableSlideOrder:true,previewIsNotFile:true,unmodifiedSignedUrl:true,repeatedPostCards:true,ambiguousCardsExcluded:true}));
 }finally{
  await context?.close();
  await fs.rm(temp,{recursive:true,force:true});
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
