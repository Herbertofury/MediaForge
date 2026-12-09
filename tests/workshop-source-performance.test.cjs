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
