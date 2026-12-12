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
test('stages only a simple next anchor with its exact clean example address',async()=>{
 const {inspectRuleCollection}=await modulePromise;
 const exact={...row,example:'https://example.invalid/chapter/one',nextLink:'a.next'};
 const data=inspectRuleCollection(JSON.stringify([exact,
   {...exact,example:exact.example+'?tracking=1'},{...exact,example:exact.example+'#'},
   {...exact,example:'https://user:secret@example.invalid/chapter/one'},
   {...exact,nextLink:'[href]'},{...exact,pageInit:'not data'},
   {...exact,example:'file:///local/private'},{...exact,nextLink:'a.next b'}]));
 assert.deepEqual(data.rows[0].nextLinkExample,{example:exact.example,selector:'a.next'});
 assert.ok(data.rows.slice(1).every(row=>!row.nextLinkExample));
 assert.equal(Object.hasOwn(data.rows[0],'pageElement'),false);
 assert.equal(Object.hasOwn(data.rows[0],'url'),false);
});

test('rejects duplicate or deeply nested declarations before staging any row',async()=>{
 const {inspectRuleCollection}=await modulePromise;
 const safe=JSON.stringify({...row,example:'https://example.invalid/chapter/one',nextLink:'a.next'});
 assert.deepEqual(inspectRuleCollection('['+safe+',{"nextLink":"#one","next\\u004cink":"#two"}]'),{status:'duplicate-fields'});
 assert.deepEqual(inspectRuleCollection('['+safe+',{"nested":{"hook":1,"hook":2}}]'),{status:'duplicate-fields'});
 assert.deepEqual(inspectRuleCollection('['.repeat(65)+'null'+']'.repeat(65)),{status:'too-deep'});
});
