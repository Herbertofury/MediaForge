'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {chromium}=require('playwright');
const {readyPackagedWorker,unpackedExtensionId}=require('./content-frame-settings-browser.cjs');
(async()=>{
 const extension=await fs.realpath(process.env.MFGX_EXTENSION_DIR);
 const root=await fs.realpath(process.env.MFGX_TEMP_ROOT);
 const owned=await fs.mkdtemp(path.join(root,'mfgx-cap-'));
 let context;
 try{
 context=await chromium.launchPersistentContext(path.join(owned,'profile'),{
  headless:true,chromiumSandbox:true,executablePath:process.env.CHROMIUM||undefined,
  args:['--load-extension='+extension,'--disable-extensions-except='+extension,'--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
 });
 context.setDefaultTimeout(12000);
  const startup=new Set(context.pages()),external=[];
  await context.route(/^https?:\/\//u,route=>{
   let initial=false;try{initial=startup.has(route.request().frame().page());}catch{}
   if(!initial)external.push(new URL(route.request().url()).origin);
   return route.abort();
  });
  const manifest=JSON.parse(await fs.readFile(path.join(extension,'manifest.json'),'utf8'));
  const worker=await readyPackagedWorker(context,manifest,unpackedExtensionId(extension));
  const page=await context.newPage();await page.goto(new URL('/workshop.html',worker.url()).href);
  const before=await page.evaluate(()=>chrome.permissions.getAll());
  await page.getByText("Review this extension's browser permissions",{exact:true}).press('Enter');
  await page.getByText('What can Workshop do here?',{exact:true}).press('Enter');
  await page.getByText(/Available: inspect source, compare versions, and save inactive originals without running a script/u).waitFor();
  await page.getByText('Userscript engine in this extension',{exact:true}).waitFor();
  await page.locator('#workshop-engine-status').getByText(/Script execution is not part of this build, so it cannot ask/u).waitFor();
  const input=page.getByRole('textbox',{name:'Exact HTTPS origin to check',exact:true});
  const button=page.getByRole('button',{name:'Check reported site access',exact:true});
  const status=page.locator('#workshop-site-status');
  await page.evaluate(()=>{
   const actual=chrome.permissions.contains.bind(chrome.permissions);
   const request=chrome.permissions.request.bind(chrome.permissions);
   globalThis.fixture={actual,request,calls:[],asks:0};
   chrome.permissions.request=(...args)=>{fixture.asks++;throw Error('No permission should be requested');};
   chrome.permissions.contains=(query)=>{fixture.calls.push(query);return actual(query);};
  });
  await input.fill('https://authored.invalid/private');await button.press('Enter');
  await status.getByText(/Enter one exact HTTPS origin/u).waitFor();
  assert.deepEqual(await page.evaluate(()=>fixture.calls),[]);
  await input.fill('https://authored.invalid');await button.press('Enter');
  const current=await page.evaluate(()=>fixture.actual({origins:['https://authored.invalid/*']}));
  await status.getByText(current?/reports host permission for this origin/u:/does not report host permission for this origin/u).waitFor();
  assert.deepEqual(await page.evaluate(()=>fixture.calls),[{origins:['https://authored.invalid/*']}]);
  // Delay a real browser result after it has been taken so stale input does not
  // receive the earlier result. Simulate missing API readback separately.
  await page.evaluate(()=>{
   let continueCheck;const wait=new Promise(resolve=>{continueCheck=resolve;});
   fixture.continueCheck=continueCheck;
   chrome.permissions.contains=async query=>{const actual=await fixture.actual(query);fixture.delayed=true;await wait;return actual;};
  });
  await input.fill('https://first-authored.invalid');await button.press('Enter');
  await page.waitForFunction(()=>fixture.delayed);
  await input.fill('https://second-authored.invalid');
  await page.evaluate(()=>fixture.continueCheck());
  assert.equal(await status.textContent(),'');
  await page.evaluate(()=>{chrome.permissions.contains=()=>new Promise(()=>{});});
  await button.press('Enter');
  await status.getByText('The browser could not verify reported access for this origin. No access was requested.',{exact:true}).waitFor({timeout:5500});
  await page.evaluate(()=>{chrome.permissions.contains=async()=>{throw Error('Fixture unavailable');};});
  await button.press('Enter');
  await status.getByText('The browser could not verify reported access for this origin. No access was requested.',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>fixture.asks),0);
  const capability=page.locator('#workshop-capability');
  await page.getByText('What can Workshop do here?',{exact:true}).press('Enter');
  assert.equal(await capability.evaluate(node=>node.open),false);
  assert.equal(await page.locator('#workshop-site-origin').inputValue(),'');
  await page.getByText('What can Workshop do here?',{exact:true}).press('Enter');
  assert.equal(await capability.evaluate(node=>node.open),true);
  assert.equal(await input.inputValue(),'');
  assert.deepEqual(await page.evaluate(()=>chrome.permissions.getAll()),before);
  assert.deepEqual(external,[]);
  console.log(JSON.stringify({browser:context.browser()?.version(),normalPackageDoesNotDeclareEngine:true,realReportedGrant:current,
   exactQueryOnly:true,invalidPathRefused:true,staleSuppressed:true,unknownFallback:true,boundedTimeout:true,changesToGrants:0,networkRequests:0}));
 }finally{
   await context?.close();
   assert.equal(path.dirname(await fs.realpath(owned)),root);
   await fs.rm(owned,{recursive:true,force:true,maxRetries:3});
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
