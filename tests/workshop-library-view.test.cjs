'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const engine=import('../src/workshop/local-library.mjs');
const rows=[
  {id:'a'.repeat(64),name:'Example 10',version:'1.2',size:80,addedAt:3},
  {id:'b'.repeat(64),name:'Ｅxample 2',version:'3.0',size:200,addedAt:2},
  {id:'c'.repeat(64),name:'Other',version:'3.0',size:200,addedAt:1},
];

test('filters only local name, version and fingerprint metadata',async()=>{
  const {viewLocalCopies}=await engine;
  assert.deepEqual(viewLocalCopies(rows,'  EXAMPLE   3.0  '),[rows[1]]);
  assert.deepEqual(viewLocalCopies(rows,'BBBBBBBB 2'),[rows[1]]);
  assert.deepEqual(viewLocalCopies(rows,'other 1.2'),[]);
  assert.deepEqual(viewLocalCopies([{...rows[1],id:'24'.repeat(32)}],'example 24'),[]);
  assert.equal(viewLocalCopies(rows,'','invalid-setting'),rows);
});

test('numeric names and size order are stable without changing stored order',async()=>{
  const {viewLocalCopies}=await engine;
  assert.deepEqual(viewLocalCopies(rows,'','name'),[rows[1],rows[0],rows[2]]);
  assert.deepEqual(viewLocalCopies(rows,'','size'),[rows[1],rows[2],rows[0]]);
  assert.deepEqual(rows.map(row=>row.addedAt),[3,2,1]);
});

test('independent backup fingerprints are bounded, strict and order-independent',async()=>{
  const {parseBackupInventory,compareBackupInventory,MAX_COPIES}=await engine;
  const hashes=Array.from({length:MAX_COPIES},(_,i)=>i.toString(16).padStart(64,'0'));
  const expected=parseBackupInventory(hashes.toReversed().join('\r\n')+'\r\n');
  const copies=hashes.map(id=>({entry:{id}}));
  assert.deepEqual(compareBackupInventory(expected,copies),{missing:0,unexpected:0});
  assert.deepEqual(compareBackupInventory(expected,[...copies.slice(0,-1),copies[0]]),{missing:1,unexpected:1});
  assert.throws(()=>parseBackupInventory(hashes.join('\n')+'\n'+'f'.repeat(64)),/120|one SHA-256/);
  assert.throws(()=>parseBackupInventory('a'.repeat(64)+'\n'+'A'.repeat(64)),/duplicate/);
  assert.throws(()=>parseBackupInventory('a'.repeat(64)+' private.user.js'),/no filenames/);
});

test('single-original verification distinguishes missing, altered and exact bytes',async()=>{
 const {localOriginalIssue,fingerprintLocalBytes,MAX_LIBRARY_BYTES}=await engine;
 const bytes=Uint8Array.from([10,20,30,40]).buffer;
 const entry=await fingerprintLocalBytes(bytes);
 assert.equal(await localOriginalIssue(entry,bytes),null);
 assert.equal(await localOriginalIssue(entry,bytes.slice(0)),null);
 assert.equal(await localOriginalIssue(entry,undefined),'missing');
 const altered=bytes.slice(0);
 new Uint8Array(altered)[1]^=1;
 for (const invalid of [altered,bytes.slice(1),new ArrayBuffer(0),new ArrayBuffer(MAX_LIBRARY_BYTES+1),null])
   assert.equal(await localOriginalIssue(entry,invalid),'mismatch');
 assert.deepEqual(Array.from(new Uint8Array(bytes)),[10,20,30,40]);
});
