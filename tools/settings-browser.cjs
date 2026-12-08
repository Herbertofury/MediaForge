'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright');

async function check() {
  const extension = process.env.MFGX_EXTENSION_DIR;
  assert.ok(extension, 'Set MFGX_EXTENSION_DIR to an unpacked Chromium package');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mediaforge-settings-'));
  const fixture = process.env.MFGX_PANEL_FIXTURE === '1';
  let context, browser, server, origin;
  try {
    const launch = {...(process.env.CHROMIUM ? {executablePath:process.env.CHROMIUM} : {channel:'chromium'}),headless:true};
    const viewport = {width:320,height:530};
    if(fixture){
      // For hosts that deny Chromium's persistent-profile socket, execute
      // the exact packaged panel and settings handler with a local API fixture.
      const allowed = new Set(['/sidepanel.html','/sidepanel.css','/sidepanel.js','/src/media-classifier.js','/src/x-media.js']);
      server = http.createServer(async(req,res)=>{
        if(!allowed.has(req.url)){res.writeHead(404).end();return;}
        try{
          const mime = req.url.endsWith('.js')?'text/javascript':req.url.endsWith('.css')?'text/css':'text/html';
          res.writeHead(200,{'Content-Type':mime}).end(await fs.readFile(path.join(extension,req.url)));
        }catch{res.writeHead(404).end();}
      });
      await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
      origin = 'http://127.0.0.1:'+server.address().port;
      browser = await chromium.launch(launch);
      context = await browser.newContext({viewport});
      await context.addInitScript(`
        const listeners = [];
        const event = () => ({addListener(){}});
        const storage = {
          async get(keys){
            const data = JSON.parse(localStorage.getItem('settings-fixture')||'{}');
            if(Array.isArray(keys))return Object.fromEntries(keys.map(key=>[key,data[key]]));
            return {...keys,...data};
          },
          async set(patch){localStorage.setItem('settings-fixture',JSON.stringify({...await storage.get({}),...patch}));}
        };
        Object.defineProperty(window,'chrome',{value:{
          action:{onClicked:event()},
          tabs:{query:async()=>[],onUpdated:event(),onActivated:event()},
          storage:{local:storage},
          runtime:{onInstalled:event(),onMessage:{addListener(fn){listeners.push(fn);}},
            sendMessage(message,cb){if(!listeners.some(fn=>fn(message,{},cb)))cb();}}
        }});
        ${await fs.readFile(path.join(extension,'src/background.js'),'utf8')}
      `);
    }else{
      context = await chromium.launchPersistentContext(temp, {
        ...launch, viewport,
        ignoreDefaultArgs:['--disable-extensions'],
        args:[`--disable-extensions-except=${extension}`,`--load-extension=${extension}`],
      });
      const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker',{timeout:7000});
      origin = `chrome-extension://${new URL(worker.url()).hostname}`;
    }
    const external = [], errors = [];
    await context.route(/^https?:\/\//, req => {
      if(new URL(req.request().url()).origin===origin)return req.continue();
      external.push(req.request().url());return req.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${origin}/sidepanel.html`);
    const settings = page.getByRole('button',{name:'Settings',exact:true});
    const dialog = page.getByRole('dialog',{name:'Settings'});
    await settings.waitFor({timeout:4000});
    await page.waitForFunction(()=>document.querySelector('#hoverTools').checked);
    const firstViewport = await settings.boundingBox();
    assert.ok(firstViewport.y>=0 && firstViewport.y+firstViewport.height<100);
    assert.ok(firstViewport.x+firstViewport.width<=320);
    await settings.focus();
    await page.keyboard.press('Enter');
    await dialog.waitFor({timeout:3000});
    await page.waitForFunction(() => document.activeElement.getAttribute('aria-label')==='Close settings');
    const hover = dialog.getByRole('checkbox',{name:/Hover tools/});
    await page.keyboard.press('Tab');
    assert.equal(await hover.evaluate(el=>el===document.activeElement),true);
    await page.keyboard.press('Space');
    await dialog.getByLabel('GIF frame rate').selectOption('30');
    await dialog.getByLabel('GIF encoding quality').selectOption('clean');
    await page.waitForFunction(async()=> {
      const saved=await chrome.storage.local.get(['hoverTools','gifFps','gifQuality']);
      return saved.hoverTools===false && saved.gifFps===30 && saved.gifQuality==='clean';
    });
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
    const bounds=await dialog.boundingBox();
    assert.ok(bounds.x>=0 && bounds.y>=0 && bounds.x+bounds.width<=320 && bounds.y+bounds.height<=530);
    if(process.env.MFGX_SETTINGS_SCREENSHOT)await page.screenshot({path:process.env.MFGX_SETTINGS_SCREENSHOT});
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    await page.waitForFunction(()=>document.activeElement.id==='openSettings');
    await page.reload();
    await settings.click();
    await dialog.waitFor();
    await page.waitForFunction(()=>document.querySelector('#gifFps').value==='30');
    assert.equal(await hover.isChecked(),false);
    assert.equal(await dialog.getByLabel('GIF encoding quality').inputValue(),'clean');
    await dialog.getByRole('button',{name:'Close settings'}).click();
    await dialog.waitFor({state:'hidden'});
    assert.equal(await page.getByRole('button',{name:'Deep rescan page'}).count(),1);
    assert.deepEqual(external,[]);
    assert.deepEqual(errors,[]);
    console.log('PASS Chromium '+(fixture?'packaged panel with a local browser API fixture':'loaded extension')+': first-viewport Settings, keyboard switch, local save/reopen, Escape and focus return, no external requests');
  } finally {
    await context?.close();
    await browser?.close();
    if(server)await new Promise(resolve=>server.close(resolve));
    await fs.rm(temp,{recursive:true,force:true});
  }
}
check().catch(error=>{console.error(error);process.exitCode=1;});
