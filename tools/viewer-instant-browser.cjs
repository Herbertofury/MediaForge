'use strict';
const assert = require('node:assert/strict');
const {createServer} = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {chromium} = require('playwright');

async function main() {
  assert.ok(process.env.MFGX_EXTENSION_DIR, 'Use an unpacked candidate Chromium ZIP');
  const extension = await fs.realpath(process.env.MFGX_EXTENSION_DIR);
  const parent = await fs.realpath(process.env.MFGX_TEMP_ROOT || os.tmpdir());
  const profile = await fs.mkdtemp(path.join(parent,'mfgx-viewer-'));
  // The selected sidebar media is not on the local page (e.g. cross-frame
  // discovery dispatched to the top frame). Other local images are available.
  const html = '<!doctype html><link rel="icon" href="data:,"><button id="origin">Page focus</button>' +
    '<article><img src="/local.svg" alt="Local image"><a href="/deep.svg">Discoverable original</a></article>' +
    '<div hidden>' + '<a href="#noise">Decoration</a>'.repeat(14100) + '</div>';
  const img = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="100%" height="100%" fill="#dca06b"/></svg>';
  const server = createServer((req,res) => {
    if (req.url === '/') return res.writeHead(200,{'Content-Type':'text/html'}).end(html);
    if (/^\/(local|deep|chosen|replacement)\.svg$/.test(req.url)) {
      return res.writeHead(200,{'Content-Type':'image/svg+xml'}).end(img);
    }
    res.writeHead(404).end();
  });
  let context;
  try {
    await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).once('error',reject));
    const base = 'http://127.0.0.1:'+server.address().port;
    context = await chromium.launchPersistentContext(profile,{
      headless:true,channel:'chromium',executablePath:process.env.CHROMIUM||undefined,
      ignoreDefaultArgs:['--disable-extensions'],
      args:['--disable-extensions-except='+extension,'--load-extension='+extension],
      viewport:{width:840,height:640}
    });
    const match = w=>w.url().startsWith('chrome-extension:') && w.url().endsWith('/src/background.js');
    const worker = context.serviceWorkers().find(match) || await context.waitForEvent('serviceworker',{predicate:match,timeout:15000});
    const page = await context.newPage();
    await page.goto(base);
    await page.locator('#origin').focus();
    const pick = file => worker.evaluate(async ({base,file}) => {
      const [tab] = await chrome.tabs.query({url:base+'/'});
      return chrome.tabs.sendMessage(tab.id,{type:'mfgx:viewRecord',record:{type:'photo',url:base+'/'+file,title:file}},{frameId:0});
    },{base,file});
    await page.evaluate(() => {
      // The first stage node captures what the viewer actually showed before
      // cooperative discovery returned, without relying on wall-clock sleeps.
      const seen = window.fixtureMedia = [];
      new MutationObserver(events=>{
        for(const event of events) {
          for(const item of event.addedNodes) {
            if(item instanceof HTMLImageElement && item.matches('.mfgx-viewer-media')) seen.push(new URL(item.src).pathname);
          }
        }
      }).observe(document.documentElement,{childList:true,subtree:true});
    });
    assert.deepEqual(await pick('chosen.svg'),{ok:true});
    const root = page.locator('.mfgx-viewer');
    const stage = root.locator('.mfgx-viewer-media');
    assert.equal(await stage.getAttribute('src'),base+'/chosen.svg','never substitute the first unrelated local image');
    await page.waitForFunction(()=>window.fixtureMedia.length>0);
    assert.deepEqual(await page.evaluate(()=>window.fixtureMedia),['/chosen.svg']);
    assert.equal(await root.getAttribute('role'),'dialog');
    await root.getByRole('button',{name:'Rotate'}).click();
    const shown = await stage.elementHandle();
    await page.waitForFunction(()=>document.querySelector('.mfgx-viewer-status')?.textContent === '');
    assert.equal(await stage.evaluate((node,original)=>node===original,shown),true,'assembling the gallery must not replace the displayed image');
    assert.equal(await stage.getAttribute('data-rotate'),'90');
    await page.keyboard.press('ArrowRight');
    assert.equal(await stage.getAttribute('src'),base+'/local.svg');
    await page.keyboard.press('ArrowRight');
    assert.equal(await stage.getAttribute('src'),base+'/deep.svg');
    const next = root.getByRole('button',{name:'Next'});
    await next.focus();
    assert.equal(await next.getAttribute('aria-disabled'),'true');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await stage.getAttribute('src'),base+'/local.svg','keyboard works from an unavailable endpoint control');
    await page.setViewportSize({width:320,height:600});
    const closeBox = await root.getByRole('button',{name:'Close'}).boundingBox();
    assert.ok(closeBox && closeBox.x >= 0 && closeBox.x + closeBox.width <= 320);
    assert.equal(await root.locator('.mfgx-viewer-chrome').evaluate(node=>node.scrollWidth <= node.clientWidth),true);
    await page.keyboard.press('Escape');
    assert.equal(await root.isVisible(),false);
    assert.equal(await page.locator(':focus').getAttribute('id'),'origin','focus returns to the page, not an invisible toolbar');
    assert.deepEqual(await pick('chosen.svg'),{ok:true});
    assert.deepEqual(await pick('replacement.svg'),{ok:true});
    await page.waitForFunction(()=>document.querySelector('.mfgx-viewer-status')?.textContent === '');
    assert.equal(await stage.getAttribute('src'),base+'/replacement.svg');
    await root.getByRole('button',{name:'Close'}).click();
    const response = await worker.evaluate(async url=>{
      const [tab] = await chrome.tabs.query({url});
      return chrome.tabs.sendMessage(tab.id,{type:'mfgx:getPageState',force:true},{frameId:0});
    },base+'/');
    assert.equal(response.ok,true);
    assert.equal(await root.isVisible(),false);
    assert.equal(await stage.count(),0,'closing removes viewer-owned media nodes');
    console.log('Viewer keeps the requested media, fills its gallery without resetting it, and never reopens stale sessions.');
  } finally {
    await context?.close();
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    assert.equal(path.dirname(await fs.realpath(profile)),parent);
    await fs.rm(profile,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
