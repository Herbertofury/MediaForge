'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const core=import('../src/workshop/source-editor.mjs');
const blob=text=>new TextEncoder().encode(text).buffer;
const text=bytes=>new TextDecoder('utf-8',{ignoreBOM:true}).decode(bytes);
test('draft diagnostics use JavaScript terminators and UTF-16 columns without snapping to another line',async()=>{
  const {draftDiagnosticOffset:at}=await core;
  const source='a\r\n🦊;\u2028do\u2029end\n';
  assert.equal(at(source,1,1),0);
  assert.equal(at(source,2,3),5);
  assert.equal(at(source,3,1),7);
  assert.equal(at(source,4,3),12);
  assert.equal(at(source,5,1),source.length);
  assert.equal(at(source,2,5),null);
  assert.equal(at(source,5,2),null);
  assert.equal(at(source,6,1),null);
  assert.equal(at(source,0,1),null);
});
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

function editorEventTarget(){
  const handlers=new Map();
  return {
    value:'',files:[],textContent:'',disabled:false,hidden:true,open:false,focus(){},
    addEventListener(type,listener){
      if(!handlers.has(type))handlers.set(type,new Set());
      handlers.get(type).add(listener);
    },
    removeEventListener(type,listener){handlers.get(type)?.delete(listener);},
    listenerCount(type){return handlers.get(type)?.size??0;},
    async fire(type,event={}){
      for(const listener of [...handlers.get(type)??[]])await listener(event);
    },
  };
}

async function studioLifecycle(actions={}){
  const {readFileSync}=require('node:fs');
  const {join}=require('node:path');
  const {runInNewContext}=require('node:vm');
  const {openSourceDraft,exportSourceDraft}=await core;
  const window=editorEventTarget(),nodes=new Map();
  const node=id=>{
    if(!nodes.has(id))nodes.set(id,editorEventTarget());
    return nodes.get(id);
  };
  // Exercise the real Workshop editor event handlers without a browser or a profile.
  const page=readFileSync(join(__dirname,'..','workshop.js'),'utf8');
  const begin=page.indexOf("const editorFile=document.getElementById('source-editor-file');");
  const end=page.indexOf('const draftReviewStatus=',begin);
  assert.ok(begin>=0&&end>begin);
  // Evaluate the real shared receipt definitions before the editor save block.
  const receiptsBegin=page.indexOf('const recoveredLibraryCopy=');
  const conflictReceipt=page.indexOf('const conflictedLibraryCopy=',receiptsBegin);
  const receiptsEnd=page.indexOf('\n',conflictReceipt);
  assert.ok(receiptsBegin>=0&&conflictReceipt>receiptsBegin&&receiptsEnd>conflictReceipt&&receiptsEnd<begin);
  runInNewContext(page.slice(receiptsBegin,receiptsEnd)+'\n'+page.slice(begin,end),{
    window,document:{getElementById:node},ArrayBuffer,Blob,
    DRAFT_LIMIT:256*1024,openSourceDraft,exportSourceDraft,
    clearDraftReview(){},clearDraftSyntax(){},clearCompanionCheck(){},renderLocalCopies(){},
    chapterSaving:false,downloadLocalChapters:actions.download??(async()=>true),
    previewLibraryFile:async bytes=>({bytes,entry:{id:'authored-test-fixture'}}),
    saveLocalCopy:actions.save??(async()=>'saved'),
  },{filename:'workshop.js#source-editor'});
  const file=node('source-editor-file'),draft=node('source-editor-text'),endings=node('source-editor-endings');
  async function open(source){
    const bytes=blob(source);
    file.files=[{size:bytes.byteLength,arrayBuffer:async()=>bytes}];
    await file.fire('change');
  }
  async function edit(value){draft.value=value;await draft.fire('input');}
  async function format(value){endings.value=value;await endings.fire('change');}
  async function guarded(expected){
    assert.equal(window.listenerCount('beforeunload'),expected?1:0);
    let prevented=false;
    const event={preventDefault(){prevented=true;}};
    await window.fire('beforeunload',event);
    assert.equal(prevented,expected);
    assert.equal(event.returnValue,expected?true:undefined);
  }
  return {open,edit,format,guarded,node};
}

test('Studio blocks an ordinary leave only while draft text is unsaved',async()=>{
  const studio=await studioLifecycle();
  await studio.guarded(false);
  await studio.open('const authored = 1;\r\n');
  await studio.guarded(false);
  await studio.edit('const authored = 2;\n');
  await studio.guarded(true);
  await studio.edit('const authored = 3;\n');
  await studio.guarded(true);
  await studio.edit('const authored = 1;\n');
  await studio.guarded(false);
});

test('a format-only edit is protected through a refused export, then a confirmed export clears it',async()=>{
  let confirm=false;
  const studio=await studioLifecycle({download:async bytes=>{
    assert.equal(text(bytes),'const authored = 1;\r\n');
    return confirm;
  }});
  await studio.open('const authored = 1;\n');
  await studio.format('crlf');
  await studio.guarded(true);
  const download=studio.node('source-editor-download');
  await download.fire('click');
  await studio.guarded(true);
  confirm=true;
  await download.fire('click');
  await studio.guarded(false);
});

test('success with an older snapshot leaves later edits protected until discard',async()=>{
  let confirm;
  const studio=await studioLifecycle({download:bytes=>{
    assert.equal(text(bytes),'const authored = 2;\n');
    return new Promise(resolve=>{confirm=resolve;});
  }});
  await studio.open('const authored = 1;\n');
  await studio.edit('const authored = 2;\n');
  const pending=studio.node('source-editor-download').fire('click');
  assert.equal(typeof confirm,'function');
  await studio.edit('const authored = 3;\n');
  await studio.guarded(true);
  confirm(true);
  await pending;
  assert.match(studio.node('source-editor-status').textContent,/Newer edits are still unsaved/);
  await studio.guarded(true);
  await studio.node('source-editor-discard').fire('click');
  await studio.guarded(false);
});

test('inactive library refusal protects the draft; confirmed storage clears the guard',async()=>{
  let result='full';
  const studio=await studioLifecycle({save:async snapshot=>{
    assert.equal(await snapshot.bytes.text(),'const authored = 2;\n');
    return result;
  }});
  await studio.open('const authored = 1;\n');
  await studio.edit('const authored = 2;\n');
  const save=studio.node('source-editor-save');
  await save.fire('click');
  await studio.guarded(true);
  result='saved';
  await save.fire('click');
  await studio.guarded(false);
});

test('a conflicting stored copy keeps the edited bytes open; recovery clears the leave guard',async()=>{
  let result='integrity-conflict',calls=0;
  const studio=await studioLifecycle({save:async snapshot=>{
    calls++;
    assert.equal(text(await snapshot.bytes.arrayBuffer()),'\uFEFFconst authored = 2;\r\n');
    return result;
  }});
  await studio.open('\uFEFFconst authored = 1;\r\n');
  await studio.edit('const authored = 2;\n');
  const save=studio.node('source-editor-save'),status=studio.node('source-editor-status');
  await save.fire('click');
  assert.equal(status.textContent,'The saved copy does not match these bytes. Nothing was overwritten. Check saved originals.');
  assert.equal(studio.node('source-editor-draft').hidden,false);
  assert.equal(studio.node('source-editor-text').value,'const authored = 2;\n');
  assert.equal(save.disabled,false);
  await studio.guarded(true);
  result='recovered';
  await save.fire('click');
  assert.equal(status.textContent,'Missing original recovered from the selected bytes. Nothing was installed or run.');
  assert.equal(studio.node('source-editor-text').value,'const authored = 2;\n');
  await studio.guarded(false);
  assert.equal(calls,2);
});
