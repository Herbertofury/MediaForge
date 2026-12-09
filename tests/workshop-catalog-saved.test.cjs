const {test}=require('node:test');
const assert=require('node:assert/strict');
const core=import('../src/workshop/catalog-saved.mjs');
const memory=()=>({value:null,writes:0,getItem(){return this.value;},setItem(_key,value){this.value=value;this.writes++;}});
const entry=(source,url,name='Public listing')=>({source,name,url});

test('saves canonical identities only, without query, content or permissions',async()=>{
 const {readSaved,setSaved}=await core;
 const list=memory();
 assert.deepEqual(readSaved(list),[]);
 const examples=[entry('gitlab','https://gitlab.com/example/tools/one'),
   entry('github','https://github.com/owner/tool'),entry('greasyfork','https://greasyfork.org/en/scripts/123'),
   entry('scriptcat','https://scriptcat.org/en/script-show-page/987')];
 for(const row of examples)assert.equal(setSaved(list,{...row,body:'secret',query:'test'},true).changed,true);
 assert.deepEqual(readSaved(list),examples.toReversed());
 assert.doesNotMatch(list.value,/secret|query/);
 assert.equal(setSaved(list,examples[0],true).changed,false);
 assert.equal(setSaved(list,examples[0],false).changed,true);
 assert.equal(setSaved(list,examples[0],false).changed,false);
 assert.equal(list.writes,5);
});

test('refuses noncanonical, exec, other provider and malformed listings',async()=>{
 const {setSaved}=await core;
 const list=memory();
 for(const row of [
   entry('github','https://github.com/owner/repo.user.js?download=1'),
   entry('github','https://github.com/owner/..'),entry('gitlab','https://gitlab.com/team/-/raw'),
   entry('gitlab','https://gitlab.com/team/%2e/foo'),entry('gitlab','https://gitlab.com:443/team/foo'),
   entry('scriptcat','https://scriptcat.org/e/123'),
   entry('greasyfork','https://greasyfork.org/en/scripts/123/code.user.js'),
   entry('greasyfork','https://greasyfork.org/en/scripts/123','no\u202e'),
 ]){
   assert.throws(()=>setSaved(list,row,true),/could not be verified/);
 }
 assert.equal(list.writes,0);
});

test('bounds library size and never overwrites corrupted storage',async()=>{
 const {MAX_SAVED,readSaved,setSaved}=await core;
 const list=memory();
 const row=n=>entry('greasyfork','https://greasyfork.org/en/scripts/'+n);
 for(let i=1;i<=MAX_SAVED;i++)setSaved(list,row(i),true);
 const exact=list.value;
 assert.throws(()=>setSaved(list,row(MAX_SAVED+1),true),/list is full/);
 assert.equal(list.value,exact);
 setSaved(list,row(1),false);
 setSaved(list,row(MAX_SAVED+1),true);
 assert.equal(readSaved(list).length,MAX_SAVED);
 list.value='[{"source":"gitlab","name":"unverified","url":"https://example.invalid"}]';
 const corrupted=list.value;
 assert.throws(()=>setSaved(list,row(2),false),/could not be read/);
 assert.equal(list.value,corrupted);
});

test('user-provided links extend the shelf without treating URLs as verified search results',async()=>{
 const {manualSavedListing,setSaved,readSaved}=await core;
 const store=memory();
 const ou='https://openuserjs.org/scripts/Example/Media_Helper';
 const gs='https://gist.github.com/example/0123456789abcdef0123456789abcdef';
 assert.deepEqual(manualSavedListing(' My link ',ou),{name:'My link',source:'openuserjs',url:ou,manual:true});
 for(const url of [ou,gs])assert.equal(setSaved(store,manualSavedListing('My label',url),true).changed,true);
 assert.equal(setSaved(store,manualSavedListing('Different name',ou),true).changed,false);
 assert.deepEqual(readSaved(store).map(row=>[row.source,row.name,row.manual]),[
   ['gist','My label',true],['openuserjs','My label',true]]);
 for(const url of [ou+'/source',ou+'?redirect=https://example.invalid',ou+'#code',ou.replace('/scripts/','/install/'),
   ou.replace('Example','%2e'),ou.replace('.org/','.org.evil/'),ou.replace('.org/','.org:443/'),
   ou.replace('.org/','.org@evil.invalid/'),gs+'/raw/file.user.js',gs.replace('https','http'),'javascript:alert(1)'])
   assert.throws(()=>manualSavedListing('Keep this',url),/canonical listing/);
 assert.throws(()=>setSaved(store,{source:'openuserjs',name:'Standalone',url:ou},true),/could not be verified/);
 assert.equal(store.writes,2);
});

test('Codeberg manual bookmarks reject account settings, raw files and encoded paths',async()=>{
 const {manualSavedListing}=await import('../src/workshop/catalog-saved.mjs');
 assert.deepEqual(manualSavedListing('Public catalog','https://codeberg.org/author/script'),
   {name:'Public catalog',url:'https://codeberg.org/author/script',source:'codeberg',manual:true});
 for(const url of ['https://codeberg.org/user/settings','https://codeberg.org/author/script/src/main/a.user.js',
   'https://codeberg.org/author/%2escript','https://codeberg.org/author/script.git','https://codeberg.org/author/script?x=1']){
   assert.throws(()=>manualSavedListing('Unverified',url),/canonical listing/);
 }
});

test('local backup includes exact named links in order; restore skips duplicates without overwriting',async()=>{
 const {buildSavedBackup,previewSavedBackup,restoreSavedBackup,manualSavedListing,setSaved,readSaved}=await core;
 const source=memory(),target=memory();
 const first=manualSavedListing('図書館','https://openuserjs.org/scripts/Example/Media_Helper');
 const second=entry('github','https://github.com/x/reader','Second');
 setSaved(source,second,true);setSaved(source,first,true);
 const bytes=Buffer.from(buildSavedBackup(source));
 const reviewed=previewSavedBackup(bytes);
 assert.deepEqual(reviewed,[first,second]);
 assert.deepEqual(readSaved(target),[]);
 setSaved(target,{...second,name:'Local name'},true);
 const result=restoreSavedBackup(target,reviewed);
 assert.deepEqual(result,{rows:[{...second,name:'Local name'},first],added:1,skipped:1});
 const before=target.writes;
 assert.equal(restoreSavedBackup(target,reviewed).added,0);
 assert.equal(target.writes,before);
 assert.doesNotMatch(bytes.toString(),/permissions|sourceCode|metadata/);
});

test('ambiguous, foreign, oversized or over-capacity backups cannot partially restore',async()=>{
 const {MAX_SAVED,SAVED_BACKUP_BYTES,previewSavedBackup,restoreSavedBackup,setSaved}=await core;
 const row=n=>entry('greasyfork','https://greasyfork.org/en/scripts/'+n);
 const encode=listings=>Buffer.from(JSON.stringify({format:'mediaforge-saved-listings',version:1,listings}));
 for(const bytes of [
   encode([row(1),row(1)]),encode([{...row(1),body:'not supported'}]),
   encode([{...row(1),url:row(1).url+'?query=invalid'}]),
   Buffer.from(encode([row(1)]).toString().replace('"version":1','"version":1,"version":1')),
   Buffer.alloc(SAVED_BACKUP_BYTES+1),Buffer.from([255,255]),encode([]),
 ])assert.throws(()=>previewSavedBackup(bytes));
 const target=memory();
 for(let i=1;i<MAX_SAVED;i++)setSaved(target,row(i),true);
 const before=target.value;
 assert.throws(()=>restoreSavedBackup(target,[row(MAX_SAVED),row(MAX_SAVED+1)]),/Nothing was added/);
 assert.equal(target.value,before);
 assert.equal(target.writes,MAX_SAVED-1);
});
