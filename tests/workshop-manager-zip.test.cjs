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
  const {managerZipOriginals}=await import('../src/workshop/manager-backup-zip.mjs');
  const {originals,source:manager}=await managerZipOriginals(await fixture(),12);
  assert.equal(manager,'scriptcat');
  assert.deepEqual(originals.map(blob=>Buffer.from(blob)),[bytes(source)]);
  await assert.rejects(managerZipOriginals(await fixture(base.filter(f=>!f.name.endsWith('storage.json'))),12),/missing its companion/);
  await assert.rejects(managerZipOriginals(await fixture([...base,{name:'violentmonkey',data:bytes('{}')}]),12),/ScriptCat or Violentmonkey/);
  await assert.rejects(managerZipOriginals(await fixture([...base,{name:'ORIGINAL.USER.JS',data:bytes(source)}]),12),/Unsupported ZIP layout/);
});
test('ScriptCat ZIP refuses header disagreement, corrupt originals, and nested layouts',async()=>{
  const {managerZipOriginals}=await import('../src/workshop/manager-backup-zip.mjs');
  const flags=await fixture();
  new DataView(flags).setUint16(6,1,true);
  await assert.rejects(managerZipOriginals(flags,12),/Unsupported ZIP layout/);
  const corrupt=await fixture();
  new Uint8Array(corrupt)[30+base[0].name.length]^=0x20;
  await assert.rejects(managerZipOriginals(corrupt,12),/checksum did not match/);
  await assert.rejects(managerZipOriginals(await fixture([...base,{name:'nested/unwanted',data:bytes('x')}]),12),/Unsupported ZIP layout/);
});
test('Violentmonkey ZIP binds the exact file set and reads in manifest order',async()=>{
  const {managerZipOriginals}=await import('../src/workshop/manager-backup-zip.mjs');
  const parse=buffer=>JSON.parse(new TextDecoder().decode(buffer));
  const sourceFiles=[
    {name:'Alpha.user.js',data:bytes(source+'// alpha')},
    {name:'Beta.user.js',data:bytes(source+'// beta')},
  ];
  const make=(scripts)=>fixture([...sourceFiles,{name:'violentmonkey',data:bytes(JSON.stringify({scripts,values:{ignored:true}}))}]);
  const A={position:2,config:{enabled:0}},B={position:1,config:{enabled:1}};
  const {originals,source:manager}=await managerZipOriginals(await make({Alpha:A,Beta:B}),12,parse);
  assert.equal(manager,'violentmonkey');
  assert.deepEqual(originals.map(blob=>Buffer.from(blob)),[sourceFiles[1].data,sourceFiles[0].data]);
  await assert.rejects(managerZipOriginals(await make({Alpha:A}),12,parse),/do not match/);
  await assert.rejects(managerZipOriginals(await make({Alpha:A,Beta:{...B,position:-1}}),12,parse),/record is invalid/);
});
