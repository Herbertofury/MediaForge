'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {tmpdir}=require('node:os');
const {chromium}=require('playwright');
const root=process.env.MFGX_TEMP_ROOT||process.env.RUNNER_TEMP||tmpdir();
const extension=process.env.MFGX_EXTENSION_DIR||path.resolve(__dirname,'..');
const bare=process.argv.includes('--bare');
const origin='https://x.com';
const url=origin+'/Fixture/media';
const HTML='<!doctype html><link rel="icon" href="data:,"><title>Mutation check</title><label>Search <input id="input"></label><main><div id="feed"></div></main>';
(async()=>{
 const profile=await fs.mkdtemp(path.join(root,'x-churn-'));
 let browser;
 try{
  browser=await chromium.launchPersistentContext(profile,{executablePath:process.env.CHROMIUM,channel:'chromium',headless:true,
   ignoreDefaultArgs:['--disable-extensions'],args:bare?[]:['--disable-extensions-except='+extension,'--load-extension='+extension]});
  await browser.route('**/*',route=>{
    const requested=route.request().url();
    if(requested.startsWith('chrome-extension:'))return route.continue();
    if(requested===url)return route.fulfill({contentType:'text/html',body:HTML});
    return route.abort();
  });
  if(!bare){
   const worker=browser.serviceWorkers().find(w=>w.url().endsWith('/src/background.js'))||await browser.waitForEvent('serviceworker',{predicate:w=>w.url().endsWith('/src/background.js')});
   assert.ok(worker.url().startsWith('chrome-extension:'));
  }
  const page=await browser.newPage();
  const samples=[];
  for(let run=0;run<9;run++){
   await page.goto(url,{waitUntil:'load'});
   await page.locator('#input').focus();
   const rows=await page.evaluate(async ({count,large})=>{
    const feed=document.querySelector('#feed');
    const a=document.createElement('div');
    const start=performance.now();
    feed.append(a);
    for(let k=0;k<count;k++){
      const card=document.createElement('article');
      a.append(card);
      const user=document.createElement('div');
      user.setAttribute('data-testid','User-Name');
      user.innerHTML='<a href="/Fixture/status/'+(900010000+k)+'"><time>Post '+k+'</time></a>';
      card.append(user);
      const body=document.createElement('div');
      card.append(body);
      for(let j=0;j<12;j++){
        const label=document.createElement('span');label.textContent='Visible caption '+k+':'+j;body.append(label);
      }
      const player=document.createElement('video');player.preload='none';
      player.src='https://video.twimg.com/ext_tw_video/'+(600001+k)+'/pu/vid/1280x720/main.mp4';body.append(player);
      const buttons=document.createElement('div');buttons.setAttribute('role','group');
      buttons.innerHTML='<button data-testid="like">Like</button>';card.append(buttons);
    }
    if(large)for(let k=0;k<2200;k++)feed.append(document.createElement('i'));
    const inserted=performance.now();
    await Promise.resolve();
    const afterMicro=performance.now();
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    return {observer:Number((afterMicro-inserted).toFixed(2)),frame:Number((performance.now()-start).toFixed(2)),cards:a.querySelectorAll('article').length};
   },{count:72,large:run%2===0});
   await page.keyboard.type('x');
   assert.equal(await page.locator('#input').inputValue(),'x');
   assert.equal(rows.cards,72);
   if(!bare){
     const slots=page.locator('#feed .mfgx-x-slot');
     await slots.first().waitFor({timeout:8000});
     assert.equal(await slots.count(),72);
     assert.deepEqual(await page.locator('#feed article').evaluateAll(cards=>cards.map((a,i)=>{
        const bar=a.querySelector('[role=group]');
        return bar.querySelectorAll('.mfgx-x-slot').length===1&&bar.querySelector('button[data-testid=like]')?.textContent==='Like'&&a.querySelector('time').textContent==='Post '+i;
     })),Array(72).fill(true));
   }
   if(run) samples.push({...rows,large:run%2===0});
  }
  console.log(JSON.stringify({bare,browser:await page.evaluate(()=>navigator.userAgent),samples}));
 }finally{
  await browser?.close();
  assert.equal(path.dirname(await fs.realpath(profile)),await fs.realpath(root));
  await fs.rm(profile,{recursive:true,force:true,maxRetries:3});
 }
})().catch(e=>{console.error(e);process.exitCode=1});
