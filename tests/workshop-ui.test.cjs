const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const test=require('node:test');
const root=path.resolve(__dirname,'..');
const ext=path.resolve(process.env.MFGX_WORKSHOP_EXTENSION || root);
const requested=process.env.MFGX_WORKSHOP_BROWSER==='1';
const screenshots=process.env.MFGX_WORKSHOP_SCREENSHOTS;
function snapshot(page,name){
  return screenshots ? page.screenshot({path:path.join(screenshots,name+'.png'),fullPage:true}) : Promise.resolve();
}

test('Workshop is a local document with no executable URL or third-party page asset',()=>{
  const html=fs.readFileSync(path.join(root,'workshop.html'),'utf8');
  assert.deepEqual([...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map(x=>x[1]),['src/browser-save.js','workshop.js']);
  assert.deepEqual([...html.matchAll(/<link[^>]+href="([^"]+)"/g)].map(x=>x[1]),['workshop.css']);
  assert.doesNotMatch(html,/<iframe|<object|<embed|<img|<video|\b(?:onload|onerror|onclick)\s*=|javascript:/i);
  assert.match(html,/rel="noopener noreferrer"/);
  assert.match(html,/Read-only preview/);
});

test('actual Chromium Workshop search, layout and read-only metadata handling', {skip: !requested}, async()=>{
  const {chromium}=require('playwright');
  const parent=fs.realpathSync(os.tmpdir());
  const temp=fs.mkdtempSync(path.join(parent,'mf-workshop-proof-'));
  let context;
  try {
    context=await chromium.launchPersistentContext(path.join(temp,'profile'),{...(process.env.CHROMIUM ? {executablePath:process.env.CHROMIUM} : {channel:'chromium'}),headless:true,viewport:{width:1440,height:1020},args:['--disable-extensions-except='+ext,'--load-extension='+ext]});
    const workers=context.serviceWorkers();
    const worker=workers[0] || await context.waitForEvent('serviceworker',{timeout:8000});
    const url='chrome-extension://'+new URL(worker.url()).host+'/workshop.html';
    const errors=[];
    const page=await context.newPage();
    page.on('pageerror',error=>errors.push(String(error)));
    const external=[];
    await page.route(/^https?:/,async route=>{external.push(route.request().url());await route.abort();});
    await page.goto(url);
    await page.getByRole('heading',{name:'Discover'}).waitFor();
    await page.getByRole('heading',{name:'Picviewer CE+'}).waitFor();
    await snapshot(page,'workshop-desktop-preview');
    await page.keyboard.press('/');
    assert.equal(await page.locator(':focus').getAttribute('id'),'catalog-search');
    await page.getByRole('searchbox').fill('hoothin rotate');
    assert.equal(await page.getByRole('heading',{name:'Picviewer CE+'}).count(),1);
    await page.getByRole('searchbox').fill('never-listed example');
    await page.getByText('No matching scripts.').waitFor();
    assert.equal(await page.getByRole('heading',{name:'Picviewer CE+'}).count(),0);
    await page.getByRole('button',{name:'Clear filters'}).click();
    assert.equal(await page.getByRole('searchbox').inputValue(),'');
    await page.locator('#picviewer-card').getByText('Source & compatibility').click();
    assert.match(await page.getByRole('link',{name:'View pinned source on GitHub'}).getAttribute('href'),/e12c9192996c81451c88a85d47950e38104f9b1d/);
    assert.equal(await page.getByRole('link',{name:'Original project documentation'}).getAttribute('href'),'https://pv.hoothin.com/');
    await page.getByText('List',{exact:true}).click();
    assert.equal(await page.locator('.catalog').getAttribute('data-layout'),'list');
    await page.reload();
    assert.equal(await page.locator('.catalog').getAttribute('data-layout'),'list');
    await page.getByText('Gallery',{exact:true}).click();
    assert.equal(await page.locator('.catalog').getAttribute('data-layout'),'gallery');
    const form=page.getByRole('textbox',{name:'Userscript text'});
    await page.getByRole('button',{name:'Inspect metadata'}).click();
    await page.getByText('Paste a userscript header first.').waitFor();
    await form.fill('plain text');
    await page.getByRole('button',{name:'Inspect metadata'}).click();
    await page.getByText('No userscript metadata header found.',{exact:false}).waitFor();
    await form.fill(['// ==UserScript==','// @name <img src=x onerror=globalThis.ran=1>','// @match https://example.com/*','// @grant GM_download','// @grant GM_xmlhttpRequest','// @connect example.com','// @some-unknown risky','// ==/UserScript==','globalThis.ran=1;'].join('\n'));
    await page.getByRole('button',{name:'Inspect metadata'}).click();
    await page.getByText('GM_download',{exact:true}).waitFor();
    await page.getByText('GM_xmlhttpRequest',{exact:true}).waitFor();
    assert.equal(await page.locator('#inspection-result img').count(),0);
    assert.equal(await page.evaluate(()=>globalThis.ran),undefined);
    assert.equal(await page.evaluate(()=>Object.values(localStorage).includes('globalThis.ran=1;')),false);
    assert.equal(await page.evaluate(()=>localStorage.length),1);
    await snapshot(page,'workshop-inspector-preview');
    await page.getByRole('button',{name:'Clear',exact:true}).click();
    assert.equal(await form.inputValue(),'');
    assert.equal(await page.locator('#inspection-result').isVisible(),false);
    const acceptedPaste = await form.evaluate(node=>{
      const transfer=new DataTransfer();
      transfer.setData('text/plain','A'.repeat(262145));
      return node.dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,cancelable:true,bubbles:true}));
    });
    assert.equal(acceptedPaste,false);
    assert.equal(await form.inputValue(),'');
    await page.getByText('That input exceeds the local inspection limit.',{exact:false}).waitFor();
    await form.fill('A'.repeat(262145));
    await page.getByRole('button',{name:'Inspect metadata'}).click();
    await page.getByText('That input exceeds the local inspection limit.',{exact:false}).waitFor();
    await page.getByRole('button',{name:'Clear',exact:true}).click();
    await page.setViewportSize({width:375,height:812});
    await page.goto(url);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await snapshot(page,'workshop-mobile-preview');
    await page.setViewportSize({width:320,height:568});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    assert.deepEqual(errors,[]);
    assert.deepEqual(external,[]);
    console.log('Actual extension Workshop verified: offline launch, provenance, live search/empty/reset, keyboard focus, list/gallery restore, literal metadata (no execution/network/storage), oversized input, 375/320 no overflow.');
  } finally {
    if(context) await context.close();
    const resolved=fs.realpathSync(temp);
    assert.equal(path.dirname(resolved),parent);
    assert.match(path.basename(resolved),/^mf-workshop-proof-[a-z0-9]+$/i);
    fs.rmSync(resolved,{recursive:true,force:true});
  }
});
