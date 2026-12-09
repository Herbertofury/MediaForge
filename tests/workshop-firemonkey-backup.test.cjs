'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fixture=(name,term='\n')=>['// ==UserScript==','// @name '+name,'// @namespace fixture.invalid/firemonkey',
  '// @match https://example.invalid/unused/*','// ==/UserScript==','// keep café',''].join(term);
const settings=()=>({autoUpdateInterval:0,sync:false,counter:true,globalExclude:'',cspExclude:'',
  template:{js:'ignore private template',css:''}});
const file=d=>new Blob([JSON.stringify(d)],{type:'application/json'});
const entry=(name,js)=>({name,js,css:'',enabled:true,storage:{discard:'private fixture data'}});
test('FireMonkey prefs import only exact scripts and count excluded styles',async()=>{
  const {previewInactiveBackup}=await import('../src/workshop/local-library.mjs');
  const one=fixture('One','\r\n'),two=fixture('Two','\n');
  const result=await previewInactiveBackup(file({...settings(),_One:entry('One',one),_Two:entry('Two',two),
    _Style:{name:'Style',enabled:true,css:'body { color: red; }'}}));
  assert.equal(result.source,'firemonkey');
  assert.equal(result.omittedStyles,1);
  assert.deepEqual(result.copies.map(row=>new TextDecoder().decode(row.bytes)),[one,two]);
  assert.ok(result.copies.every(row=>!Object.hasOwn(row.entry,'enabled')&&!Object.hasOwn(row.entry,'storage')));
  assert.doesNotMatch(JSON.stringify(result),/private fixture|private template|color: red/);
});
test('FireMonkey prefs reject ambiguous entries, duplicates, and Unicode loss before returning copies',async()=>{
  const {previewInactiveBackup}=await import('../src/workshop/local-library.mjs');
  const one=fixture('One');
  await assert.rejects(previewInactiveBackup(file({_One:entry('One',one)})),/Unsupported Workshop backup/);
  await assert.rejects(previewInactiveBackup(file({...settings(),_One:{...entry('One',one),css:'body{color:red}'}})),/ambiguous/);
  await assert.rejects(previewInactiveBackup(file({...settings(),_One:entry('One',one),_Other:entry('Other',one)})),/duplicate script identity/);
  await assert.rejects(previewInactiveBackup(file({...settings(),_One:entry('One',one+'\uD800')})),/invalid Unicode/);
  await assert.rejects(previewInactiveBackup(file({...settings(),_Style:{name:'Style',enabled:false,css:'body {}'}})),/no userscript originals/);
  const raw=JSON.stringify({...settings(),_One:entry('One',one)});
  await assert.rejects(previewInactiveBackup(new Blob([raw.slice(0,-1)+',"_One":{}}'])),/duplicate JSON fields/);
});
