'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const modulePromise=import('../src/workshop/chapter-project.mjs');
const encode=text=>new TextEncoder().encode(text);
const row=(n=1)=>({name:'Chapter '+n,host:'example.invalid',text:'First line\r\nSecond line 🙂 <script>literal</script> '+n});
test('a portable chapter project is an exact reviewed text/order round trip',async()=>{
  const {buildChapterProject,previewChapterProject}=await modulePromise;
  const chapters=[row(2),row(1)];
  const wire=buildChapterProject(chapters);
  assert.deepEqual(previewChapterProject(encode(wire)),chapters);
  assert.deepEqual(previewChapterProject(encode(buildChapterProject([{...row(),host:'[::1]'}]))),[{...row(),host:'[::1]'}]);
});
test('project parser refuses malformed, oversized or private-linked addresses',async()=>{
  const {previewChapterProject,buildChapterProject,MAX_PROJECT_BYTES}=await modulePromise;
  assert.throws(()=>previewChapterProject(Uint8Array.from([0xff,0xfe])),/valid UTF-8 JSON/);
  const duplicated='{"format":"mediaforge-chapter-project","version":1,"chapters":[],"chapte\\u0072s":'+JSON.stringify([row()])+'}';
  assert.throws(()=>previewChapterProject(encode(duplicated)),/duplicate JSON fields/);
  assert.throws(()=>previewChapterProject(encode('['.repeat(65)+']'.repeat(65))),/too many nested sections/);
  assert.throws(()=>previewChapterProject(new Uint8Array(MAX_PROJECT_BYTES+1)),/file size/);
  assert.throws(()=>previewChapterProject(encode('{"format":"mediaforge-chapter-project","version":2,"chapters":[]}')),/not a supported/);
  assert.throws(()=>buildChapterProject([{...row(),host:'example.invalid?token=secret'}]),/invalid title, source host/);
  assert.throws(()=>buildChapterProject([{...row(),extra:'only trusted keys'}]),/invalid title, source host/);
  assert.throws(()=>buildChapterProject([{...row(),host:'https://example.invalid'}]),/invalid title, source host/);
});
test('project review merges into the current draft atomically and does not rename duplicates',async()=>{
  const {mergeChapterProject}=await modulePromise;
  const base=Object.freeze(Array.from({length:11},(_,index)=>Object.freeze(row(index+1))));
  assert.throws(()=>mergeChapterProject(base,[row(12),row(13)]),/exceed 12/);
  assert.equal(base.length,11);
  const merged=mergeChapterProject(base,[{...base[0],name:'do not rename'},row(12)]);
  assert.equal(merged.added,1);assert.equal(merged.skipped,1);
  assert.deepEqual(merged.chapters,[...base,row(12)]);
});
