'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {runInNewContext}=require('node:vm');
const {readyPackagedWorker,unpackedExtensionId}=require('../tools/content-frame-settings-browser.cjs');
const id='abcdefghijklmnopabcdefghijklmnop';
const manifest={name:'MediaForge Fixture',version:'1.0',background:{service_worker:'src/background.js'}};
const chrome={runtime:{id,onMessage:{addListener(){}},getManifest:()=>manifest},storage:{local:{set(){}}}};
const path='chrome-extension://'+id+'/src/background.js';

test('a URL-visible worker does not count until this exact packaged extension API is ready',async()=>{
  const states=[{}, {...chrome,runtime:{...chrome.runtime,getManifest:()=>({...manifest,name:'Unrelated'})}},
    {...chrome,storage:{}},chrome];
  let observations=0;
  const worker={url:()=>path,evaluate:(fn,input)=>Promise.resolve(
    runInNewContext('('+fn.toString()+')(input)',{chrome:states[observations++],input}))};
  assert.throws(()=>runInNewContext('chrome.runtime.onMessage',{chrome:{}}),{name:'TypeError'});
  const unrelated={url:()=>path.replace(id,"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"),evaluate:()=>assert.fail("Wrong ID was probed")};
  assert.equal(await readyPackagedWorker({serviceWorkers:()=>[unrelated,worker]},manifest,id,{timeout:1000,interval:1}),worker);
  assert.equal(observations,states.length);
});

test('the fixture fails closed if a discovered worker never answers its readiness probe',async()=>{
  const stuck={url:()=>path,evaluate:()=>new Promise(()=>{})};
  await assert.rejects(readyPackagedWorker({serviceWorkers:()=>[stuck]},manifest,id,{timeout:30,interval:1}),
    /did not expose its runtime and storage APIs/u);
});

test('keyless package identity is stable across Windows drive-letter case and changes with the directory',()=>{
  const lowercase='c:\Fixture\Runtime';
  const uppercase='C:\Fixture\Runtime';
  assert.equal(unpackedExtensionId(lowercase,'win32'),unpackedExtensionId(uppercase,'win32'));
  assert.match(unpackedExtensionId('/fixture/runtime','linux'),/^[a-p]{32}$/u);
  assert.notEqual(unpackedExtensionId('/fixture/runtime','linux'),unpackedExtensionId('/fixture/other','linux'));
});
