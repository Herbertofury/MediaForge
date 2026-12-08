
'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs/promises'), path=require('node:path');
const {chromium}=require('playwright');

(async()=>{
 const root=path.resolve(__dirname,'..');
 const launch=process.env.CHROMIUM?{executablePath:process.env.CHROMIUM}:{channel:'chromium'};
 const browser=await chromium.launch({...launch,headless:true});
 try{
  const panel=await browser.newPage({viewport:{width:350,height:640}});
  const origin='https://mediaforge-panel.test', home='https://x.com/ClipOwner/media';
  const make=(asset,thread,extra={})=>({type:'video',url:'https://video.twimg.com/ext_tw_video/'+asset+'/pu/vid/1920x1080/test.mp4',
    tweetId:thread, xAuthor:'ClipOwner',handle:'ClipOwner',xObservedPost:{id:thread,author:'ClipOwner'},
    source:'x-api-fast',xPostMedia:true,contentPriority:1500,width:1920,height:1080,...extra});
  const own=make('100001','123456789');
  const foreign=make('100002','987654321',{xForeignPostId:'987654322'});
  const uncertain=make('100003','555555551',{xObservedPost:null});
  const other=make('100004','555555552',{xAuthor:'Other',xObservedPost:{id:'555555552',author:'Other'}});
  const allowed=new Set(['/sidepanel.html','/sidepanel.css','/sidepanel.js','/src/media-classifier.js','/src/x-media.js']);
  await panel.route('**/*',async r=>{
   const url=new URL(r.request().url());
   if(url.origin!==origin || !allowed.has(url.pathname))return r.abort();
   const ext=path.extname(url.pathname);
   return r.fulfill({contentType:ext==='.js'?'text/javascript':ext==='.css'?'text/css':'text/html',
     body:await fs.readFile(path.join(root,url.pathname.slice(1)))});
  });
  await panel.addInitScript(({home,own,foreign,uncertain,other})=>{
   window.fixtureTab={id:77,url:home,title:'Creator fixture'};
   window.fixtureRecords=[own,foreign,uncertain,other];
   window.fixtureBatches=[];
   const event={addListener(){}};
   const snap=()=>({ok:true,page:{url:home,title:'Creator fixture',hostname:'x.com',isX:true,provider:'x'},records:window.fixtureRecords,frameCount:1});
   Object.defineProperty(window,'chrome',{value:{
    tabs:{query:async()=>[{...window.fixtureTab}],sendMessage(_id,_msg,_options,cb){cb(snap());},onActivated:event,onUpdated:event},
    runtime:{onMessage:event,sendMessage(message,cb){
     if(message.type==='mfgx:getSettings')return cb({ok:true,settings:{autoProbeSizes:false}});
     if(message.type==='mfgx:scanTab')return cb(snap());
     if(message.type==='mfgx:trackSelectionBatch'){
      window.fixtureBatches.push(message.records);
      return cb({ok:true,receipt:{phase:'tracking',items:message.records.map(r=>({id:1,name:'test.mp4',state:'pending'}))}});
     }
     cb({ok:true,receipt:null});
    }},
    storage:{onChanged:event,local:{get:async()=>({}),set:async()=>{}}}
   }});
  },{home,own,foreign,uncertain,other});
  await panel.goto(origin+'/sidepanel.html');
  await panel.waitForFunction(()=>document.querySelector('#selectionStats').textContent.includes('4 shown'));
  const creator=panel.getByRole('button',{name:/@clipowner videos/});
  await creator.click();
  await panel.waitForFunction(()=>document.querySelector('#selectionStats').textContent.includes('0 selected')&&document.querySelector('#selectionStats').textContent.includes('1 shown'));
  assert.equal(await creator.getAttribute('aria-pressed'),'true');
  await panel.getByRole('button',{name:'Select visible',exact:true}).click();
  await panel.waitForFunction(()=>document.querySelector('#selectionStats').textContent.includes('1 selected'));
  await panel.locator('#downloadSelected').click();
  await panel.waitForFunction(()=>window.fixtureBatches.length===1);
  assert.deepEqual(await panel.evaluate(()=>window.fixtureBatches[0].map(r=>r.url)),[own.url]);
  await panel.evaluate(()=>{window.fixtureTab.url='https://x.com/SomeoneElse/media';});
  await panel.locator('#downloadSelected').click();
  await panel.getByText('CREATOR PAGE CHANGED',{exact:true}).waitFor();
  assert.equal(await panel.evaluate(()=>window.fixtureBatches.length),1);
  await panel.getByRole('button',{name:/^All \d+$/}).click();
  await panel.waitForFunction(()=>document.querySelector('#selectionStats').textContent.includes('4 shown'));
  console.log(JSON.stringify({reviewedOne:true,clearedPriorSelections:true,blockedStaleAccount:true,otherMediaStillAvailable:true}));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
