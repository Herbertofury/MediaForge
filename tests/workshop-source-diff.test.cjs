'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const core=import('../src/workshop/source-diff.mjs');
const bytes=text=>new TextEncoder().encode(text).buffer;
test('source diff preserves exact line endings, BOM, positions and literal markers',async()=>{
  const {compareSource}=await core;
  const a=bytes('\uFEFF// A\r\nconst n=1;\nkeep\nlast');
  const b=bytes('// A\r\nconst n=2;\nkeep\nlast\n');
  assert.deepEqual(compareSource(a,a),{state:'same',added:0,removed:0,rows:[]});
  const got=compareSource(a,b);
  assert.equal(got.state,'changed');assert.equal(got.added,3);assert.equal(got.removed,3);
  assert.deepEqual(got.rows.filter(row=>row.kind==='removed').map(row=>[row.line,row.text,row.ending]),
    [[1,'⟪U+FEFF⟫// A','CRLF'],[2,'const n=1;','LF'],[4,'last','No line ending']]);
  assert.match(compareSource(bytes('before'),bytes('here \u202E hidden')).rows[1].text,/⟪U\+202E⟫/u);
});
test('oversize, invalid UTF-8, and expensive regions do not return a misleading partial result',async()=>{
  const {compareSource,SOURCE_LIMIT}=await core;
  assert.throws(()=>compareSource(new Uint8Array(SOURCE_LIMIT+1).buffer,bytes('safe')),/256 KiB/);
  assert.throws(()=>compareSource(Uint8Array.of(255).buffer,bytes('safe')),/valid UTF-8/);
  assert.throws(()=>compareSource(bytes('line\n'.repeat(12001)),bytes('safe')),/12,000 lines/);
  assert.equal(compareSource(bytes('a\n'.repeat(1010)),bytes('b\n'.repeat(1010))).state,'too-complex');
  const brief=compareSource(bytes('a\n'.repeat(60)),bytes('b\n'.repeat(60)));
  assert.equal(brief.added+brief.removed,120);
  assert.equal(brief.rows.length,80);
  const long=compareSource(bytes('a'.repeat(2001)),bytes('b'));
  assert.equal(long.rows[0].clipped,true);
  assert.equal(long.rows[0].text.length,2000);
});
