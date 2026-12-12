'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
async function inspect(source){
  const {parse}=await import('../vendor/acorn/acorn.mjs');
  const {inspectPerformanceShapes}=await import('../src/workshop/source-performance.mjs');
  return inspectPerformanceShapes(parse(source,{ecmaVersion:'latest',locations:true}));
}
test('reports actionable source shapes by exact location in an inert parse',async()=>{
  const got=await inspect([
    '  setInterval(() => {}, 16);',
    'window["setInterval"](() => {}, 1);',
    'document.querySelectorAll("*");',
    'observer.observe(document.documentElement,{subtree:true,childList:true});',
    'for (;;) { break; }',
    'while (true) throw new Error("Do not execute");',
  ].join('\n'));
  assert.deepEqual(got,{count:6,truncated:false,findings:[
    {code:'short-interval',line:1,column:3},
    {code:'short-interval',line:2,column:1},
    {code:'whole-document-query',line:3,column:1},
    {code:'document-observer',line:4,column:1},
    {code:'open-loop',line:5,column:1},
    {code:'open-loop',line:6,column:1},
  ]});
});
test('does not speculate on dynamic intervals, targeted queries or ordinary local observers',async()=>{
  const got=await inspect([
    '// document.querySelectorAll("*")',
    'const text = "setInterval(job, 1)";',
    'widget.setInterval(job, 1);',
    'setInterval(job, 100);',
    'setInterval(job, settings.refresh);',
    'document.querySelectorAll("article a");',
    'panel.querySelectorAll("*");',
    'observer.observe(document,{childList:true});',
    'observer.observe(panel,{subtree:true,attributes:true});',
    'while (enabled) break;',
  ].join('\n'));
  assert.deepEqual(got,{count:0,truncated:false,findings:[]});
});
test('keeps displayed diagnostics bounded and marks partial traversal honestly',async()=>{
  const many=await inspect('setInterval(job, 1);\n'.repeat(50));
  assert.equal(many.count,50);
  assert.equal(many.findings.length,24);
  assert.equal(many.truncated,false);
  const huge=await inspect('x;'.repeat(35000)+'setInterval(job, 1);');
  assert.equal(huge.truncated,true);
  assert.equal(huge.count,0);
});

test('locates repeated DOM queries without guessing which functions get called',async()=>{
  const got=await inspect([
    'setInterval(() => document.querySelectorAll("article a"), 500);',
    'globalThis["setInterval"](function(){ document.body.querySelectorAll(dynamic); }, 500);',
    'for (const row of document.querySelectorAll(".row")) { document.documentElement.querySelectorAll(".item"); }',
    'for (let box = document.querySelectorAll(".box"); box.length; box = document.querySelectorAll(".box")) break;',
    'for (const x of list) { const callback=()=>document.querySelectorAll(".item"); }',
    'setInterval(() => { function later(){ document.querySelectorAll("article a"); } }, 500);',
    'setTimeout(() => document.querySelectorAll("article a"), 500);',
    'setInterval(() => panel.querySelectorAll("article a"), 500);',
    'widget.setInterval(() => document.querySelectorAll("article a"), 500);',
  ].join('\n'));
  assert.deepEqual(got.findings.map(({code,line})=>[code,line]),[
    ['repeated-document-query',1],['repeated-document-query',2],['repeated-document-query',3],
    ['repeated-document-query',4],
  ]);
  assert.equal(got.count,4);
});

test('flags repeated layout reads and literal fetches without evaluating or reporting URLs',async()=>{
  const got=await inspect([
    'for(const row of rows){ document.body.offsetWidth; }',
    'setInterval(()=>document.documentElement.getBoundingClientRect(),100);',
    'while(enabled)window.getComputedStyle(document.body);',
    'setInterval(()=>fetch("/private-file"),100);',
    'while(enabled)globalThis["fetch"]("https://example.invalid/inert");',
    'while(enabled)fetch(dynamic);',
    'document.body.offsetWidth;',
    'setInterval(()=>{const deferred=()=>fetch("/deferred");},100);',
    'while(enabled)fetch("/one", options);',
    'while(enabled)client.fetch("/other");',
    'while(enabled)panel.getBoundingClientRect();',
    'while(enabled)document.body.offsetWidth=1;',
  ].join('\n'));
  assert.deepEqual(got.findings.map(({code,line})=>[code,line]),[
    ['repeated-layout-read',1],['repeated-layout-read',2],['repeated-layout-read',3],
    ['repeated-fetch',4],['repeated-fetch',5]
  ]);
  assert.equal(got.count,5);
  assert.ok(!JSON.stringify(got).includes('private-file'));
});


test('points to duplicate plain fetches in a single literal Promise batch without retaining addresses',async()=>{
 const got=await inspect([
  'Promise.all([fetch("/private-route"), fetch("/private-route"), fetch("/different")]);',
  'Promise.all([window.fetch("/same"), globalThis.fetch("/same"), window.fetch("/same")]);',
  'Promise.all([fetch("/route", {method:"POST"}), fetch("/route")]);',
  'Promise.all([fetch(address),fetch(address)]);',
  'client.all([fetch("/another"),fetch("/another")]);',
  'Promise.all([fetch("/one")]); Promise.all([fetch("/one")]);',
  'Promise.all([fetch("//external"),fetch("//external")]);',
 ].join('\n'));
 assert.deepEqual(got.findings,[{code:'duplicate-parallel-fetch',line:1,column:39},
  {code:'duplicate-parallel-fetch',line:2,column:64}]);
 assert.equal(got.count,2);
 assert.doesNotMatch(JSON.stringify(got),/private-route|\/same/);
});
test('pinpoints repeat work in inline observer and frequent event callbacks only',async()=>{
 const got=await inspect([
  'new MutationObserver(() => document.querySelectorAll(".item"));',
  'new window.MutationObserver(() => { document.body.offsetHeight; });',
  'window.addEventListener("scroll", () => fetch("/private-fixture"));',
  'document.addEventListener("pointermove", () => document.querySelectorAll(".item"));',
  'document.body.addEventListener("resize", () => window.getComputedStyle(document.body));',
  'for (const row of list) document.addEventListener("focus", () => use(row));',
  'new widget.MutationObserver(() => document.querySelectorAll(".item"));',
  'window.addEventListener("click", () => document.querySelectorAll(".item"));',
  'panel.addEventListener("scroll", () => document.querySelectorAll(".item"));',
  'window.addEventListener(name, () => document.querySelectorAll(".item"));',
  'new MutationObserver(() => { const unused=()=>document.querySelectorAll(".item"); });',
  'for (const row of list) document.addEventListener("focus", stableCallback);',
  'new MutationObserver(readLater);',
 ].join('\n'));
 assert.deepEqual(got.findings.map(({code,line,trigger})=>[code,line,trigger]),[
  ['repeated-document-query',1,'mutation'],['repeated-layout-read',2,'mutation'],
  ['repeated-fetch',3,'event'],['repeated-document-query',4,'event'],
  ['repeated-layout-read',5,'event'],['repeated-inline-listener',6,undefined]
 ]);
 assert.equal(got.count,6);
 assert.doesNotMatch(JSON.stringify(got),/private-fixture/);
});


test('detects only direct short self-rescheduling timeout syntax without running code',async()=>{
  const {inspectPerformanceShapes}=await import('../src/workshop/source-performance.mjs');
  const {parse}=await import('../vendor/acorn/acorn.mjs');
  const source=[
    'function poll(){ globalThis.setTimeout(poll, 500); }',
    'setTimeout(function again(){ return window.setTimeout(again, 1000); }, 5);',
    'function once(){ setTimeout(other, 60); }',
    'function slow(){ setTimeout(slow, 1001); }',
    'function variable(){ setTimeout(variable, delay); }',
    'function shadowed(setTimeout){ setTimeout(shadowed, 8); }',
    'function rebound(){ const setTimeout = custom; setTimeout(rebound, 8); }',
    'function nested(){ if (allowed) { setTimeout(nested, 50); } }',
    'const anonymous=()=>setTimeout(anonymous, 60);',
    '// function fake(){ setTimeout(fake, 60); }'
  ].join('\n');
  const result=inspectPerformanceShapes(parse(source,{ecmaVersion:'latest',locations:true}));
  assert.deepEqual(result.findings.map(({code,line})=>[code,line]),[
    ['self-scheduled-timeout',1],['self-scheduled-timeout',2]
  ]);
  assert.equal(result.truncated,false);
});

test('identifies adjacent same-element layout writes and reads only in repeated blocks',async()=>{
  const got=await inspect([
    'while (enabled) { document.body.style.width = wanted; const w = document.body.offsetWidth; }',
    'new MutationObserver(() => { document["documentElement"].style["padding"] = wanted; document.documentElement.getBoundingClientRect(); });',
    'for (const x of xs) { document.body.style.color = "red"; document.body.offsetWidth; }',
    'for (const x of xs) { document.body.style.width = wanted; document.documentElement.offsetWidth; }',
    'for (const x of xs) { document.body.style.width = wanted; check(); document.body.offsetWidth; }',
    'document.body.style.margin = wanted; document.body.offsetWidth;',
    'for (const x of xs) { document.body.style.width = wanted; const defer = () => document.body.offsetWidth; }',
    'for (const x of xs) { document.body.style.width = wanted; document.body.offsetWidth = 1; }',
    'for (const x of xs) { document.body.style.width = wanted; const y=2,w=document.body.offsetWidth; }',
  ].join('\n'));
  assert.deepEqual(got.findings.map(({code,line,trigger})=>[code,line,trigger]),[
    ['repeated-layout-write-read',1,undefined],['repeated-layout-write-read',2,'mutation'],
    ['repeated-layout-read',3,undefined],['repeated-layout-read',4,undefined],
    ['repeated-layout-read',5,undefined],['repeated-layout-read',9,undefined],
  ]);
  assert.ok(got.findings.every(row=>row.column>1));
  assert.doesNotMatch(JSON.stringify(got),/wanted|margin|padding/);
});
