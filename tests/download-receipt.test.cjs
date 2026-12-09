'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {startDownload,browserDownloadResult,trackSelectionBatch,refreshDownloadReceipt,changeTrackedDownload,isReceiptSender}=require('../src/background.js');

function fixture() {
  const items=new Map(), storage={}, emitted=[], calls=[], queries=[];
  const origin='chrome-extension://localtest/';
  let writesRefused=false;
  const session={
    get:async key=>Object.fromEntries([key].flat().map(k=>[k,structuredClone(storage[k])])),
    remove:async keys=>{for(const key of [keys].flat())delete storage[key];},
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
function freshWorker(){
  const path=require.resolve('../src/background.js');
  const {runtime}=chrome;
  try {
    delete chrome.runtime; // Extension listeners are not needed in the Node fixture.
    delete require.cache[path];
    return require(path);
  } finally { chrome.runtime=runtime; }
}

test('an extension host without a download API refuses explicitly before preparing a transfer',async()=>{
  const f=fixture();
  delete chrome.downloads;
  let settingsRead=false;
  chrome.storage.local.get=()=>{settingsRead=true;throw Error('Unexpected read');};
  await assert.rejects(startDownload(media('original.mp4')),/This browser does not support MediaForge downloads. No file was saved./);
  assert.equal(settingsRead,false);
  assert.deepEqual(f.calls,[]);
});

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


test('a stopped worker recovers settled IDs, one unknown start, and the untouched tail',async()=>{
  const f=fixture();
  const api=chrome.downloads;
  const start=api.download;
  let markAttempt;
  const entered=new Promise(resolve=>{markAttempt=resolve;});
  api.download=async input=>{
    if(input.url.endsWith('lost.mp4')){
      await start(input);
      markAttempt();
      return new Promise(()=>{});
    }
    return start(input);
  };
  void trackSelectionBatch([
    ...Array.from({length:16},(_,i)=>media(i+'-quick.mp4')),
    media('start-error.mp4'),media('lost.mp4'),media('tail.mp4')
  ],0,0);
  await entered;
  const rebuilt=freshWorker();
  const result=await rebuilt.refreshDownloadReceipt();
  assert.equal(result.phase,'tracking');
  assert.equal(result.items.length,16);
  assert.ok(result.items.every(row=>row.state==='saved'));
  assert.equal(result.failedToStart,1);
  assert.equal(result.unconfirmedStarts,1);
  assert.equal(result.notAttempted,1);
  assert.equal(f.calls.length,18);
  assert.equal(f.queries.length,16);
  assert.ok(f.queries.every(query=>query.id<=16));
  assert.deepEqual(Object.keys(f.storage),['mfgxDownloadBatchLast']);
  assert.deepEqual(await rebuilt.refreshDownloadReceipt(),result);
  assert.equal(f.calls.length,18);
});

test('loss of the progress journal never starts the remaining downloads',async()=>{
  const f=fixture();
  const start=chrome.downloads.download;
  chrome.downloads.download=async input=>{
    const id=await start(input);
    if(id===1)f.refuse();
    return id;
  };
  await assert.rejects(freshWorker().trackSelectionBatch([media('quick.mp4'),media('tail.mp4')],0,0),/storage unavailable/);
  assert.equal(f.calls.length,1);
  assert.equal(last(f).attempting,true);
  assert.equal(last(f).settled,0);
});

test('queued direct downloads use top observed bytes and collapse stale duplicate renditions',async()=>{
 const f=fixture();
 const origin='https://video.twimg.com/ext_tw_video/12345678/pu/vid/';
 const small=origin+'640x360/a.mp4', large=origin+'1920x1080/quick.mp4';
 const variants=[{url:small},{url:large}];
 await freshWorker().trackSelectionBatch([{type:'video',url:small,variants},{type:'video',url:large,variants}],0,0);
 assert.deepEqual(f.calls.map(row=>row.url),[large]);
});

test('queued original downloads choose real bitrate evidence after a preview update',async()=>{
 const f=fixture();
 const X=require('../src/x-media.js');
 const origin='https://video.twimg.com/ext_tw_video/12345678/pu/vid/';
 const variants=[
   {url:origin+'640x360/preview.mp4',bitrate:6000000},
   {url:origin+'1920x1080/no-bitrate.mp4'},
   {url:origin+'1920x1080/measured.mp4',bitrate:2200000}
 ];
 const observations=variants.map(variant=>X.normalizeMediaEntity({
   type:'video',media_key:'7_owned',video_info:{variants:[variant]}
 },{tweetId:'123456789'},0));
 const observed=observations.reduce(X.mergeRecord);
 await freshWorker().trackSelectionBatch([observed],0,0);
 assert.deepEqual(f.calls.map(row=>row.url),[variants[2].url]);
});

test('download receipt distinguishes a completed web page from verified media',()=>{
 const row={id:5,name:'source.mp4',state:'pending'};
 const exported=require('../src/background.js').browserDownloadResult;
 assert.deepEqual(exported(row,{id:5,state:'complete',mime:'TEXT/HTML; charset=UTF-8'}),
    {...row,state:'unexpected',reason:'HTML_INSTEAD_OF_MEDIA'});
 assert.equal(exported(row,{id:5,state:'complete',mime:'application/octet-stream'}).state,'saved');
 assert.equal(exported(row,{id:5,state:'complete',exists:false,mime:'text/html'}).state,'missing');
 assert.equal(exported({id:5,name:'original.html'},{id:5,state:'complete',mime:'text/html'}).state,'saved');
});

test('selected sources request an original post photo but preserve a separately selected avatar and poster',async()=>{
 const f=fixture();
 const base='https://pbs.twimg.com';
 const photo=base+'/media/PHOTO.png?name=small';
 const avatar=base+'/profile_images/12/avatar_normal.jpg';
 const poster=base+'/ext_tw_video_thumb/123/pu/img/poster.jpg';
 const records=[photo,avatar,poster].map(url=>({type:'image',url}));
 const receipt=await freshWorker().trackSelectionBatch(records,0,0);
 assert.equal(receipt.items.length,3);
 assert.deepEqual(f.calls.map(row=>row.url),[base+'/media/PHOTO?name=orig&format=png',avatar,poster]);
});