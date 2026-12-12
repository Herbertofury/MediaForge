'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {verify}=require('../src/browser-save.js');

function fixture(initial){
  const observers=new Set();
  let item=initial;
  let reads=0;
  return {
    api:{
      search:async ({id})=>{assert.equal(id,42);reads++;return [item];},
      onChanged:{addListener:fn=>observers.add(fn),removeListener:fn=>observers.delete(fn)},
    },
    get reads(){return reads;},
    get listeners(){return observers.size;},
    change(value,id=42){
      item=value;
      for(const observer of observers)observer({id,state:{current:value.state}});
    },
  };
}
test('does not accept somebody else’s download or an in-progress snapshot',async()=>{
  const f=fixture({id:42,state:'in_progress'});
  const output=verify(f.api,42,{expectedBytes:6});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.reads,1);
  f.change({id:77,state:'complete',fileSize:6},77);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.reads,1);
  assert.equal(f.listeners,1);
  f.change({id:42,state:'complete',fileSize:6,exists:true});
  await output;
  assert.equal(f.listeners,0);
});
test('fails explicitly on an interrupted, absent or partial generated file',async()=>{
  for (const [item,reason] of [
    [{id:42,state:'interrupted',error:'USER_CANCELED'},/Please retry chapter save/],
    [{id:42,state:'interrupted',error:'SERVER_FORBIDDEN'},/site denied this download/],
    [{id:42,state:'interrupted',error:'SERVER_UNAUTHORIZED'},/site denied this download/],
    [{id:42,state:'interrupted',error:'SERVER_BAD_CONTENT'},/Refresh the source page/],
    [{id:42,state:'interrupted',error:'FILE_NO_SPACE'},/destination is out of space/],
    [{id:42,state:'interrupted',error:'FILE_SECURITY_CHECK_FAILED'},/blocked this file for safety/],
    [{id:42,state:'interrupted',error:'NETWORK_FAILED'},/No complete save was verified/],
    [{id:42,state:'complete',fileSize:5},/verify the complete file/],
    [{id:42,state:'complete',fileSize:6,exists:false},/verify the complete file/],
    [undefined,/Check Downloads/],
  ]){
    const f=fixture(item);
    await assert.rejects(verify(f.api,42,{expectedBytes:6,canceledMessage:'Please retry chapter save'}),reason);
    assert.equal(f.listeners,0);
  }
});
test('abort or a failing API releases the observer, without retrying a save',async()=>{
  const f=fixture({id:42,state:'in_progress'});
  const abort=new AbortController();
  const output=verify(f.api,42,{signal:abort.signal});
  abort.abort();
  await assert.rejects(output,/No longer watching/);
  assert.equal(f.listeners,0);
  const failure=fixture();
  failure.api.search=()=>{throw Error('not supported');};
  await assert.rejects(verify(failure.api,42),/Check browser Downloads/);
  assert.equal(failure.listeners,0);
});


test('only confirmed user cancellation carries a retry classification',async()=>{
  for(const [error,expected] of [['USER_CANCELED','USER_CANCELED'],['SERVER_FORBIDDEN',undefined],['NETWORK_FAILED',undefined]]){
    const f=fixture({id:42,state:'interrupted',error});
    await assert.rejects(verify(f.api,42),failure=>failure.downloadReason===expected);
  }
});


test('uses the media response classification without confirming a JSON document',async()=>{
  const {unexpectedDocument}=require('../src/media-classifier.js');
  const item={id:42,state:'complete',mime:'Application/Problem+JSON; charset=utf-8',fileSize:5,exists:true};
  await assert.rejects(verify(fixture(item).api,42,{unexpectedDocument:mime=>unexpectedDocument(mime,{type:'video'})}),/problem document instead of media/);
  assert.equal(unexpectedDocument('application/json',{type:'video'}),'JSON document');
  assert.equal(unexpectedDocument('application/json',{type:'document',name:'playlist.json'}),null);
  for(const mime of ['application/octet-stream','image/svg+xml','application/xml','text/plain','text/vtt'])
    assert.equal(unexpectedDocument(mime,{type:'subtitle'}),null);
});
