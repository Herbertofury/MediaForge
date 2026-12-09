const assert = require('node:assert/strict');
const test = require('node:test');
const header = (...lines) => ['// ==UserScript==','// @name Example', ...lines.map(line=>'// '+line),'// ==/UserScript==','globalThis.neverRun = true;'].join('\n');

test('update review flags added scope, removed exclusions, reordered dependencies and opaque declarations',async()=>{
 const {compareUserscriptMetadata}=await import('../src/workshop/script-metadata.js');
 const current=header('@version 1','@match https://example.invalid/a/*','@exclude https://example.invalid/a/private','@require https://example.invalid/one','@require https://example.invalid/two','@private-test safe');
 const proposed=header('@version 2','@match https://example.invalid/*','@require https://example.invalid/two','@require https://example.invalid/one','@grant GM_download','@private-test changed');
 const report=compareUserscriptMetadata(current,proposed);
 assert.equal(report.status,'compared');
 assert.deepEqual(report.changes.filter(x=>x.review).map(x=>x.key),['exclude','grant','match','private-test','require']);
 assert.deepEqual(report.changes[0].after,[]);
 assert.deepEqual(report.unknown,['private-test']);
 assert.equal(report.identityChanged,false);
 assert.equal(report.changes.find(x=>x.key==='version').review,false);
 assert.equal(globalThis.neverRun,undefined);
});

test('update review rejects malformed and bounded inputs and reports literal identity changes',async()=>{
 const {compareUserscriptMetadata,MAX_USERSCRIPT_LENGTH}=await import('../src/workshop/script-metadata.js');
 const valid=header('@namespace alpha','@version 1');
 assert.deepEqual(compareUserscriptMetadata(valid,header('@grant none','@grant GM_download')),{status:'unavailable',side:'proposed',reason:'malformed'});
 assert.deepEqual(compareUserscriptMetadata('Z'.repeat(MAX_USERSCRIPT_LENGTH+1),valid),{status:'unavailable',side:'current',reason:'too-large'});
 const second=header('@namespace beta','@version 1');
 assert.equal(compareUserscriptMetadata(valid,second).identityChanged,true);
 assert.deepEqual(compareUserscriptMetadata(valid,valid).changes,[]);
});

test('compares only literal declarations for different identities, without extending site scope',async()=>{
 const {compareUserscriptMetadata}=await import('../src/workshop/script-metadata.js');
 const first=header('@namespace first','@match https://example.invalid/*','@match https://example.invalid/*',
  '@include https://example.invalid/docs/*','@require https://example.invalid/library.js#one',
  '@require https://example.invalid/common.js','@exclude https://example.invalid/private/*');
 const other=header('@namespace second','@match https://example.invalid/*',
  '@match https://example.invalid/docs/*','@include https://example.invalid/docs/*','@require https://example.invalid/library.js#two',
  '@require https://example.invalid/common.js','@exclude https://example.invalid/private/*');
 const tested=compareUserscriptMetadata(first,other);
 assert.equal(tested.identityChanged,true);
 assert.deepEqual(tested.sharedDeclarations,{match:1,include:1,require:1});
 assert.equal(compareUserscriptMetadata(first,first).sharedDeclarations,null);
});
