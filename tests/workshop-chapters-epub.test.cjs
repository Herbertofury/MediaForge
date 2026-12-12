'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {crc32}=require('../src/zip-core.js');
const exporter=import('../src/workshop/chapters-epub.mjs');
const opts={date:new Date('2026-12-09T11:10:00.000Z'),uuid:'00000000-0000-4000-8000-000000000000'};

function localEntries(buf){
  const entries=[];
  let start=0;
  while(start+30<buf.length&&buf.readUInt32LE(start)===0x04034b50){
    const flags=buf.readUInt16LE(start+6),method=buf.readUInt16LE(start+8);
    assert.equal(flags&0b1001,0);
    assert.equal(method,0);
    assert.equal(buf.readUInt16LE(start+28),0);
    const offset=start+30+buf.readUInt16LE(start+26);
    const end=offset+buf.readUInt32LE(start+18);
    assert.ok(end<=buf.length);
    const msg=buf.subarray(offset,end);
    assert.equal(crc32(msg),buf.readUInt32LE(start+14));
    entries.push([buf.toString('utf8',start+30,offset),msg.toString('utf8')]);
    start=end;
  }
  assert.equal(buf.readUInt32LE(start),0x02014b50);
  return new Map(entries);
}

test('EPUB has first uncompressed MIME, valid package refs and exact inert Unicode chapter order',async()=>{
  const {buildChaptersEpub}=await exporter;
  const archive=buildChaptersEpub([{name:'B & C',host:'sample.invalid',text:'\nLine\r\n🙂 <script>bad</script>'},
    {name:'A',host:'other.invalid',text:'exact'}],opts);
  assert.equal(archive.type,'application/epub+zip');
  const rows=localEntries(Buffer.from(await archive.arrayBuffer()));
  assert.deepEqual([...rows.keys()],['mimetype','META-INF/container.xml','EPUB/chapter-1.xhtml','EPUB/chapter-2.xhtml','EPUB/nav.xhtml','EPUB/book.opf']);
  assert.equal(rows.get('mimetype'),'application/epub+zip');
  assert.match(rows.get('EPUB/book.opf'),/2026-12-09T11:10:00Z/);
  assert.match(rows.get('EPUB/book.opf'),/<itemref idref="chapter-1"\/><itemref idref="chapter-2"\/>/);
  assert.match(rows.get('EPUB/nav.xhtml'),/chapter-1\.xhtml" dir="auto">B &amp; C/);
  assert.ok(rows.get('EPUB/chapter-1.xhtml').includes('<pre dir="auto">\nLine&#13;\n🙂 &lt;script&gt;bad&lt;/script&gt;</pre>'));
  assert.doesNotMatch(rows.get('EPUB/chapter-1.xhtml'),/<script/);
});

test('EPUB refuses invalid XML characters and excessive drafts without editing them',async()=>{
  const {buildChaptersEpub}=await exporter;
  const draft=[Object.freeze({name:'Title',host:'fixture.invalid',text:'null\u0000 stays in draft'})];
  Object.freeze(draft);
  assert.throws(()=>buildChaptersEpub(draft,opts),/Use text or HTML instead/);
  assert.equal(draft[0].text,'null\u0000 stays in draft');
  assert.throws(()=>buildChaptersEpub([],opts),/between one and 12/);
  assert.throws(()=>buildChaptersEpub(Array(13).fill(draft[0]),opts),/between one and 12/);
});
