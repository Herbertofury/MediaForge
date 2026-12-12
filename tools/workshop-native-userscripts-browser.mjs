import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {chromium} from 'playwright';

const artifactRoot=process.env.MFGX_TEMP_ROOT;
if(!artifactRoot)throw new Error('Set MFGX_TEMP_ROOT to a dedicated test-artifacts directory.');
const parent=await fs.realpath(artifactRoot);
const fixture=await fs.mkdtemp(path.join(parent,'userscripts-native-'));
let context,server;
try{
const extension=path.join(fixture,'extension');
await fs.mkdir(extension);
await fs.writeFile(path.join(extension,'companion-site.mjs'),"export const site='http://127.0.0.1'; export const target='chromium';\n");
await fs.writeFile(path.join(extension,'manifest.json'),JSON.stringify({
  name:'MediaForge native userscripts test fixture',version:'1.0',manifest_version:3,
  permissions:['userScripts'],host_permissions:['http://127.0.0.1/*','https://docs.example.com/*'],
  background:{service_worker:'fixture.js'}
}));
await fs.writeFile(path.join(extension,'fixture.js'),"chrome.runtime.onInstalled.addListener(()=>{});\n");
await fs.copyFile(new URL('../src/workshop/native-script-runner.mjs',import.meta.url),path.join(extension,'runner.mjs'));
await fs.copyFile(new URL('../src/workshop/native-script-plan.mjs',import.meta.url),path.join(extension,'native-script-plan.mjs'));
await fs.copyFile(new URL('../src/workshop/script-metadata.js',import.meta.url),path.join(extension,'script-metadata.js'));
await fs.writeFile(path.join(extension,'control.html'),'<!doctype html><meta charset="utf-8"><title>MediaForge fixture</title>');
for (const [source,target] of [['control.html','preview.html'],['preview.css','preview.css'],['preview.mjs','preview.mjs']]) {
 await fs.copyFile(new URL('./workshop-native-preview/'+source,import.meta.url),path.join(extension,target));
}
for(const [source,target] of [
 ['../src/workshop/worker-budget.mjs','worker-budget.mjs'],
 ['../src/workshop/native-classic-syntax.mjs','src/workshop/native-classic-syntax.mjs'],
 ['../vendor/acorn/acorn.mjs','vendor/acorn/acorn.mjs'],
 ['./workshop-native-preview/syntax-worker.mjs','syntax-worker.mjs'],
]){
 const dest=path.join(extension,target);
 await fs.mkdir(path.dirname(dest),{recursive:true});
 await fs.copyFile(new URL(source,import.meta.url),dest);
}
server=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://127.0.0.1');
 const lifecycle=url.pathname==='/lifecycle';
 const child=url.searchParams.has('frame');
 const html=lifecycle?'<script>document.dispatchEvent(new Event("workshop-parser-start"));'+
   'document.documentElement.dataset.parserProbe="passed";</script><body>'+
   (child?'':'<iframe src="/lifecycle?frame=1"></iframe>')+'<p id="parser-tail">Ready</p>':
   '<!doctype html><title>Local fixture</title>';
 const headers={'content-type':'text/html'};
 if(url.searchParams.has('block-style'))headers['content-security-policy']="style-src 'none'";
 res.writeHead(200,headers).end(lifecycle?'<!doctype html>'+html:html);
});
await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
// Opera GX exposes its real browser consent control as a switch; Chromium
// exposes the same explicit action as a button.
const edgeUI=process.env.MFGX_EDGE_UI==='1';
const scriptToggle=page=>edgeUI?
  page.locator('standard-row').filter({has:page.getByText('Allow User Scripts',{exact:true})}).locator('fluent-switch'):
  page.getByRole('button',{name:/^Allow User Scripts/}).or(page.getByRole('switch',{name:/^Allow User Scripts/}));
async function openDetails(page,id,name){
 if(edgeUI){
   await page.goto('edge://extensions/');
   const installed=page.getByRole('listitem').filter({has:page.getByText(name,{exact:true})});
   await installed.getByText('Details',{exact:true}).click();
   assert.equal(new URL(page.url()).searchParams.get('id'),id);
 }else await page.goto('chrome://extensions/?id='+id);
 const toggle=scriptToggle(page);
 await toggle.waitFor({state:'visible',timeout:12000});
 return toggle;
}
async function toggleConsent(page,toggle){
 await page.bringToFront();
 if(!edgeUI){await toggle.click();return;}
 await page.reload();
 await toggle.waitFor({state:'visible',timeout:12000});
 const before=await toggle.evaluate(el=>!!el.checked);
 await toggle.click();
 for(let i=0;i<30;i++){
   if(await toggle.evaluate(el=>!!el.checked)!==before)return;
   await new Promise(resolve=>setTimeout(resolve,40));
 }
 throw new Error('Edge consent did not change from '+before);
}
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
 const toggle=await openDetails(details,id,'MediaForge native userscripts test fixture');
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
   "globalThis.__mfgxNativeIsolation='primary';document.documentElement.dataset.nativeFixture='native';"].join('\n');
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
 await toggleConsent(details,toggle);
 await control.reload();
 assert.equal(await capability(),true);
 const httpsOrigin='https://docs.example.com';
 const httpsCode=['// ==UserScript==','// @name HTTPS port fixture','// @match '+httpsOrigin+'/allowed/*',
   '// @exclude-match '+httpsOrigin+'/allowed/private','// @grant GM_info','// @run-at document-end','// ==/UserScript==',
   "if(GM_info.script.matches[0]==='https://docs.example.com:443/allowed/*' && GM_info.script.excludeMatches[0]==='https://docs.example.com:443/allowed/private') document.documentElement.dataset.nativeFixture='https-only';"].join('\n');
 const requests=[];
 await context.route(url=>url.protocol==='https:'&&url.hostname==='docs.example.com',route=>{
   requests.push(route.request().url());
   return route.fulfill({contentType:'text/html',body:'<!doctype html><title>HTTPS fixture without external network</title>'});
 });
 const httpsId=await control.evaluate(async ({code,origin})=>{
   const {reviewNativeScript,activateReviewedNativeScript}=await import('/runner.mjs');
   const bytes=new TextEncoder().encode(code).buffer;
   const {digest}=await reviewNativeScript(bytes,origin,true);
   const id=await activateReviewedNativeScript({api:chrome.userScripts,permissions:chrome.permissions,bytes,origin,
     expectedDigest:digest,exactHttpsPort:true});
   const [entry]=await chrome.userScripts.getScripts({ids:[id]});
   if(entry.matches[0]!==origin+':443/allowed/*'||entry.excludeMatches[0]!==origin+':443/allowed/private')throw new Error('HTTPS scope changed');
   return id;
 },{code:httpsCode,origin:httpsOrigin});
 await inert.goto(httpsOrigin+'/allowed/page');
 await inert.locator('html[data-native-fixture=https-only]').waitFor({state:'attached',timeout:3500});
 await negative(httpsOrigin+':8443/allowed/page');
 await negative(httpsOrigin+'/allowed/private');
 await negative(httpsOrigin+'/other/page');
 await control.evaluate(async id=>{
   const {deactivateReviewedNativeScript}=await import('/runner.mjs');
   await deactivateReviewedNativeScript(chrome.userScripts,id);
 },httpsId);
 assert.deepEqual(requests,[httpsOrigin+'/allowed/page',httpsOrigin+':8443/allowed/page',httpsOrigin+'/allowed/private',httpsOrigin+'/other/page']);
 console.log('Native companion HTTPS port scope: real registration ran at 443, never on the same host at 8443 or out-of-scope paths.');
 const reviewedWorld='mfgx-reviewed-'+expectedDigest;
 await control.evaluate(async worldId=>{
   // A more restrictive test override is still not the reviewed default.
   await chrome.userScripts.configureWorld({worldId,csp:"script-src 'none'; object-src 'none'",messaging:false});
 },reviewedWorld);
 try{
   await assert.rejects(register(),/custom security or messaging settings/);
   await negative(target);
   assert.equal(await control.evaluate(async id=>(await chrome.userScripts.getScripts({ids:[id]})).length,reviewedWorld),0);
 }finally{
   await control.evaluate(worldId=>chrome.userScripts.resetWorldConfiguration(worldId),reviewedWorld);
 }
 console.log('Native companion world review: a custom CSP blocked registration; no code ran or slot was created.');
 const lostReply=await control.evaluate(async ({source,expectedDigest})=>{
   const {activateReviewedNativeScript}=await import('/runner.mjs');
   const native=chrome.userScripts;
   const api={getWorldConfigurations:()=>native.getWorldConfigurations(),
     getScripts:filter=>native.getScripts(filter),unregister:filter=>native.unregister(filter),
     async register(rows){await native.register(rows);throw Error('Test interruption after browser accepted the inert registration');}};
   try{
     await activateReviewedNativeScript({api,permissions:chrome.permissions,origin:'http://127.0.0.1',
       bytes:new TextEncoder().encode(source).buffer,expectedDigest});
     return false;
   }catch(error){
     return error.message.includes('No script remains registered')&&(await native.getScripts()).length===0;
   }
 },{source:code,expectedDigest});
 assert.equal(lostReply,true);
 await negative(target);
 console.log('Native companion lost admission reply: stopped the actual test slot before any fixture reload.');
 const lifecycleScripts=[
   ['early','document-start',`document.addEventListener('workshop-parser-start',()=>{
     document.documentElement.dataset.early=document.readyState+':'+!!document.getElementById('parser-tail');
   },{once:true});`],
   ['parsed','document-end',`document.documentElement.dataset.parsed=String(
     !!document.getElementById('parser-tail') && document.readyState!=='loading');`],
   ['idle','document-idle',`document.documentElement.dataset.idle=String(
     !!document.getElementById('parser-tail') && document.readyState!=='loading');`],
 ];
 const lifecycleIds=await control.evaluate(async scripts=>{
   const {reviewNativeScript,activateReviewedNativeScript}=await import('/runner.mjs');
   const origin='http://127.0.0.1';
   const ids=[];
   for(const [name,timing,js] of scripts){
     const source=['// ==UserScript==','// @name Lifecycle '+name,'// @grant none',
       '// @match '+origin+'/lifecycle*','// @run-at '+timing,'// ==/UserScript==',js].join('\n');
     const bytes=new TextEncoder().encode(source).buffer;
     const plan=await reviewNativeScript(bytes,origin);
     ids.push(await activateReviewedNativeScript({api:chrome.userScripts,permissions:chrome.permissions,
       bytes,expectedDigest:plan.digest,origin}));
   }
   return ids;
 },lifecycleScripts);
 const lifecycleURL='http://127.0.0.1:'+port+'/lifecycle';
 assert.equal((await inert.goto(lifecycleURL)).status(),200);
 await inert.locator('html[data-parser-probe=passed][data-early="loading:false"][data-parsed=true][data-idle=true]')
   .waitFor({state:'attached',timeout:3500});
 const frame=inert.frameLocator('iframe').locator('html');
 await frame.getAttribute('data-parser-probe').then(value=>assert.equal(value,'passed'));
 for(const [name] of lifecycleScripts)assert.equal(await frame.getAttribute('data-'+name),null);
 await control.evaluate(ids=>chrome.userScripts.unregister({ids}),lifecycleIds);
 assert.equal((await inert.goto(lifecycleURL)).status(),200);
 await inert.locator('#parser-tail').waitFor({state:'attached'});
 for(const [name] of lifecycleScripts)assert.equal(await inert.locator('html').getAttribute('data-'+name),null);
 console.log('Native Workshop lifecycle: document-start observes the first inline page event; document-end and document-idle see parsed DOM; matching iframe stays inactive.');

 const infoSlot=await control.evaluate(async()=>{
   const {reviewNativeScript,activateReviewedNativeScript}=await import('/runner.mjs');
   const origin='http://127.0.0.1';
   const source=['// ==UserScript==','// @name Metadata fixture','// @version 7.2','// @namespace proof',
     '// @grant GM.info','// @grant GM_info','// @match '+origin+'/lifecycle*','// @run-at document-start',
     '// ==/UserScript==',
     'document.addEventListener("workshop-parser-start",()=>{ const meta=GM.info;',
     'document.documentElement.dataset.scopedInfo=[meta===GM_info,meta.script.name,meta.script.version,',
     'meta.script.runAt,meta.scriptWillUpdate,Object.isFrozen(meta.script.matches),typeof GM.addStyle].join(":"); },{once:true});'
   ].join('\n');
   const bytes=new TextEncoder().encode(source).buffer;
   const plan=await reviewNativeScript(bytes,origin);
   return activateReviewedNativeScript({api:chrome.userScripts,permissions:chrome.permissions,
     origin,bytes,expectedDigest:plan.digest});
 });
 await inert.goto(lifecycleURL);
 await inert.locator('html[data-scoped-info="true:Metadata fixture:7.2:document-start:false:true:undefined"]')
   .waitFor({state:'attached',timeout:3500});
 assert.deepEqual(await inert.evaluate(()=>[typeof globalThis.GM,typeof globalThis.GM_info]),['undefined','undefined']);
 assert.equal(await frame.getAttribute('data-scoped-info'),null);
 await control.evaluate(id=>chrome.userScripts.unregister({ids:[id]}),infoSlot);
 console.log('Native companion metadata: both declared info APIs expose exact read-only script metadata at document start, never in the page or matching iframe.');

 const logSource=['// ==UserScript==','// @name Local log compatibility fixture',
   '// @match http://127.0.0.1/lifecycle*','// @grant GM_log','// @run-at document-start',
   '// ==/UserScript==','GM_log("MediaForge scoped local console fixture");',''].join('\r\n');
 const logPreview=await context.newPage();
 await logPreview.goto('chrome-extension://'+id+'/preview.html');
 await logPreview.getByLabel('Choose a local userscript',{exact:true}).setInputFiles({
   name:'log.user.js',mimeType:'text/javascript',buffer:Buffer.from(logSource)});
 await logPreview.getByText('GM_log (browser console only)',{exact:true}).waitFor();
 let consoleHits=0;
 const observeLog=message=>{if(message.text()==='MediaForge scoped local console fixture')consoleHits++;};
 inert.on('console',observeLog);
 await inert.goto(lifecycleURL);await inert.locator('#parser-tail').waitFor({state:'attached'});
 assert.equal(consoleHits,0,'review does not log or run the script');
 await logPreview.getByRole('button',{name:'Register reviewed script',exact:true}).click();
 await logPreview.getByText('Registered for the approved paths. Only new page loads will run it.',{exact:true}).waitFor();
 const [savedLog]=await Promise.all([logPreview.waitForEvent('download'),
     logPreview.getByRole('button',{name:'Download registered original',exact:true}).click()]);
 assert.deepEqual(await fs.readFile(await savedLog.path()),Buffer.from(logSource));
 const [message]=await Promise.all([
   inert.waitForEvent('console',{predicate:msg=>msg.text()==='MediaForge scoped local console fixture'}),
   inert.goto(lifecycleURL)]);
 assert.equal(message.type(),'log');
 await frame.getAttribute('data-parser-probe');
 assert.equal(consoleHits,1,'matching iframe must not log a second message');
 assert.equal(await inert.evaluate(()=>typeof globalThis.GM_log),'undefined');
 await inert.goto(target);
 assert.equal(consoleHits,1,'unmatched pages must not log');
 await logPreview.getByRole('button',{name:'Remove registration',exact:true}).click();
 await logPreview.getByText('Registration removed. New page loads will not run it.',{exact:true}).waitFor();
 await inert.goto(lifecycleURL);await inert.locator('#parser-tail').waitFor({state:'attached'});
 assert.equal(consoleHits,1,'removal stops logging on new page loads');
 inert.off('console',observeLog);
 await logPreview.close();
 console.log('Native companion console API: declared GM_log wrote one local browser message without page-global access, networking or extra permissions.');


 const styleSource=['// ==UserScript==','// @name Local style compatibility fixture',
   '// @match http://127.0.0.1/lifecycle*','// @grant GM_addStyle','// @grant GM.addStyle','// @run-at document-end',
   '// ==/UserScript==','"use strict";',
   `(async () => {
     const style=GM_addStyle('#parser-tail{color:rgb(11, 22, 33)}');
     const modern = GM.addStyle('#parser-tail{font-weight:800}');
     document.documentElement.dataset.stylesReady=String(style instanceof HTMLStyleElement &&
       modern instanceof Promise && await modern instanceof HTMLStyleElement);
   })();`,''].join('\r\n');
 const stylePreview=await context.newPage();
 await stylePreview.goto('chrome-extension://'+id+'/preview.html');
 await stylePreview.getByLabel('Choose a local userscript',{exact:true}).setInputFiles({
   name:'style.user.js',mimeType:'text/javascript',buffer:Buffer.from(styleSource)});
 await stylePreview.getByText('GM.addStyle, GM_addStyle (page styles only)',{exact:true}).waitFor();
 await inert.goto(lifecycleURL);
 assert.equal(await inert.locator('html').getAttribute('data-styles-ready'),null,'grant preview is not activation');
 await stylePreview.getByRole('button',{name:'Register reviewed script',exact:true}).click();
 await stylePreview.getByText('Registered for the approved paths. Only new page loads will run it.',{exact:true}).waitFor();
 const [originalStyles]=await Promise.all([stylePreview.waitForEvent('download'),
   stylePreview.getByRole('button',{name:'Download registered original',exact:true}).click()]);
 assert.deepEqual(await fs.readFile(await originalStyles.path()),Buffer.from(styleSource),
   'only original bytes, not helper code, round-trip');
 const styleSlot=await control.evaluate(async source=>{
   const {reviewNativeScript,replaceReviewedNativeScript}=await import('/runner.mjs');
   const origin='http://127.0.0.1',api=chrome.userScripts,permissions=chrome.permissions;
   const plan=await reviewNativeScript(new TextEncoder().encode(source).buffer,origin);
   const {id}=plan.registration;
   const nextBytes=new TextEncoder().encode(source.replace('// @grant GM.addStyle\r\n','')).buffer;
   const next=await reviewNativeScript(nextBytes,origin);
   let rejected=false;
   try{await replaceReviewedNativeScript({api,permissions,id,origin,bytes:nextBytes,
     expectedCurrentDigest:plan.digest,expectedDigest:next.digest});}
   catch(error){rejected=error.message.includes('changes the approved scope');}
   return {id,rejected};
 },styleSource);
 assert.equal(styleSlot.rejected,true,'grant changes cannot reuse approved slot update');
 await stylePreview.close();
 await inert.goto(lifecycleURL);
 await inert.locator('html[data-styles-ready=true]').waitFor({state:'attached',timeout:3500});
 const styleResult=await inert.locator('#parser-tail').evaluate(node=>[getComputedStyle(node).color,getComputedStyle(node).fontWeight,
   typeof globalThis.GM_addStyle,typeof globalThis.GM]);
 assert.deepEqual(styleResult,['rgb(11, 22, 33)','800','undefined','undefined'],'style APIs stay in the approved script world');
 assert.equal(await frame.getAttribute('data-styles-ready'),null,'iframe is not styled');
 const restricted=await inert.goto(lifecycleURL+'?block-style=1');
 assert.equal(restricted.headers()['content-security-policy'],"style-src 'none'");
 await inert.locator('html[data-styles-ready=true]').waitFor({state:'attached',timeout:3500});
 const pageStyle=await inert.locator('#parser-tail').evaluate(node=>{
   const style=document.createElement('style');
   style.textContent='#parser-tail{background-color:rgb(55, 66, 77)!important}';
   document.head.append(style);
   return getComputedStyle(node).backgroundColor;
 });
 assert.notEqual(pageStyle,'rgb(55, 66, 77)','the normal page world still has its original style policy');
 await inert.goto(target);
 assert.equal(await inert.locator('html').getAttribute('data-styles-ready'),null,'different path is not styled');
 await control.evaluate(id=>chrome.userScripts.unregister({ids:[id]}),styleSlot.id);
 await inert.goto(lifecycleURL);
 assert.equal(await inert.locator('html').getAttribute('data-styles-ready'),null,'removal stops styling on new loads');
 console.log('Native Workshop style APIs: both GM spellings style the real page, remain unavailable to page JavaScript, leave page-world CSP enforcement unchanged, skip frames and other paths, and preserve exact original bytes.');
 await assert.rejects(register(code+'\n// changed after review'),/reviewed script bytes changed/);
 const scriptId=await register();
 await positive();
 const second=code.replace('@name Native loopback fixture','@name Independent loopback fixture')
   .replace("globalThis.__mfgxNativeIsolation='primary';document.documentElement.dataset.nativeFixture='native';",
     "document.documentElement.dataset.nativeSecond='ready';document.addEventListener('mfgx-fixture-check',()=>{document.documentElement.dataset.nativeSecond=typeof globalThis.__mfgxNativeIsolation;});");
 const secondId=await control.evaluate(async source=>{
   const {reviewNativeScript,activateReviewedNativeScript}=await import('/runner.mjs');
   const origin='http://127.0.0.1',bytes=new TextEncoder().encode(source).buffer;
   const plan=await reviewNativeScript(bytes,origin);
   return activateReviewedNativeScript({api:chrome.userScripts,permissions:chrome.permissions,bytes,origin,expectedDigest:plan.digest});
 },second);
 assert.notEqual(secondId,scriptId);
 await positive();
 await inert.locator('html[data-native-second=ready]').waitFor({state:'attached',timeout:3500});
 assert.equal(await inert.evaluate(()=>typeof globalThis.__mfgxNativeIsolation),'undefined','no page-global exposure');
 await inert.evaluate(()=>document.dispatchEvent(new Event('mfgx-fixture-check')));
 await inert.locator('html[data-native-second=undefined]').waitFor({state:'attached',timeout:3500});
 await control.evaluate(async id=>{
   const {deactivateReviewedNativeScript}=await import('/runner.mjs');
   await deactivateReviewedNativeScript(chrome.userScripts,id);
 },secondId);
 await positive();
 assert.equal(await inert.locator('html').getAttribute('data-native-second'),null);
 console.log('Native Workshop: two approved scripts on the same page do not share globals; neither exposes its world to the page.');
 await negative(sibling);
 await negative(excluded);
 await negative(other);
 const edited=code.replace("dataset.nativeFixture='native'","dataset.nativeFixture='updated'");
 const changedScope=edited.replace('/allowed/*','/*');
 const transition=(current,next,interruptRead=false)=>control.evaluate(async ({scriptId,current,next,interruptRead})=>{
   const {reviewNativeScript,replaceReviewedNativeScript}=await import('/runner.mjs');
   const origin='http://127.0.0.1', encode=text=>new TextEncoder().encode(text).buffer;
   const a=await reviewNativeScript(encode(current),origin), b=await reviewNativeScript(encode(next),origin);
   const native=chrome.userScripts;
   let reads=0,writes=0;
   const api=interruptRead?{
     getWorldConfigurations:()=>native.getWorldConfigurations(),
     getScripts:async filter=>{
       if(++reads===2)throw Error('Simulated interruption to update readback');
       return native.getScripts(filter);
     },
     update:changes=>{
       if(++writes===2&&interruptRead==='remove')throw Error('Simulated refusal to restore the previous bytes');
       return native.update(changes);
     },
     unregister:filter=>native.unregister(filter),
   }:native;
   return navigator.locks.request('mfgx-native-rehearsal',()=>replaceReviewedNativeScript({
     api,permissions:chrome.permissions,id:scriptId,origin,
     expectedCurrentDigest:a.digest,expectedDigest:b.digest,bytes:encode(next),
   }));
 },{scriptId,current,next,interruptRead});
 await assert.rejects(transition(code,changedScope),/changes the approved scope/);
 await positive();
 const newer=await transition(code,edited);
 assert.equal(newer.id,scriptId);
 assert.equal(newer.changed,true);
 assert.equal(await marker(),'native','update must not mutate any already loaded document');
 await assert.rejects(transition(code,edited),/registered version changed/);
 await inert.goto(target);
 await inert.locator('html[data-native-fixture=updated]').waitFor({state:'attached'});
 await negative(excluded);
 const restored=await transition(edited,code);
 assert.equal(restored.id,scriptId);
 assert.equal(restored.digest,expectedDigest);
 await positive();
 assert.equal(await control.evaluate(async()=> (await chrome.userScripts.getScripts()).length),1);
 console.log('Native Workshop: reviewed update and exact rollback use a single registration; changed scope and stale versions are refused.');
 await assert.rejects(transition(code,edited,true),/previous version was restored/);
 await positive();
 await negative(excluded);
 assert.equal(await control.evaluate(async()=> (await chrome.userScripts.getScripts()).length),1);
 console.log('Native Workshop interrupted readback: real browser returned to the exact approved script, same scope and registration.');
 await assert.rejects(transition(code,edited,'remove'),/the script was removed/i);
 await negative(target);
 assert.deepEqual(await control.evaluate(()=>chrome.userScripts.getScripts()),[]);
 await register();
 await positive();
 console.log('Native Workshop failed recovery: the one real registration was removed; explicit retry was required before it ran again.');


 // Approval survives a missing registration, but is not itself active.
 // Explicit unregistration here exercises the cleared-registration state.
 // It is not a browser package-upgrade test.
 const receiptStates=async()=>control.evaluate(async ({scriptId,expectedDigest})=>{
   const {reviewedNativeRegistrationState}=await import('/runner.mjs');
   const receipt={id:scriptId,digest:expectedDigest,state:'approved',origin:'http://127.0.0.1'};
   const rows=[receipt,{...receipt,state:'draft'},{...receipt,state:'revoked'},{...receipt,state:'needs-review'}];
   const states=await Promise.all(rows.map(receipt=>reviewedNativeRegistrationState({
     api:chrome.userScripts,permissions:chrome.permissions,receipt,
   })));
   return states.map(report=>report.state);
 },{scriptId,expectedDigest});
 assert.deepEqual(await receiptStates(),['registered','draft','revoked','needs-review']);
 await control.evaluate(async id=>chrome.userScripts.unregister({ids:[id]}),scriptId);
 assert.deepEqual(await receiptStates(),['not-registered','draft','revoked','needs-review']);
 await negative(target);
 await negative(excluded);
 assert.deepEqual(await control.evaluate(()=>chrome.userScripts.getScripts()),[]);
 await register(); // Explicit reactivation of exact previously reviewed bytes.
 assert.deepEqual(await receiptStates(),['registered','draft','revoked','needs-review']);
 await positive();
 await negative(excluded);
 console.log('Native Workshop: cleared browser registration stays inactive despite an approved receipt; explicit exact reactivation passes.');
 await control.evaluate(async id=>{
   const {deactivateReviewedNativeScript}=await import('/runner.mjs');
   await deactivateReviewedNativeScript(chrome.userScripts,id);
 },scriptId);
 await negative(target);
 await register();
 await positive();
 await toggleConsent(details,toggle);
 await control.reload();
 assert.equal(await capability(),false);
 await negative(target);
 const preview=await context.newPage();
 await preview.setViewportSize({width:350,height:750});
 await preview.goto('chrome-extension://'+id+'/preview.html');
 const local=preview.getByLabel('Choose a local userscript',{exact:true});
 const visibleSource=Buffer.from((code+'\n// reviewed UTF-8 \u2603 in the visible UI').replaceAll('\n','\r\n'));
 await local.setInputFiles({name:'edited-fixture.user.js',mimeType:'text/javascript',buffer:visibleSource});
 await preview.getByText('Ready to review. No script has been run by selecting the file.',{exact:true}).waitFor();
 const registerButton=preview.getByRole('button',{name:'Register reviewed script',exact:true});
 assert.equal(await registerButton.isEnabled(),false);
 assert.equal(await preview.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await toggleConsent(details,toggle);
 await preview.getByRole('button',{name:'Check browser access',exact:true}).click();
 await preview.waitForFunction(()=>document.getElementById('consent-status').textContent.startsWith('Browser access is available')||
   document.getElementById('consent-status').textContent.startsWith('A reviewed script'));
 const remove=preview.getByRole('button',{name:'Remove registration',exact:true});
 if(await remove.count())await remove.click();
 const expectedField=preview.getByLabel('Expected SHA-256 (optional)',{exact:true});
 await expectedField.fill('0'.repeat(64));
 await local.setInputFiles({name:'edited-fixture.user.js',mimeType:'text/javascript',buffer:visibleSource});
 await preview.getByText('The file does not match the expected SHA-256. Nothing was registered.',{exact:true}).waitFor();
 assert.equal(await registerButton.isEnabled(),false);
 assert.deepEqual(await control.evaluate(()=>chrome.userScripts.getScripts()),[]);
 await expectedField.fill('');
 const malformed=Buffer.concat([visibleSource,Buffer.from('\r\nconst privateBrokenDeclaration = ;')]);
 await local.setInputFiles({name:'broken-fixture.user.js',mimeType:'text/javascript',buffer:malformed});
 await preview.getByText(/^Classic JavaScript syntax error at line \d+, column \d+\. Nothing was registered\.$/).waitFor();
 assert.equal(await registerButton.isEnabled(),false);
 assert.equal(await preview.locator('#receipt').isVisible(),false);
 assert.doesNotMatch(await preview.locator('#review-status').textContent(),/privateBrokenDeclaration/);
 assert.deepEqual(await control.evaluate(()=>chrome.userScripts.getScripts()),[]);
 const reviewedDigest=createHash('sha256').update(visibleSource).digest('hex');
 await expectedField.fill(reviewedDigest.toUpperCase());
 await local.setInputFiles({name:'edited-fixture.user.js',mimeType:'text/javascript',buffer:visibleSource});
 await preview.getByText('File matches the expected SHA-256. Review the scope before registering.',{exact:true}).waitFor();
 assert.deepEqual(await control.evaluate(()=>chrome.userScripts.getScripts()),[],'a matching fingerprint is not consent to register');
 await expectedField.fill('0'.repeat(64));
 assert.equal(await registerButton.isEnabled(),false,'changing the expected digest clears prior review');
 await expectedField.fill(reviewedDigest);
 await local.setInputFiles({name:'edited-fixture.user.js',mimeType:'text/javascript',buffer:visibleSource});
 await preview.getByText('File matches the expected SHA-256. Review the scope before registering.',{exact:true}).waitFor();
 console.log('Native companion handoff: wrong digest refused, exact match only unlocks separate review, editing clears it.');
 await registerButton.click();
 await preview.getByText('Registered for the approved paths. Only new page loads will run it.',{exact:true}).waitFor();
 const [registeredFile]=await Promise.all([preview.waitForEvent('download'),
   preview.getByRole('button',{name:'Download registered original',exact:true}).click()]);
 assert.equal(registeredFile.suggestedFilename(),'mediaforge-'+createHash('sha256').update(visibleSource).digest('hex').slice(0,12)+'.user.js');
 assert.deepEqual(await fs.readFile(await registeredFile.path()),visibleSource);
 assert.equal(await control.evaluate(async()=> (await chrome.userScripts.getScripts()).length),1);
 console.log('Native companion registered original: browser download matches reviewed bytes and keeps the registration unchanged.');
 await local.setInputFiles({name:'broken-replacement.user.js',mimeType:'text/javascript',buffer:malformed});
 await preview.getByText(/^Classic JavaScript syntax error at line /).waitFor();
 assert.equal(await preview.getByRole('button',{name:'Apply reviewed replacement',exact:true}).isEnabled(),false);
 assert.equal(await control.evaluate(async()=> (await chrome.userScripts.getScripts()).length),1);
 console.log('Native companion syntax guard: invalid local files cannot register or replace a valid existing script.');

 await positive();
 await negative(excluded);
 await positive();
 await preview.getByRole('button',{name:'Pause script',exact:true}).click();
 await preview.getByText('Script paused. New page loads will not run it; site access is unchanged.',{exact:true}).waitFor();
 assert.equal(await marker(),'native','Pausing cannot undo changes to an already-open page');
 await negative(target);
 assert.deepEqual(await control.evaluate(()=>chrome.userScripts.getScripts()),[]);
 assert.equal(await control.evaluate(()=>chrome.permissions.contains({origins:['http://127.0.0.1/*']})),true);
 await toggleConsent(details,toggle);
 await preview.reload();
 await preview.getByText('Saved copy; registration could not be checked',{exact:true}).waitFor();
 assert.equal(await preview.getByRole('button',{name:'Discard paused copy',exact:true}).isEnabled(),true);
 await toggleConsent(details,toggle);
 await preview.reload();
 const resume=preview.getByRole('button',{name:'Resume reviewed script',exact:true});
 await resume.waitFor();
 assert.equal(await resume.isEnabled(),false);
 await negative(target);
 const savedCopy=await preview.evaluate(()=>localStorage.getItem('mfgx-native-paused-v1'));
 await preview.evaluate(raw=>{
   const record=JSON.parse(raw);
   localStorage.setItem('mfgx-native-paused-v1',JSON.stringify({...record,code:record.code+'\n// changed'}));
 },savedCopy);
 const reviewPaused=preview.getByRole('button',{name:'Review paused script',exact:true});
 await reviewPaused.click();
 await preview.getByText('The paused copy failed its integrity check. It will not run.',{exact:true}).waitFor();
 assert.equal(await resume.isEnabled(),false);
 await negative(target);
 await preview.evaluate(raw=>localStorage.setItem('mfgx-native-paused-v1',raw),savedCopy);
 await reviewPaused.click();
 await preview.getByText('Confirm the saved paths and fingerprint before resuming.',{exact:true}).waitFor();
 assert.equal(await preview.locator('#digest').textContent(),createHash('sha256').update(visibleSource).digest('hex'));
 await negative(target);
 await resume.click();
 await preview.getByText('Script resumed. Only new page loads will run it.',{exact:true}).waitFor();
 await positive();
 await negative(excluded);
 assert.equal(await preview.evaluate(()=>localStorage.getItem('mfgx-native-paused-v1')),null);
 const resumedSource=await control.evaluate(async()=> (await chrome.userScripts.getScripts())[0].js[0].code);
 assert.deepEqual(Buffer.from(resumedSource),visibleSource);
 console.log('Native companion pause: real registration stopped, original survives reload, corrupt copy stayed inactive, and explicit review restored the exact same bytes and scope.');
 const secondPreview=await context.newPage();
 await secondPreview.goto(preview.url());
 const secondSource=secondPreview.getByLabel('Choose a local userscript',{exact:true});
 await secondSource.setInputFiles({name:'stale-local.user.js',mimeType:'text/javascript',buffer:visibleSource});
 await secondPreview.waitForFunction(()=>!document.getElementById('activate').disabled&&document.getElementById('activate').textContent==='Apply reviewed replacement');
 await positive();
 await preview.getByRole('button',{name:'Stop Workshop scripts',exact:true}).click();
 await preview.getByText('Safe mode is on. New loads are stopped. Any saved script needs review before it can run.',{exact:true}).waitFor();
 assert.equal(await marker(),'native','An open page is not retroactively changed');
 await negative(target);
 assert.deepEqual(await control.evaluate(()=>chrome.userScripts.getScripts()),[]);
 assert.equal(await control.evaluate(()=>chrome.permissions.contains({origins:['http://127.0.0.1/*']})),true);
 await secondPreview.waitForFunction(()=>document.getElementById('activate').disabled&&document.getElementById('receipt').hidden);
 await preview.reload();
 await preview.getByText('Safe mode is active. Leave it explicitly before reviewing or registering a script.',{exact:true}).waitFor();
 const checkSaved=preview.getByRole('button',{name:'Review paused script',exact:true});
 await checkSaved.click();
 await preview.getByText('Confirm the saved paths and fingerprint before resuming.',{exact:true}).waitFor();
 assert.equal(await resume.isEnabled(),false,'Reviewing a local copy does not exit safe mode');
 const leaveSafe=preview.getByRole('button',{name:'Leave safe mode',exact:true});
 await leaveSafe.click();
 await preview.getByText('Safe mode is off. No script was restored.',{exact:true}).waitFor();
 await negative(target);
 assert.equal(await resume.isEnabled(),false,'Leaving safe mode invalidates old review and does not resume');
 await checkSaved.click();
 const resumeDigest=createHash('sha256').update(visibleSource).digest('hex');
 await preview.waitForFunction(expected=>document.getElementById('digest').textContent===expected, resumeDigest);
 assert.equal(await preview.locator('#digest').textContent(),resumeDigest);
 await resume.click();
 await preview.getByText('Script resumed. Only new page loads will run it.',{exact:true}).waitFor();
 await positive();
 await negative(excluded);
 assert.deepEqual(Buffer.from(await control.evaluate(async()=> (await chrome.userScripts.getScripts())[0].js[0].code)),visibleSource);
 await secondPreview.close();
 console.log('Native Workshop emergency stop: no new injection or stale-tab approval; explicit exit and review preserved exact bytes.');
 const apply=preview.getByRole('button',{name:'Apply reviewed replacement',exact:true});
 await local.setInputFiles({name:'replacement.user.js',mimeType:'text/javascript',buffer:Buffer.from(edited)});
 await preview.getByText('Ready to review. No script has been run by selecting the file.',{exact:true}).waitFor();
 assert.match(await preview.locator('#prior-digest').textContent(),/^[a-f0-9]{64}$/);
 await positive();
 await preview.evaluate(()=>{
   const write=Storage.prototype.setItem;
   globalThis.restoreWrite=()=>{Storage.prototype.setItem=write;delete globalThis.restoreWrite;};
   Storage.prototype.setItem=function(key,value){
     if(key==='mfgx-native-restore-v1')throw new DOMException('Fixture rollback storage refused','QuotaExceededError');
     return write.call(this,key,value);
   };
 });
 await apply.click();
 await preview.getByText('Fixture rollback storage refused',{exact:true}).waitFor();
 await positive();
 assert.equal(await preview.evaluate(()=>localStorage.getItem('mfgx-native-restore-v1')),null);
 await preview.evaluate(()=>globalThis.restoreWrite());
 await apply.click();
 await preview.getByText('Reviewed replacement applied. Only new page loads will run it.',{exact:true}).waitFor();
 await inert.goto(target);
 await inert.locator('html[data-native-fixture=updated]').waitFor({state:'attached'});
 const restoreRaw=await preview.evaluate(()=>localStorage.getItem('mfgx-native-restore-v1'));
 const oldDigest=createHash('sha256').update(visibleSource).digest('hex');
 assert.equal(JSON.parse(restoreRaw)[0].previousDigest,oldDigest);
 await preview.reload();
 const rollback=preview.getByRole('button',{name:'Review previous version',exact:true});
 await rollback.waitFor();
 await preview.evaluate(data=>{
   const rows=JSON.parse(data);
   rows[0].code+='\n// changed after approval';
   localStorage.setItem('mfgx-native-restore-v1',JSON.stringify(rows));
 },restoreRaw);
 await rollback.click();
 await preview.getByText('The previous version failed its integrity check. Nothing changed.',{exact:true}).waitFor();
 await inert.goto(target);
 await inert.locator('html[data-native-fixture=updated]').waitFor({state:'attached'});
 await preview.evaluate(raw=>localStorage.setItem('mfgx-native-restore-v1',raw),restoreRaw);
 await rollback.click();
 await preview.getByText('Compare the fingerprints above. Nothing changes until you restore the reviewed version.',{exact:true}).waitFor();
 assert.equal(await preview.locator('#digest').textContent(),oldDigest);
 const restorePrevious=preview.getByRole('button',{name:'Restore reviewed version',exact:true});
 await preview.evaluate(()=>localStorage.removeItem('mfgx-native-restore-v1'));
 await restorePrevious.click();
 await preview.getByText('The previous version changed. Review it again before restoring.',{exact:true}).waitFor();
 await inert.goto(target);
 await inert.locator('html[data-native-fixture=updated]').waitFor({state:'attached'});
 await preview.evaluate(raw=>localStorage.setItem('mfgx-native-restore-v1',raw),restoreRaw);
 await preview.getByRole('button',{name:'Check browser access',exact:true}).click();
 await rollback.click();
 await preview.getByText('Compare the fingerprints above. Nothing changes until you restore the reviewed version.',{exact:true}).waitFor();
 await restorePrevious.click();
 await preview.getByText('Previous reviewed version restored. Only new page loads will run it.',{exact:true}).waitFor();
 await positive();
 const exact=await control.evaluate(async()=> (await chrome.userScripts.getScripts())[0].js.at(-1).code);
 assert.deepEqual(Buffer.from(exact),visibleSource);
 assert.equal((await control.evaluate(()=>chrome.userScripts.getScripts())).length,1);
 await preview.reload();
 await remove.click();
 await preview.getByText('Registration removed. New page loads will not run it.',{exact:true}).waitFor();
 assert.equal(await preview.evaluate(()=>localStorage.getItem('mfgx-native-restore-v1')),null);
 console.log('Native companion rollback: reviewed previous bytes survive reload; denied storage, corrupt and withdrawn copies never replace the running version.');
 await negative(target);
 console.log('Workshop rehearsal UI: choose file, safe default, explicit registration, reload, and verified removal in '+(edgeUI?'Edge':'Chromium')+'.');
 await register();
 await positive();
 await assert.rejects(control.evaluate(async()=>{
   const {revokeReviewedSite}=await import('/runner.mjs');
   return revokeReviewedSite({api:chrome.userScripts,permissions:chrome.permissions,origin:'http://127.0.0.1'});
 }));
 await negative(target);
 assert.deepEqual(await control.evaluate(()=>chrome.userScripts.getScripts()),[]);
 console.log('Scoped companion revocation: real registration removed even when the browser refused to release its test-only required grant.');
 // A second isolated profile has no required host permissions at all.
 // Do not synthesize acceptance of a browser permission prompt.
 await context.close();
 context=undefined;
 const optional=path.join(fixture,'optional-extension');
const packer=fileURLToPath(new URL('./package_workshop_companion.py',import.meta.url));
 execFileSync(process.env.MFGX_PYTHON || 'python',['-B',packer,optional,'http://127.0.0.1','--fixture-loopback']);
 const manifest=JSON.parse(await fs.readFile(path.join(optional,'manifest.json'),'utf8'));
 assert.deepEqual(manifest.permissions,['userScripts']);
 assert.deepEqual(manifest.optional_host_permissions,['http://127.0.0.1/*']);
 assert.equal(manifest.host_permissions,undefined);
 context=await chromium.launchPersistentContext(path.join(fixture,'optional-profile'),{
   headless:true,...(process.env.CHROMIUM?{executablePath:process.env.CHROMIUM}:{channel:'chromium'}),
   args:['--disable-extensions-except='+optional,'--load-extension='+optional]
 });
 const companionWorker=w=>new URL(w.url()).pathname==='/companion.js';
 const optWorker=context.serviceWorkers().find(companionWorker)||
   await context.waitForEvent('serviceworker',{predicate:companionWorker,timeout:10000});
 const optionId=new URL(optWorker.url()).host;
 const optionDetails=await context.newPage();
 const optionToggle=await openDetails(optionDetails,optionId,manifest.name);
 await toggleConsent(optionDetails,optionToggle);
 const optionPreview=await context.newPage();
 await optionPreview.goto('chrome-extension://'+optionId+'/preview.html');
 assert.equal(await optionPreview.locator('#scope-site').textContent(),'http://127.0.0.1');
 const grant=optionPreview.getByRole('button',{name:'Ask for site access',exact:true});
 const run=optionPreview.getByRole('button',{name:'Register reviewed script',exact:true});
 await optionPreview.getByText(/^No site access for/).waitFor();
 assert.equal(await grant.isEnabled(),false,'no browser prompt before a reviewed source');
 await optionPreview.getByLabel('Choose a local userscript',{exact:true}).setInputFiles({
   name:'optional.user.js',mimeType:'text/javascript',buffer:Buffer.from(code)
 });
 await optionPreview.getByText(/^Ready to review/).waitFor();
 assert.equal(await run.isEnabled(),false,'registration must not reuse other media permissions');
 assert.equal(await grant.isEnabled(),true,'a separate gesture can ask for the exact site');
 assert.equal(await optionPreview.evaluate(async()=>chrome.permissions.contains({origins:['http://127.0.0.1/*']})),false);
 await grant.click();
 const outcome=optionPreview.locator('#outcome');
 await outcome.filter({hasText:/access.*Nothing has run/}).waitFor({timeout:3000}).catch(()=>{});
 const outcomeText=await outcome.textContent();
 const browserGranted=await optionPreview.evaluate(()=>chrome.permissions.contains({origins:['http://127.0.0.1/*']}));
 const registrations=await optionPreview.evaluate(()=>chrome.userScripts.getScripts());
 assert.deepEqual(registrations,[],'site permission alone never registers a script');
 if(!browserGranted) {
   assert.equal(await run.isEnabled(),false,'dismissed or pending permission must keep registration off');
 } else {
   assert.match(outcomeText,/Site access granted/);
   await optionPreview.getByRole('button',{name:'Revoke site access',exact:true}).click();
   await optionPreview.getByText(/^Site access revoked and registrations removed/).waitFor();
   await optionPreview.getByText(/^No site access for/).waitFor();
   assert.equal(await run.isEnabled(),false);
 }
 console.log('Workshop optional host: explicit browser request, no automatic registration; observed '+(browserGranted?'grant then revocation':outcomeText?'refusal':'pending prompt')+'.');
 console.log('Native browser userscript fixture: default-off, explicit browser enable, exact host/path, unregister, and browser revocation verified.');
} finally{
 await context?.close();
 if(server?.listening)await new Promise(resolve=>server.close(resolve));
 // Delete only this invocation's directory, after browsers and the server stop.
 // Older directories in the artifact root are not ours to clean up.
 const ownFixture=await fs.realpath(fixture);
 assert.equal(path.dirname(ownFixture),parent);
 assert.match(path.basename(ownFixture),/^userscripts-native-[a-z0-9]+$/iu);
 await fs.rm(ownFixture,{recursive:true,force:false,maxRetries:3});
}
