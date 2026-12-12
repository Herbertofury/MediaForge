const {test}=require('node:test');
const assert=require('node:assert/strict');
const api=import('../src/workshop/view-profile.mjs');
const encode=text=>new TextEncoder().encode(text).buffer;

test('view-profile export/import only copies supported layout settings',async()=>{
 const {encodeViewProfile,readViewProfile}=await api;
 const defaults={layout:'gallery',compact:false,catalogShortcut:true},custom={layout:'list',compact:true,catalogShortcut:false};
 for(const settings of [defaults,custom]){
   const text=encodeViewProfile(settings);
   assert.deepEqual(JSON.parse(text),{format:'mediaforge-workshop-view',version:1,settings});
   assert.deepEqual(readViewProfile(encode(text)),settings);
 }
 assert.throws(()=>encodeViewProfile({...custom,permission:true}),/Invalid/);
 assert.throws(()=>encodeViewProfile({...custom,layout:'grid'}),/Invalid/);
});
test('view-profile import rejects duplicate keys, oversized inputs and foreign types',async()=>{
 const {readViewProfile,encodeViewProfile}=await api;
 const text=encodeViewProfile({layout:'gallery',compact:false,catalogShortcut:true});
 assert.throws(()=>readViewProfile(encode(text.replace('"compact": false','"co\\u006dpact": true,"compact": false'))),/duplicate/);
 assert.throws(()=>readViewProfile(encode(text.replace('"version": 1','"version": 2'))),/version 1/);
 assert.throws(()=>readViewProfile(encode(text.replace('"compact": false','"compact": "false"'))),/Invalid/);
 assert.throws(()=>readViewProfile(new ArrayBuffer(4097)),/4 KiB/);
});
