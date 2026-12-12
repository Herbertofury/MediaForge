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
async function gmZip(files){
  const binary=await fixture(files.map(row=>row.name.endsWith('/')?{...row,name:row.name.slice(0,-1)+'~'}:row));
  const view=new DataView(binary),all=new Uint8Array(binary);
  let p=view.getUint32(binary.byteLength-6,true);
  for(const row of files){
    const length=view.getUint16(p+28,true);
    const name=new TextDecoder().decode(all.subarray(p+46,p+46+length));
    if(row.name.endsWith('/')){
      assert.equal(name,row.name.slice(0,-1)+'~');
      view.setUint32(p+38,0x10,true);
      all[p+46+length-1]=47;
      all[view.getUint32(p+42,true)+30+length-1]=47;
    }else assert.equal(name,row.name);
    p+=46+length+view.getUint16(p+30,true)+view.getUint16(p+32,true);
  }
  return binary;
}
test('Greasemonkey retains exact declared originals and ignores dependency and storage payloads',async()=>{
  const {managerZipOriginals}=await import('../src/workshop/manager-backup-zip.mjs');
  const decode=new TextDecoder();
  const parse=buf=>JSON.parse(decode.decode(buf));
  const inspect=buf=>({name:[decode.decode(buf).match(/@name ([^\r\n]+)/)[1]]});
  const second=source.replace('Original','Second');
  const files=[
    {name:'Original/',data:bytes('')},
    {name:'Original/Original.user.js',data:bytes(source)},
    {name:'Original/.gm.json',data:bytes('{"downloadUrl":null,"enabled":false}')},
    {name:'Second/',data:bytes('')},
    {name:'Second/encoded%20name.user.js',data:bytes(second)},
    {name:'Second/.gm.json',data:bytes('{"downloadUrl":"https://example.invalid/encoded%20name.user.js?revision=2","enabled":true}')},
    {name:'Second/resource.user.js',data:bytes('not the primary')},
    {name:'Second/.files.json',data:bytes('{"https://example.invalid/resource.user.js":"Second/resource.user.js"}')},
    {name:'Second/.stored.json',data:bytes('never parsed')},
  ];
  const review=async rows=>managerZipOriginals(await gmZip(rows),12,parse,inspect);
  const successful=await review(files);
  assert.equal(successful.source,'greasemonkey');
  assert.deepEqual(successful.originals.map(b=>Buffer.from(b)),[bytes(source),bytes(second)]);
  await assert.rejects(review(files.filter(row=>row.name!=='Second/')),/Unsupported ZIP layout/);
  await assert.rejects(review([...files,{name:'Other/unexpected.user.js',data:bytes(source)}]),/Unsupported ZIP layout/);
  await assert.rejects(review([...files,{name:'Original/resource.user.js',data:bytes('detached resource')}]),/ambiguous/);
  const overlap=files.map(row=>row.name==='Second/.files.json'?
    {...row,data:bytes('{"link":"Second/encoded%20name.user.js"}')}:row);
  await assert.rejects(review(overlap),/overlaps/);
  const wrong=files.map(row=>row.name==='Original/Original.user.js'?{...row,data:bytes(second)}:row);
  await assert.rejects(review(wrong),/filename does not match/);
});
test('full count manager exports recover the same 120 inactive originals',async()=>{
  const {previewInactiveBackup}=await import('../src/workshop/local-library.mjs');
  const {createHash,webcrypto}=require('node:crypto');
  if(!globalThis.crypto)globalThis.crypto=webcrypto;
  const seq=Array.from({length:120},(_,i)=>{
    const name='Managed '+String(i).padStart(3,'0');
    const data=bytes(source.replace('Original',name)+'// \u00e9 '+i+'\r\n');
    return {name,data};
  });
  const manifest=Object.fromEntries(seq.map(({name},i)=>[name,{position:120-i,config:{enabled:i%2}}]));
  const files=seq.map(({name,data})=>({name:name+'.user.js',data}));
  const archives=[
    ['tampermonkey',bytes(JSON.stringify({version:'1',scripts:seq.map(({data})=>({source:data.toString('base64')}))})),seq],
    ['scriptcat',await fixture([...files,...seq.flatMap(({name})=>[
      {name:name+'.options.json',data:bytes('inert')},{name:name+'.storage.json',data:bytes('inert')},
    ]),{name:'scriptcat-config.json',data:bytes('inert')}]),seq],
    ['violentmonkey',await fixture([...files,{name:'violentmonkey',data:bytes(JSON.stringify({scripts:manifest}))}]),seq.slice().reverse()],
    ['greasemonkey',await gmZip(seq.flatMap(({name,data})=>[
      {name:name+'/',data:bytes('')},
      {name:name+'/'+name+'.user.js',data},
      {name:name+'/.gm.json',data:bytes('{"downloadUrl":null,"enabled":true}')},
      {name:name+'/.stored.json',data:bytes('inert')},
    ])),seq],
  ];
  for(const [manager,archive,ordered] of archives){
    const review=await previewInactiveBackup(new Blob([archive]));
    assert.equal(review.source,manager);
    assert.deepEqual(review.copies.map(({entry,bytes:body})=>[entry.id,Buffer.from(body)]),
      ordered.map(({data})=>[createHash('sha256').update(data).digest('hex'),data]),manager);
  }
  const tooMany=bytes(JSON.stringify({version:'1',scripts:Array(121).fill({source:seq[0].data.toString('base64')})}));
  await assert.rejects(previewInactiveBackup(new Blob([tooMany])),/1 to 120/);
  const tooManyZip=await fixture([...files,{name:'Extra.user.js',data:bytes(source)},
    {name:'violentmonkey',data:bytes(JSON.stringify({scripts:manifest}))}]);
  await assert.rejects(previewInactiveBackup(new Blob([tooManyZip])),/1 to 120/);
  const tooManyEntries=await fixture([...base,...Array.from({length:509},(_,i)=>({name:'resource'+i,data:bytes('x')}))]);
  await assert.rejects(previewInactiveBackup(new Blob([tooManyEntries])),/ZIP exceeds the 512-entry limit/);
  await assert.rejects(previewInactiveBackup(new Blob([bytes('x'.repeat(4*1024*1024+4097))])),/Large backup files/);
});
