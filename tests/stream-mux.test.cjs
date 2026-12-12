'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mux,muxStaged}=require('../src/stream-mux.js');
const tracks=[{resources:[{bytes:new Uint8Array([1])}]}];
function fixture(reply){
  const worker={calls:0,terminated:0,postMessage(data,transfers){
    this.calls++;assert.deepEqual(data,tracks);
    assert.deepEqual(transfers,[tracks[0].resources[0].bytes.buffer]);
    if(reply)queueMicrotask(()=>this.onmessage({data:reply}));
  },terminate(){this.terminated++;}};
  return worker;
}
test('only a successful mux reply returns bytes and the worker is always terminated',async()=>{
  const bytes=Uint8Array.of(1,2);
  const good=fixture({ok:true,bytes});
  assert.equal(await mux({tracks},new AbortController().signal,{start:()=>good}),bytes);
  assert.equal(good.terminated,1);
  const invalid=fixture({ok:true,bytes:Uint8Array.of()});
  await assert.rejects(mux({tracks},new AbortController().signal,{start:()=>invalid}),/No alternate source/);
  assert.equal(invalid.terminated,1);
});
test('cancel terminates the live mux and late results cannot turn a cancel into success',async()=>{
  const worker=fixture();
  const c=new AbortController();
  const pending=mux({tracks},c.signal,{start:()=>worker});
  assert.equal(worker.calls,1);
  c.abort();
  worker.onmessage({data:{ok:true,bytes:Uint8Array.of(1)}});
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(worker.terminated,1);
  await assert.rejects(mux({tracks},c.signal,{start:()=>assert.fail('must not start')}),{name:'AbortError'});
});
test('worker deadline rejects and terminates without returning a partial result',async()=>{
  const worker=fixture();
  await assert.rejects(mux({tracks},new AbortController().signal,{start:()=>worker,timeout:1}),/timed out/);
  assert.equal(worker.terminated,1);
});

test('staged worker can report only a bounded complete byte count, never a memory blob',async()=>{
  const stage={tracks,total:2000};
  const start=response=>()=>({
    postMessage(payload,transfers){assert.equal(payload,stage);assert.deepEqual(transfers,[]);queueMicrotask(()=>this.onmessage({data:response}));},
    terminate(){}
  });
  const signal=new AbortController().signal;
  assert.equal(await muxStaged(stage,signal,{start:start({ok:true,bytes:4096})}),4096);
  for(const bytes of [0,128*1024*1024+1,Uint8Array.of(1),Infinity]){
    await assert.rejects(muxStaged(stage,signal,{start:start({ok:true,bytes})}),/No alternate source/);
  }
});
