'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require('playwright');

async function main(){
  assert.ok(process.env.MFGX_EXTENSION_DIR,'Use the unpacked exact candidate');
  const extension=await fs.realpath(process.env.MFGX_EXTENSION_DIR);
  const root=await fs.realpath(process.env.MFGX_TEMP_ROOT||os.tmpdir());
  const fixture=await fs.mkdtemp(path.join(root,'mfgx-extension-permissions-'));
  let context;
  try{
    context=await chromium.launchPersistentContext(path.join(fixture,'profile'),{
      channel:'chromium',headless:true,executablePath:process.env.CHROMIUM||undefined,
      ignoreDefaultArgs:['--disable-extensions'],args:['--disable-extensions-except='+extension,'--load-extension='+extension]
    });
    const web=[];
    const startupPages=new Set(context.pages());
    await context.route(/^https?:\/\//u,route=>{
      const req=route.request();
      let startup=false;
      try{startup=startupPages.has(req.frame().page());}catch{}
      if(!startup)web.push(new URL(req.url()).hostname);
      return route.abort();
    });
    const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker');
    const page=await context.newPage();
    await page.goto(new URL('/workshop.html',worker.url()).href);
    await page.getByText("Review this extension's browser permissions",{exact:true}).click();
    const section=page.locator('#workshop-permissions');
    const status=section.locator('#workshop-permissions-status');
    const check=section.getByRole('button',{name:'Check browser permissions',exact:true});
    const rows=section.locator('li');
    assert.equal(await rows.count(),0,'opening the panel does not collect grants');
    await check.click();
    await status.getByText(/^Current browser grant snapshot/).waitFor();
    const known=await page.evaluate(async()=>({declared:chrome.runtime.getManifest().permissions,granted:await chrome.permissions.getAll()}));
    assert.equal(await rows.nth(0).textContent(),'Manifest permissions: '+known.declared.toSorted().join(', '));
    assert.equal(await rows.nth(2).textContent(),'Current browser permissions: '+known.granted.permissions.toSorted().join(', '));
    assert.match(await rows.nth(3).textContent(),/Pattern count: [1-9]\d*\. Individual origins are not shown\./);
    assert.match(await rows.nth(4).textContent(),/^No native userscript permission was reported/);
    assert.doesNotMatch(await section.textContent(),/<all_urls>|https?:\/\//);
    await page.evaluate(()=>{
      globalThis.restoreGetAll=chrome.permissions.getAll;
      chrome.permissions.getAll=async()=>{throw Error('fixture unavailable');};
    });
    await check.click();
    await status.getByText('Current browser grants are unavailable. Only manifest declarations are shown.',{exact:true}).waitFor();
    assert.equal(await rows.count(),2);
    await page.evaluate(()=>{chrome.permissions.getAll=globalThis.restoreGetAll;delete globalThis.restoreGetAll;});
    await section.locator(':scope > summary').click();
    await section.locator(':scope > summary').click();
    assert.equal(await rows.count(),0);
    assert.deepEqual(web,[]);
    console.log('Workshop permission receipt: real browser grants and unavailable fallback, no origins disclosed or requested, no network.');
  } finally {
    await context?.close();
    const resolved=await fs.realpath(fixture);
    if(path.dirname(resolved)!==root||!path.basename(resolved).startsWith('mfgx-extension-permissions-'))
      throw Error('Refusing to clean a path outside the task fixture root');
    await fs.rm(resolved,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
