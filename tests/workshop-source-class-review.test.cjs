'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');

const b=text=>new TextEncoder().encode(text).buffer;
const fixture=(name,code,extra='')=>
  b('// ==UserScript==\n// @name '+name+'\n// @match https://example.test/docs/*\n'+extra+'// ==/UserScript==\n'+code);
const page='https://example.test/docs/index';
test('marks only opposite literal top-level class calls for distinct scripts declaring the same page',async()=>{
  const {compareDeclaredClassWrites:check}=await import('../src/workshop/source-class-review.mjs');
  const a=fixture('Smooth scroll', "document.documentElement.classList.add('wide');\ndocument.body.classList.add('compact');\nfunction skip(){document.body.classList.add('fake');}");
  const c=fixture('Layout helper', "document.documentElement.classList.remove('wide');\ndocument.documentElement.classList.remove('compact');\ndocument.body.classList.remove('fake');");
  assert.deepEqual(check(a,c,page),{state:'checked',total:1,rows:[{
    root:'documentElement',name:'wide',current:{action:'add',line:5},proposed:{action:'remove',line:5},
  }]});
  assert.deepEqual(check(a,c,'https://example.test/private/index'),{state:'separate'});
  assert.deepEqual(check(a,fixture('Layout helper',"document.documentElement.classList.remove('wide');",'// @exclude-match https://example.test/docs/*\n'),page),{state:'separate'});
  assert.deepEqual(check(a,fixture('Smooth scroll',"document.documentElement.classList.remove('wide');"),page),{state:'same-identity'});
  assert.deepEqual(check(a,fixture('Layout helper','broken = ;'),page),{state:'unknown'});
  assert.deepEqual(check(a,c,'https://example.test/docs/index?private=fixture'),{state:'unknown'});
  assert.equal(check(a,c,''),null);
});
test('caps detailed results, skips arbitrary methods and makes no verdict for oversized source',async()=>{
  const {compareDeclaredClassWrites:check}=await import('../src/workshop/source-class-review.mjs');
  const calls=(verb)=>Array.from({length:20},(_,i)=>"document.body.classList."+verb+"('class_"+i+"');").join('\n');
  const result=check(fixture('One',calls('add')),fixture('Two',calls('remove')),page);
  assert.equal(result.total,20);
  assert.equal(result.rows.length,12);
  assert.deepEqual(check(fixture('One',' '.repeat(65536)),fixture('Two',''),page),{state:'large'});
  assert.deepEqual(check(fixture('One',"document.body.classList['add']('wide');"),fixture('Two',"document.body.classList.remove('wide');"),page),{state:'checked',total:0,rows:[]});
});
test('does not infer page class operations from an ambiguous document binding',async()=>{
  const {compareDeclaredClassWrites:check}=await import('../src/workshop/source-class-review.mjs');
  const add="document.documentElement.classList.add('wide');";
  const remove=fixture('Narrow',"document.documentElement.classList.remove('wide');");
  for(const prefix of ['const document={documentElement:{classList:{add(){}}}};',
    'const {fake:document}={};','if(false){var document;}','class document{}',
    'function document(){}','{function document(){}}','const [...document]=[];']){
    assert.deepEqual(check(fixture('Widen',prefix+'\n'+add+'\nglobalThis.classShadowFixtureRan=true;'),remove,page),{state:'unknown'});
  }
  for(const prefix of ['', 'const {document:alias}={};','function helper(){const document={};}',
    'class Helper {static {const document={};}}','{let document;}']){
    const result=check(fixture('Widen',prefix+'\n'+add),remove,page);
    assert.equal(result.state,'checked');
    assert.equal(result.total,1);
  }
  const dense='const dense=['+Array(12500).fill('0').join(',')+'];';
  assert.deepEqual(check(fixture('Widen',dense+'\n'+add),remove,page),{state:'unknown'});
  assert.equal(globalThis.classShadowFixtureRan,undefined);
});
