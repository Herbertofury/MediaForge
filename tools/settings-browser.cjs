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
  const parent = path.resolve(process.env.MFGX_TEMP_ROOT || os.tmpdir());
  const temp = await fs.mkdtemp(path.join(parent, 'mediaforge-settings-'));
  const fixture = process.env.MFGX_PANEL_FIXTURE === '1';
  let context, browser, server, origin;
  try {
    const launch = {...(process.env.CHROMIUM ? {executablePath:process.env.CHROMIUM} : {channel:'chromium'}),headless:true};
    const viewport = {width:320,height:530};
    if(fixture){
      // For hosts that deny Chromium's persistent-profile socket, execute
      // the exact packaged panel and settings handler with a local API fixture.
      const allowed = new Set(['/sidepanel.html','/sidepanel.css','/sidepanel.js','/src/media-classifier.js','/src/x-media.js','/src/download-path.js','/src/clear-hls.js','/src/stream-mux.js']);
      server = http.createServer(async(req,res)=>{
        const pathname=new URL(req.url,'http://127.0.0.1').pathname;
        if(!allowed.has(pathname)){res.writeHead(404).end();return;}
        try{
          const mime = pathname.endsWith('.js')?'text/javascript':pathname.endsWith('.css')?'text/css':'text/html';
          res.writeHead(200,{'Content-Type':mime}).end(await fs.readFile(path.join(extension,pathname)));
        }catch{res.writeHead(404).end();}
      });
      await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
      origin = 'http://127.0.0.1:'+server.address().port;
      browser = await chromium.launch(launch);
      context = await browser.newContext({viewport});
      await context.addInitScript(`
        ${await fs.readFile(path.join(extension,'src/download-path.js'),'utf8')}
        const listeners = [];
        let held = new URL(location.href).searchParams.has('hold-settings');
        let savedWrites = 0;
        window.settingsFixtureWrites = () => savedWrites;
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
            sendMessage(message,cb){
              if(message.type==='mfgx:getSettings'&&held){
                held=false;
                window.releaseSettingsRead=()=>cb({ok:false});
                return;
              }
              if(message.type==='mfgx:setSettings')savedWrites++;
              if(!listeners.some(fn=>fn(message,{},cb)))cb();
            }}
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
    const startupTabs = new Set(context.pages());
    await context.route(/^https?:\/\//, req => {
      if(new URL(req.request().url()).origin===origin)return req.continue();
      let fromStartupTab=false;
      try {fromStartupTab=startupTabs.has(req.request().frame().page());} catch {}
      // Opera GX can open its own start page in an isolated profile. Block
      // it too, without reporting its requests as Workshop/Settings traffic.
      if(!fromStartupTab)external.push(req.request().url());
      return req.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${origin}/sidepanel.html${fixture?'?hold-settings=1':''}`);
    const settings = page.getByRole('button',{name:'Settings',exact:true});
    const dialog = page.getByRole('dialog',{name:'Settings'});
    await settings.waitFor({timeout:4000});
    if(fixture){
      await settings.click();
      const status=dialog.getByRole('status').filter({hasText:'saved settings'});
      const folder=dialog.getByRole('textbox',{name:'Download folder'});
      await page.waitForFunction(()=>typeof window.releaseSettingsRead==='function');
      assert.equal(await folder.isDisabled(),true,'a pending Settings read must not accept editable controls');
      assert.equal(await status.filter({hasText:'Loading'}).isVisible(),true);
      await page.evaluate(()=>window.releaseSettingsRead());
      await status.filter({hasText:'Could not load'}).waitFor();
      assert.equal(await folder.isDisabled(),true);
      assert.equal(await page.evaluate(()=>window.settingsFixtureWrites()),0);
      await dialog.getByRole('button',{name:'Retry',exact:true}).click();
      await page.waitForFunction(()=>!document.querySelector('#settingsFields').disabled);
      assert.equal(await folder.inputValue(),'MediaForge GX');
      assert.equal(await page.evaluate(()=>window.settingsFixtureWrites()),0);
      await dialog.getByRole('button',{name:'Close settings'}).click();
    }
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
    let saved;
    const deadline=Date.now()+6000;
    do {
      saved=await page.evaluate(()=>chrome.storage.local.get(['hoverTools','gifFps','gifQuality']));
      if(saved.hoverTools===false&&saved.gifFps===30&&saved.gifQuality==='clean')break;
      await new Promise(resolve=>setTimeout(resolve,40));
    } while(Date.now()<deadline);
    assert.deepEqual(saved,{hoverTools:false,gifFps:30,gifQuality:'clean'});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
    const bounds=await dialog.boundingBox();
    assert.ok(bounds.x>=0 && bounds.y>=0 && bounds.x+bounds.width<=320 && bounds.y+bounds.height<=530);
    if(!fixture&&process.env.MFGX_SETTINGS_SCREENSHOT)await page.screenshot({path:process.env.MFGX_SETTINGS_SCREENSHOT});
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    await page.waitForFunction(()=>document.activeElement.id==='openSettings');
    // Persistence across navigation is exercised against actual extension storage.
    if(!fixture)await page.reload();
    await settings.click();
    await dialog.waitFor();
    try {
      await page.waitForFunction(()=>document.querySelector('#gifFps').value==='30',null,{timeout:6000});
    } catch (error) {
      const view=await page.evaluate(async()=>({
        url:location.href, prefs:await chrome.storage.local.get(['gifFps','gifQuality']),
        field:document.querySelector('#gifFps').value,
        disabled:document.querySelector('#settingsFields')?.disabled,
        status:document.querySelector('#settingsLoadStatus')?.textContent,
        held:typeof window.releaseSettingsRead,
      }));
      throw new Error('Preferences did not reload: '+JSON.stringify(view)+'; page errors: '+JSON.stringify(errors),{cause:error});
    }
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
    assert.equal(path.dirname(await fs.realpath(temp)),await fs.realpath(parent));
    await fs.rm(temp,{recursive:true,force:true});
  }
}
check().catch(error=>{console.error(error);process.exitCode=1;});
