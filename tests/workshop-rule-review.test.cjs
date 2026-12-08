'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const modulePromise=import('../src/workshop/pagetual-rule-review.mjs');
const row={name:'First-party example',url:'^https://example.invalid/',nextLink:'a[rel=next]',pageElement:'main>article'};
test('inert shape is distinct from executable hooks, unknown features and malformed rows',async()=>{
 const {inspectRuleCollection}=await modulePromise;
 const result=inspectRuleCollection('\uFEFF'+JSON.stringify([row,{...row,nextLinkByJs:'do not run this'}, {...row,history:true}, null,{...row,nextLink:4}]));
 assert.equal(result.status,'reviewed');
 assert.deepEqual(result.counts,{candidate:1,original:1,review:1,invalid:2});
 assert.deepEqual(result.rows[1].fields,['nextLinkByJs']);
 assert.deepEqual(result.rows[2].fields,['history']);
 assert.equal(Object.hasOwn(result.rows[0],'url'),false);
 assert.ok(!JSON.stringify(result).includes('do not run this'));
});
test('refuses over-budget, malformed, non-array and BOM-only input without emitting a partial list',async()=>{
 const {inspectRuleCollection,MAX_RULE_FILE_BYTES}=await modulePromise;
 const inputs=[[null,'too-large'],[' '.repeat(MAX_RULE_FILE_BYTES+1),'too-large'],['[','invalid-json'],['{}','expected-list'],
  [JSON.stringify(Array(1001).fill(null)),'too-many'],['\uFEFF','invalid-json']];
 for (const [input,status] of inputs) assert.deepEqual(inspectRuleCollection(input),{status});
});
test('refuses oversized fields and never treats an undeclared or typed hook as accepted data',async()=>{
 const {inspectRuleCollection}=await modulePromise;
 const data=inspectRuleCollection(JSON.stringify([{...row,pageElement:'a'.repeat(2049)},{...row,pageInit:[]},{...row,action:'native'}]));
 assert.deepEqual(data.counts,{candidate:0,original:0,review:2,invalid:1});
});
