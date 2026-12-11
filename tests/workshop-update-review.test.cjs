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

test('same-identity updates disclose changed @require integrity declarations only',async()=>{
 const {compareUserscriptMetadata}=await import('../src/workshop/script-metadata.js');
 const url='https://example.invalid/shared.js?channel=stable';
 const pin='ab'.repeat(32),different='cd'.repeat(32);
 const b64=Buffer.from(pin,'hex').toString('base64');
 const oldDecl='@require '+url+'#sha256='+pin;
 const current=header('@namespace synthetic-update','@version 1',oldDecl,oldDecl);
 const proposed=(decl)=>header('@namespace synthetic-update','@version 2',decl,decl);
 for(const [target,checksum] of [
  [url,'proposed-no-fragment'],
  [url+'#sha256='+different,'different-sha256'],
  [url+'#sha256-'+b64,'same-sha256'],
 ]){
  const report=compareUserscriptMetadata(current,proposed('@require '+target));
  assert.equal(report.identityChanged,false);
  assert.equal(report.sharedDeclarations,null);
  assert.deepEqual(report.requireFragmentReview,{count:1,rows:[{current:1,proposed:1,checksum}]});
 }
 for(const target of [url+'#sha256='+pin,url.replace('stable','beta')]){
  assert.equal(compareUserscriptMetadata(current,proposed('@require '+target)).requireFragmentReview,undefined);
 }
 const mixed=header('@namespace synthetic-update','@version 2','@require '+url,oldDecl);
 assert.deepEqual(compareUserscriptMetadata(current,mixed).requireFragmentReview,{count:1,rows:[{current:1,proposed:1}]});
 assert.equal(globalThis.neverRun,undefined);
});
