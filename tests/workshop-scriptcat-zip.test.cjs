'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {buildStoredZip}=require('../src/zip-core.js');
const bytes=s=>Buffer.from(s);
const source='// ==UserScript==\r\n// @name Original\r\n// ==/UserScript==\r\n';
const base=[
  {name:'Original.user.js',data:bytes(source)},
  {name:'Original.options.json',data:bytes('not parsed')},
  {name:'Original.storage.json',data:bytes('not parsed')},
  {name:'scriptcat-config.json',data:bytes('not parsed')},
];
const fixture=async files=>buildStoredZip(files??base).arrayBuffer();
test('ScriptCat ZIP reads only exact root originals with companion names',async()=>{
  const {scriptCatZipOriginals}=await import('../src/workshop/scriptcat-zip.mjs');
  const originals=await scriptCatZipOriginals(await fixture(),12);
  assert.deepEqual(originals.map(blob=>Buffer.from(blob)),[bytes(source)]);
  await assert.rejects(scriptCatZipOriginals(await fixture(base.filter(f=>!f.name.endsWith('storage.json'))),12),/missing its companion/);
  await assert.rejects(scriptCatZipOriginals(await fixture([...base,{name:'violentmonkey',data:bytes('{}')}]),12),/ScriptCat local backup/);
  await assert.rejects(scriptCatZipOriginals(await fixture([...base,{name:'ORIGINAL.USER.JS',data:bytes(source)}]),12),/Unsupported ZIP layout/);
});
test('ScriptCat ZIP refuses header disagreement, corrupt originals, and nested layouts',async()=>{
  const {scriptCatZipOriginals}=await import('../src/workshop/scriptcat-zip.mjs');
  const flags=await fixture();
  new DataView(flags).setUint16(6,1,true);
  await assert.rejects(scriptCatZipOriginals(flags,12),/Unsupported ZIP layout/);
  const corrupt=await fixture();
  new Uint8Array(corrupt)[30+base[0].name.length]^=0x20;
  await assert.rejects(scriptCatZipOriginals(corrupt,12),/checksum did not match/);
  await assert.rejects(scriptCatZipOriginals(await fixture([...base,{name:'nested/unwanted',data:bytes('x')}]),12),/Unsupported ZIP layout/);
});
