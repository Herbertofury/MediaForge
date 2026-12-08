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
await fs.writeFile(path.join(extension,'control.html'),'<!doctype html><meta charset="utf-8"><title>MediaForge fixture</title>');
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
 const other='http://localhost:'+port+'/allowed/page';
 const marker=()=>inert.locator('html').getAttribute('data-native-fixture');
 const negative=async url=>{
   const response=await inert.goto(url);
   assert.equal(response.status(),200,'test page must load independently of script');
   await inert.waitForTimeout(100);
   assert.equal(await marker(),null,url);
 };
 const register=()=>control.evaluate(()=>chrome.userScripts.register([{
    id:'local-fixture',world:'USER_SCRIPT',matches:['http://127.0.0.1/allowed/*'],
    allFrames:false,runAt:'document_end',
    js:[{code:"document.documentElement.dataset.nativeFixture='native';"}]
 }]));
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
 await register();
 await positive();
 await negative(sibling);
 await negative(other);
 await control.evaluate(()=>chrome.userScripts.unregister({ids:['local-fixture']}));
 await negative(target);
 await register();
 await positive();
 await toggle.click();
 await control.reload();
 assert.equal(await capability(),false);
 await negative(target);
 console.log('Native browser userscript fixture: default-off, explicit browser enable, exact host/path, unregister, and browser revocation verified.');
} finally{
 await context?.close();
 await new Promise(resolve=>server.close(resolve));
}
