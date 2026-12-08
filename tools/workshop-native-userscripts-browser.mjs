import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {chromium} from 'playwright';

const parent=process.env.MFGX_TEMP_ROOT;
if(!parent)throw new Error('Set MFGX_TEMP_ROOT to a dedicated test-artifacts directory.');
const fixture=await fs.mkdtemp(path.join(parent,'userscripts-native-'));
const extension=path.join(fixture,'extension');
await fs.mkdir(extension);
await fs.writeFile(path.join(extension,'manifest.json'),JSON.stringify({
  name:'MediaForge native userscripts test fixture',version:'1.0',manifest_version:3,
  permissions:['userScripts'],host_permissions:['http://127.0.0.1/*'],
  background:{service_worker:'fixture.js'}
}));
await fs.writeFile(path.join(extension,'fixture.js'),"chrome.runtime.onInstalled.addListener(()=>{});\n");
await fs.copyFile(new URL('../src/workshop/native-script-runner.mjs',import.meta.url),path.join(extension,'runner.mjs'));
await fs.copyFile(new URL('../src/workshop/script-metadata.js',import.meta.url),path.join(extension,'script-metadata.js'));
await fs.writeFile(path.join(extension,'control.html'),'<!doctype html><meta charset="utf-8"><title>MediaForge fixture</title>');
for (const [source,target] of [['control.html','preview.html'],['preview.css','preview.css'],['preview.mjs','preview.mjs']]) {
 await fs.copyFile(new URL('./workshop-native-preview/'+source,import.meta.url),path.join(extension,target));
}
const server=http.createServer((_req,res)=>res.writeHead(200,{'content-type':'text/html'}).end('<!doctype html><title>Local fixture</title>'));
await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
let context;
try{
 context=await chromium.launchPersistentContext(path.join(fixture,'profile'),{
   headless:true,...(process.env.CHROMIUM?{executablePath:process.env.CHROMIUM}:{channel:'chromium'}),
   args:['--disable-extensions-except='+extension,'--load-extension='+extension]
 });
 const workerMatch=w=>{const u=new URL(w.url());return u.protocol==='chrome-extension:'&&u.pathname==='/fixture.js';};
 const worker=context.serviceWorkers().find(workerMatch)||await context.waitForEvent('serviceworker',{predicate:workerMatch,timeout:10000});
 const id=new URL(worker.url()).host;
 const control=await context.newPage();
 await control.goto('chrome-extension://'+id+'/control.html');
 const capability=()=>control.evaluate(async()=>{try{await chrome.userScripts.getScripts();return true;}catch{return false;}});
 assert.equal(await capability(),false,'Fresh browser profile must not enable userscripts by default');
 const details=await context.newPage();
 await details.goto('chrome://extensions/?id='+id);
 const toggle=details.getByRole('button',{name:/^Allow User Scripts/});
 const inert=await context.newPage();
 const port=server.address().port;
 const target='http://127.0.0.1:'+port+'/allowed/page';
 const sibling='http://127.0.0.1:'+port+'/denied/page';
 const excluded='http://127.0.0.1:'+port+'/allowed/private';
 const other='http://localhost:'+port+'/allowed/page';
 const marker=()=>inert.locator('html').getAttribute('data-native-fixture');
 const negative=async url=>{
   const response=await inert.goto(url);
   assert.equal(response.status(),200,'test page must load independently of script');
   await inert.waitForTimeout(100);
   assert.equal(await marker(),null,url);
 };
 const code=['// ==UserScript==','// @name Native loopback fixture','// @match http://127.0.0.1/allowed/*',
   '// @exclude-match http://127.0.0.1/allowed/private','// @grant none','// @run-at document-end','// ==/UserScript==',
   "document.documentElement.dataset.nativeFixture='native';"].join('\n');
 const expectedDigest=await control.evaluate(async code=>{
   const {reviewNativeScript}=await import('/runner.mjs');
   return (await reviewNativeScript(new TextEncoder().encode(code).buffer,'http://127.0.0.1')).digest;
 },code);
 const register=(source=code)=>control.evaluate(async ({code,expectedDigest})=>{
   const {activateReviewedNativeScript}=await import('/runner.mjs');
   return activateReviewedNativeScript({api:chrome.userScripts,permissions:chrome.permissions,
     bytes:new TextEncoder().encode(code).buffer,expectedDigest,origin:'http://127.0.0.1'});
 },{code:source,expectedDigest});
 const positive=async()=>{
   await inert.goto(target);
   await inert.locator('html[data-native-fixture=native]').waitFor({state:'attached',timeout:3500});
   assert.equal(await marker(),'native');
 };
 await assert.rejects(register);
 await negative(target);
 await toggle.click();
 await control.reload();
 assert.equal(await capability(),true);
 await assert.rejects(register(code+'\n// changed after review'),/reviewed script bytes changed/);
 const scriptId=await register();
 await positive();
 await negative(sibling);
 await negative(excluded);
 await negative(other);
 await control.evaluate(async id=>{
   const {deactivateReviewedNativeScript}=await import('/runner.mjs');
   await deactivateReviewedNativeScript(chrome.userScripts,id);
 },scriptId);
 await negative(target);
 await register();
 await positive();
 await toggle.click();
 await control.reload();
 assert.equal(await capability(),false);
 await negative(target);
 const preview=await context.newPage();
 await preview.setViewportSize({width:350,height:750});
 await preview.goto('chrome-extension://'+id+'/preview.html');
 const local=preview.getByLabel('Choose a local userscript',{exact:true});
 await local.setInputFiles({name:'edited-fixture.user.js',mimeType:'text/javascript',buffer:Buffer.from(code+'\n// reviewed in the visible UI')});
 await preview.getByText('Ready to review. No script has been run by selecting the file.',{exact:true}).waitFor();
 const registerButton=preview.getByRole('button',{name:'Register reviewed script',exact:true});
 assert.equal(await registerButton.isEnabled(),false);
 assert.equal(await preview.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await toggle.click();
 await preview.getByRole('button',{name:'Check browser access',exact:true}).click();
 await preview.waitForFunction(()=>document.getElementById('consent-status').textContent.startsWith('Browser access is available')||
   document.getElementById('consent-status').textContent.startsWith('One reviewed script'));
 const remove=preview.getByRole('button',{name:'Remove registration',exact:true});
 if(await remove.count())await remove.click();
 await registerButton.click();
 await preview.getByText('Registered for the approved paths. Only new page loads will run it.',{exact:true}).waitFor();
 await positive();
 await negative(excluded);
 await preview.reload();
 await remove.click();
 await preview.getByText('Registration removed. New page loads will not run it.',{exact:true}).waitFor();
 await negative(target);
 console.log('Workshop rehearsal UI: choose file, safe default, explicit registration, reload, and verified removal in Chromium.');
 console.log('Native browser userscript fixture: default-off, explicit browser enable, exact host/path, unregister, and browser revocation verified.');
} finally{
 await context?.close();
 await new Promise(resolve=>server.close(resolve));
}
