'use strict';
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {test}=require('node:test');

test('curated cards use exact core snapshot versions and do not claim absent licenses',async()=>{
  const ledger=JSON.parse(readFileSync(resolve(__dirname,'../docs/workshop-upstream-ledger.json'),'utf8'));
  const {entries}=await import('../src/workshop/source-catalog.mjs');
  const core=ledger.scripts.filter(row=>row.scope==='core');
  assert.equal(entries.length,core.length);
  const used=new Set();
  for(const entry of entries){
    const url=new URL(entry.source);
    assert.equal(url.origin,'https://github.com');
    const [,owner,repo,blob,revision,...parts]=url.pathname.split('/');
    assert.equal(blob,'blob');
    const repository=owner+'/'+repo,filename=parts.map(decodeURIComponent).join('/');
    const pinned=core.find(row=>row.repository===repository&&row.path===filename);
    assert.ok(pinned,'catalog references an inventoried core script');
    assert.ok(!used.has(pinned));
    used.add(pinned);
    assert.equal(revision,ledger.repositories[repository].commit);
    assert.equal(entry.revision,revision);
    assert.deepEqual(pinned.header.versions,[entry.version]);
    if(!pinned.header.licenses.length)assert.equal(entry.license,'Reuse not established');
    else assert.ok(pinned.header.licenses.some(notice=>entry.license.startsWith(notice.replace(/ License$/i,''))));
  }
});
