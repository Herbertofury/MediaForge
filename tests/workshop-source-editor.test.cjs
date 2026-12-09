'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const core=import('../src/workshop/source-editor.mjs');
const blob=text=>new TextEncoder().encode(text).buffer;
const text=bytes=>new TextDecoder('utf-8',{ignoreBOM:true}).decode(bytes);
test('an untouched editor exports exact bytes; edits preserve uniform endings and the BOM',async()=>{
  const {openSourceDraft,exportSourceDraft}=await core;
  const a=blob('\uFEFFa\r\nb\r\n');
  const draft=openSourceDraft(a);
  assert.equal(draft.endings,'crlf');assert.equal(draft.normalized,'a\nb\n');
  assert.equal(exportSourceDraft(draft,draft.normalized,'preserve'),a);
  assert.equal(text(exportSourceDraft(draft,'a\nc\n','preserve')),'\uFEFFa\r\nc\r\n');
  assert.equal(text(exportSourceDraft(draft,'a\nc\n','lf')),'\uFEFFa\nc\n');
});
test('mixed endings require an explicit output policy after edit and unsupported bytes are refused',async()=>{
  const {openSourceDraft,exportSourceDraft,DRAFT_LIMIT}=await core;
  const a=blob('a\r\nb\nc\rd');
  const draft=openSourceDraft(a);
  assert.equal(draft.endings,'mixed');
  assert.equal(exportSourceDraft(draft,draft.normalized,'preserve'),a);
  assert.throws(()=>exportSourceDraft(draft,'changed\n','preserve'),/mixed-ending/);
  assert.equal(text(exportSourceDraft(draft,'changed\n','crlf')),'changed\r\n');
  assert.throws(()=>openSourceDraft(Uint8Array.of(255).buffer),/UTF-8/);
  assert.throws(()=>openSourceDraft(blob('a\0b')),/Binary/);
  assert.throws(()=>exportSourceDraft(draft,'\uD800','lf'),/Unicode/);
  assert.throws(()=>exportSourceDraft(draft,'😺'.repeat(DRAFT_LIMIT/2),'lf'),/256 KiB/);
});
