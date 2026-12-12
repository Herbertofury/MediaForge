'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {createServer} = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {setTimeout:delay} = require('node:timers/promises');
const {chromium} = require('playwright');

const svg = id => Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120"><title>'+id+'</title><rect width="200" height="120" fill="#497b94"/></svg>');
// A standalone float-bar contract fixture, not upstream script execution.
const fixture = '<!doctype html><link rel="icon" href="data:,"><title>Viewer coexistence fixture</title>' +
  '<img id="first" src="/preview.svg" data-original="/first.svg" width="200" height="120">' +
  '<img id="second" src="/second.svg" width="200" height="120">' +
  '<video id="adaptive" src="/clear.m3u8" width="200" height="120" preload="none"></video>' +
  '<button id="plain" type="button">Ordinary page control</button><script>' +
  'window.mountPic=()=>{const bar=document.createElement("span");bar.id="pv-float-bar-container";' +
  'bar.style="position:fixed;bottom:20px;left:190px;background:#333;color:white;z-index:50000";' +
  'const original=document.createElement("span");original.className="pv-float-bar-button";' +
  'original.innerHTML="<button id=upstream type=button>Original action</button>";' +
  'original.addEventListener("click",()=>{window.originalClicks=(window.originalClicks||0)+1});' +
  'bar.append(original);document.body.append(bar);return bar}; window.mountPic();</script>';

async function main() {
  assert.ok(process.env.MFGX_EXTENSION_DIR, 'Use an unpacked candidate Chromium ZIP');
  const extension = await fs.realpath(process.env.MFGX_EXTENSION_DIR);
  const parent = await fs.realpath(process.env.MFGX_TEMP_ROOT || os.tmpdir());
  const dir = await fs.mkdtemp(path.join(parent, 'mfgx-picviewer-coexistence-'));
  let adaptiveRequests = 0;
  const server = createServer((req,res)=>{
    if (req.url === '/') return res.writeHead(200,{'Content-Type':'text/html'}).end(fixture);
    if (req.url === '/clear.m3u8') { adaptiveRequests++; return res.writeHead(200,{'Content-Type':'application/vnd.apple.mpegurl'}).end('#EXTM3U\n'); }
    if (/^\/(?:first|second|preview)\.svg$/.test(req.url)) {
      return res.writeHead(200,{'Content-Type':'image/svg+xml','Cache-Control':'no-store'}).end(svg(req.url));
    }
    res.writeHead(404).end();
  });
  let context;
  try {
    await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).once('error',reject));
    const origin = 'http://127.0.0.1:'+server.address().port;
    context = await chromium.launchPersistentContext(dir,{
      headless:true,channel:'chromium',executablePath:process.env.CHROMIUM||undefined,
      args:['--disable-extensions-except='+extension,'--load-extension='+extension],
      ignoreDefaultArgs:['--disable-extensions'],acceptDownloads:true,
      downloadsPath:path.join(dir,'downloads'),viewport:{width:940,height:520}
    });
    const match = w=>w.url().startsWith('chrome-extension:')&&w.url().endsWith('/src/background.js');
    const worker = context.serviceWorkers().find(match)||await context.waitForEvent('serviceworker',{predicate:match,timeout:15000});
    const settingsPage = await context.newPage();
    await settingsPage.goto(new URL('/workshop.html',worker.url()).href);
    await settingsPage.getByRole('heading',{name:'Discover',exact:true}).waitFor();
    const settings = patch => settingsPage.evaluate(value=>chrome.storage.local.set(value),patch);
    await settings({integratePicviewer:true,preferPicviewerBar:false,hoverTools:true});
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(origin);
    const bar=page.locator('#pv-float-bar-container');
    const slot=bar.locator('.mfgx-pvce-slot');
    const gx=slot.getByRole('button',{name:'MediaForge: download selected media'});
    const native=page.locator('#mfgx-hoverbar.mfgx-visible');
    const first=page.locator('#first'),second=page.locator('#second');
    await first.hover();
    await slot.waitFor();
    await native.waitFor();
    await settings({integratePicviewer:false});
    await slot.waitFor({state:'detached'});
    await native.waitFor();
    assert.equal(await bar.getByRole('button',{name:'Original action'}).count(),1);
    await settings({integratePicviewer:true,preferPicviewerBar:true});
    await gx.waitFor();
    await native.waitFor({state:'detached'});
    const read = async (target,file) => {
      await target.hover();
      await page.waitForFunction(name=>document.querySelector('.mfgx-pvce-slot button')?.title.endsWith(name),file.slice(1));
      await gx.click();
      let item;
      for (let attempt=0;attempt<100 && !item;attempt++) {
        [item] = await settingsPage.evaluate(url=>chrome.downloads.search({url,state:'complete'}),origin+file);
        if (!item) await delay(40);
      }
      assert.ok(item,'browser must report a complete save of '+file);
      const filename = await fs.realpath(item.filename);
      const relative = path.relative(dir,filename);
      assert.ok(relative && !path.isAbsolute(relative) && !relative.startsWith('..'), 'keep downloads in the disposable profile');
      assert.deepEqual(await fs.readFile(filename),svg(file));
    };
    await read(first,'/first.svg');
    await read(second,'/second.svg');
    assert.equal(await slot.count(),1);
    await page.locator('#adaptive').hover();
    await page.waitForFunction(()=>document.querySelector('.mfgx-pvce-slot button')?.disabled);
    await gx.dispatchEvent('click');
    assert.equal(adaptiveRequests,0,'no partial playlist download');
    await page.locator('#plain').hover();
    await slot.waitFor({state:'detached'});
    await bar.getByRole('button',{name:'Original action'}).click();
    assert.equal(await page.evaluate(()=>window.originalClicks),1);
    await page.evaluate(()=>document.querySelector('#pv-float-bar-container').remove());
    await first.hover();
    await native.waitFor();
    await page.evaluate(()=>window.mountPic());
    await bar.getByRole('button',{name:'Original action'}).hover();
    await gx.waitFor();
    await native.waitFor({state:'detached'});
    assert.equal(await slot.count(),1);
    assert.equal(adaptiveRequests,0,'blocked action did not issue a delayed request');
    console.log('Picviewer bridge: exact original bytes, no duplicate preferred toolbar, settings revocation, stale-target clearing, delayed bar handoff and unchanged original controls.');
  } finally {
    await context?.close();
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    assert.equal(path.dirname(await fs.realpath(dir)),parent);
    await fs.rm(dir,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
