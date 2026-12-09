'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm');
const source=fs.readFileSync(path.resolve(__dirname,'../src/x-interceptor.js'),'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const url='/i/api/graphql/safe-fixture';
const encoder=new TextEncoder();

function init(reader, { body=true }={}) {
  const observed=[], posted=[];
  const original={clone:()=>({body:body?{getReader:()=>reader}:null,
    text:()=>{throw Error('Unbounded clone.text() was used');}})};
  const response=Promise.resolve(original);
  const location=new URL('https://x.com/fixture');
  const window={location,fetch:()=>response,postMessage:(data,origin)=>posted.push([data,origin])};
  const document={readyState:'loading',addEventListener:()=>{}};
  const parser={collectMedia:data=>{observed.push(data);return [data];},mediaFingerprint:x=>x.video_info};
  vm.runInNewContext(source,{window,location,document,MediaForgeX:parser,XMLHttpRequest:class{},URL,
    TextDecoder,queueMicrotask});
  return {window,observed,posted,original,response};
}

test('observes complete UTF-8 across chunk boundaries without replacing the page response',async()=>{
  const raw=encoder.encode(JSON.stringify({video_info:'caf\u00e9 \u{1f3a8}'}));
  let i=0,canceled=0,released=0;
  const reader={
    read:async()=>{
      if(i>=raw.length)return {done:true};
      const start=i++;
      return {value:raw.subarray(start,i),done:false};
    },
    cancel:async()=>{canceled++;},
    releaseLock:()=>{released++;},
  };
  const {window,observed,posted,original,response}=init(reader);
  const fetch=window.fetch(url);
  assert.equal(fetch,response);
  assert.equal(await fetch,original);
  await tick();
  assert.equal(observed[0]?.video_info,'caf\u00e9 \u{1f3a8}');
  assert.equal(posted[0]?.[1],'https://x.com');
  assert.equal(canceled,0);
  assert.equal(released,1);
});

test('cancels only the clone before consuming the rest of an oversized response',async()=>{
  const mib=new Uint8Array(1024*1024).fill(97);
  const tracked={reads:0,canceled:0,released:0};
  const reader={
    read:async()=>{tracked.reads++;if(tracked.reads>36)throw Error('Read beyond observation budget');return {value:mib,done:false};},
    cancel:()=>{tracked.canceled++;return new Promise(()=>{});}, // page never closes its tee branch
    releaseLock:()=>{tracked.released++;},
  };
  const {window,observed,posted,original}=init(reader);
  assert.equal(await window.fetch(url),original);
  await tick();
  assert.deepEqual(tracked,{reads:36,canceled:1,released:1});
  assert.equal(observed.length,0);
  assert.equal(posted.length,0);
});

test('unrelated requests and unavailable clone streams leave page fetch alone',async()=>{
  const reader={read:async()=>{throw Error('Unexpected reader');}};
  const disabled=init(reader,{body:false});
  assert.equal(await disabled.window.fetch(url),disabled.original);
  assert.equal(await disabled.window.fetch('https://other.example/i/api/graphql/fixture'),disabled.original);
  await tick();
  assert.equal(disabled.observed.length,0);
});
