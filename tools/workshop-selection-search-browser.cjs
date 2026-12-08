'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {createServer} = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright');

async function main() {
  assert.ok(process.env.MFGX_EXTENSION_DIR, 'Use an unpacked candidate Chromium ZIP');
  const extension = await fs.realpath(process.env.MFGX_EXTENSION_DIR);
  const parent = await fs.realpath(process.env.MFGX_TEMP_ROOT || os.tmpdir());
  const profile = await fs.mkdtemp(path.join(parent,'mfgx-selection-search-'));
  const server = createServer((req,res)=>res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(
    '<title>Selection fixture</title><link rel="icon" href="data:,"><p id="text">résumé <b>&amp;</b> private # tag</p>'+
    '<p id="long">'+ 'x'.repeat(600) +'</p><div id="editable" contenteditable>Do not move draft text</div>'+
    '<input id="password" type="password" value="fixture-password">'));
  let context;
  try {
    await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).once('error',reject));
    const origin = 'http://127.0.0.1:'+server.address().port;
    context = await chromium.launchPersistentContext(profile,{
      headless:true,channel:'chromium',executablePath:process.env.CHROMIUM||undefined,
      args:['--disable-extensions-except='+extension,'--load-extension='+extension],
      ignoreDefaultArgs:['--disable-extensions'],viewport:{width:400,height:780}
    });
    const match = w=>w.url().startsWith('chrome-extension:')&&w.url().endsWith('/src/background.js');
    const worker = context.serviceWorkers().find(match)||await context.waitForEvent('serviceworker',{predicate:match,timeout:15000});
    const panel=await context.newPage();
    await panel.goto(new URL('/sidepanel.html',worker.url()).href);
    const source=await context.newPage();
    await source.goto(origin);
    const select=id=>source.evaluate(id=>{
      const node=document.getElementById(id);
      const range=document.createRange();range.selectNodeContents(node);
      const selected=window.getSelection();selected.removeAllRanges();selected.addRange(range);
    },id);
    await source.bringToFront();
    await panel.getByText('Selection fixture',{exact:true}).waitFor();
    await select('text');

    const attempted=[];
    await context.route(/^https:\/(?:\/duckduckgo\.com\/|\/en\.wikipedia\.org\/)/,route=>{
      attempted.push(route.request().url());
      return route.fulfill({status:200,contentType:'text/html',body:'<title>Offline search destination</title>'});
    });
    const [workshop]=await Promise.all([context.waitForEvent('page'),panel.getByRole('link',{name:/Script Workshop/}).click()]);
    await workshop.waitForURL(url=>url.protocol==='chrome-extension:' && url.pathname==='/workshop.html',{timeout:6000});
    assert.ok(new URL(workshop.url()).searchParams.has('sourceTab'),'sidebar must bind the source tab');
    await workshop.locator('#searchjumper-card').getByRole('link',{name:'Search selected text'}).click();
    const input=workshop.getByRole('textbox',{name:'Search words'});
    assert.equal(await input.inputValue(),'');
    const read=workshop.getByRole('button',{name:'Read selection from source tab'});
    await read.click();
    await workshop.getByText(/From 127\.0\.0\.1\. Nothing was sent/).waitFor();
    assert.equal(await input.inputValue(),'résumé & private # tag');
    const wiki=workshop.getByRole('link',{name:'Search Wikipedia'});
    const duck=workshop.getByRole('link',{name:'Search DuckDuckGo'});
    assert.equal(new URL(await duck.getAttribute('href')).searchParams.get('q'),'résumé & private # tag');
    assert.equal(new URL(await wiki.getAttribute('href')).searchParams.get('search'),'résumé & private # tag');
    assert.deepEqual(attempted,[],'neither reading nor preparing links should open a provider');
    assert.equal(await workshop.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await source.locator('#editable').focus();
    await select('editable');
    await read.click();
    await workshop.getByText(/^Text in form fields and editors stays on the page/).waitFor();
    assert.equal(await input.inputValue(),'résumé & private # tag');
    await source.locator('#editable').blur();
    await select('long');
    await read.click();
    await workshop.getByText(/^Select no more than 240 characters/).waitFor();
    await input.fill('edited words & #2');
    assert.deepEqual(attempted,[]);
    const [result]=await Promise.all([context.waitForEvent('page'),wiki.click()]);
    await result.waitForURL(url=>url.hostname==='en.wikipedia.org',{timeout:6000});
    const destination=new URL(result.url());
    assert.equal(destination.hostname,'en.wikipedia.org');
    assert.equal(destination.searchParams.get('search'),'edited words & #2');
    assert.equal(await result.evaluate(()=>window.opener),null);
    assert.deepEqual(attempted,[destination.href],'only the explicitly selected destination is opened');
    await source.close();
    await read.click();
    await workshop.getByText(/^The source tab is unavailable/).waitFor();
    assert.equal(await input.inputValue(),'edited words & #2');
    console.log('Workshop selection search: explicit read, field/length limits, edited query handoff to one chosen provider, and no automatic requests.');
  } finally {
    await context?.close();
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    assert.equal(path.dirname(await fs.realpath(profile)),parent);
    await fs.rm(profile,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
