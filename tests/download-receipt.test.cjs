'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {browserDownloadResult,trackSelectionBatch,refreshDownloadReceipt,changeTrackedDownload,isReceiptSender}=require('../src/background.js');

function fixture() {
  const items=new Map(), storage={}, emitted=[], calls=[], queries=[];
  const origin='chrome-extension://localtest/';
  let writesRefused=false;
  const session={
    get:async key=>({[key]:structuredClone(storage[key])}),
    set:async data=>{
      if(writesRefused)throw new Error('storage unavailable');
      Object.assign(storage,structuredClone(data));
      emitted.push(structuredClone(data.mfgxDownloadBatchLast));
    },
  };
  global.chrome={
    downloads:{
      download:async input=>{
        calls.push(input);
        if(input.url.endsWith('start-error.mp4'))throw new Error('Start refused');
        const id=calls.length;
        items.set(id,{id,state:input.url.endsWith('quick.mp4')?'complete':'in_progress',exists:true});
        return id;
      },
      search:async query=>{
        queries.push(query);
        const item=items.get(query.id);
        return item?[structuredClone(item)]:[];
      }
    },
    storage:{session,local:{get:async defaults=>defaults}},
    runtime:{id:'localtest',getURL:path=>origin+path}
  };
  return {items,calls,queries,emitted,storage,origin,refuse:()=>{writesRefused=true;}};
}
const media=url=>({url:'https://video.example/'+url,type:'video'});
const last=f=>f.storage.mfgxDownloadBatchLast;

test('only browser-confirmed downloads count as saved, including fast completions',async()=>{
  const f=fixture();
  const receipt=await trackSelectionBatch([
    media('quick.mp4'),media('slow.mp4'),media('slow.mp4'),media('start-error.mp4'),{url:'file:///ignored'}
  ],2,1);
  assert.equal(f.emitted[0].phase,'queueing');
  assert.equal(f.emitted[0].items.length,0);
  assert.equal(receipt.failedToStart,1);
  assert.equal(receipt.skipped,3);
  assert.equal(receipt.pageLocal,1);
  assert.equal(receipt.duplicate,1);
  assert.deepEqual(receipt.items.map(i=>i.state),['saved','pending']);
  assert.equal(f.calls.length,3);
  assert.ok(f.calls.every(x=>x.conflictAction==='uniquify'));
  assert.doesNotMatch(JSON.stringify(last(f)), /https?:/);
  f.items.set(99,{id:99,state:'complete'});
  const before=f.queries.length;
  await changeTrackedDownload(99);
  assert.equal(f.queries.length,before);
  f.items.set(2,{id:2,state:'interrupted',error:'SERVER_FORBIDDEN'});
  await changeTrackedDownload(2);
  assert.deepEqual(last(f).items[1],{id:2,name:'slow.mp4',state:'failed',reason:'SERVER_FORBIDDEN'});
  f.items.set(2,{id:2,state:'complete',exists:true});
  const later=await refreshDownloadReceipt();
  assert.equal(later.items[1].state,'saved');
  f.items.delete(1);
  assert.equal((await refreshDownloadReceipt()).items[0].state,'unconfirmed');
  assert.ok(f.queries.every(q=>Object.keys(q).join('')==='id'));
});

test('status does not promote missing, failed, or wrong-ID browser records',()=>{
  assert.equal(browserDownloadResult({id:1},{id:2,state:'complete'}).state,'unconfirmed');
  assert.equal(browserDownloadResult({id:1},{id:1,state:'complete',exists:false}).state,'missing');
  assert.deepEqual(browserDownloadResult({id:1},{id:1,state:'interrupted',error:'https://secret'}),{id:1,state:'failed',reason:'INTERRUPTED'});
});

test('private receipt access requires exact extension top frame',()=>{
  const {origin}=fixture(), url=origin+'sidepanel.html';
  assert.equal(isReceiptSender({id:'localtest',url,frameId:0}),true);
  assert.equal(isReceiptSender({id:'localtest',url,tab:{url},frameId:0}),true);
  for(const sender of [{id:'localtest',url,frameId:1},{id:'other',url},{id:'localtest',url,tab:{url:'https://example.org'}},{id:'localtest',url:origin+'converter.html'}])
    assert.equal(isReceiptSender(sender),false);
});

test('failed intent storage and over-limit selection do not start a single download',async()=>{
  const f=fixture();
  await assert.rejects(trackSelectionBatch(Array(1001).fill(media('v.mp4')),0,0),/1,000/);
  f.refuse();
  await assert.rejects(trackSelectionBatch([media('v.mp4')],0,0),/storage unavailable/);
  assert.equal(f.calls.length,0);
});
