'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const engine=import('../src/workshop/worker-budget.mjs');

function fixture({throwOnPost=false}={}){
  let pending;
  const worker=new EventTarget();
  worker.terminations=0;
  worker.terminate=()=>worker.terminations++;
  worker.postMessage=value=>{
    if(throwOnPost)throw Error('Fixture post failure');
    worker.posted=value;
  };
  const clock={
    setTimer(fn,ms){assert.equal(ms,7500);assert.equal(pending,undefined);pending=fn;return 1;},
    clearTimer(id){assert.equal(id,1);pending=undefined;},
  };
  return {worker,clock,expire:()=>pending?.(),live:()=>Boolean(pending)};
}

test('one real worker message completes only once and stops its deadline',async()=>{
  const {runOneShotWorker}=await engine;
  const f=fixture(), payload={a:1};
  const job=runOneShotWorker(f.worker,payload,7500,f.clock);
  assert.equal(f.worker.posted,payload);
  f.worker.dispatchEvent(new MessageEvent('message',{data:{answer:true}}));
  assert.deepEqual(await job.result,{state:'message',data:{answer:true}});
  assert.equal(f.live(),false);
  assert.equal(job.cancel(),false);
  f.expire();
  assert.equal(f.worker.terminations,1);
});

test('timeouts, cancellation, worker errors, and rejected input terminate without delivering a partial result',async()=>{
  const {runOneShotWorker}=await engine;
  for(const state of ['deadline','canceled','error','messageerror','post-failure']){
    const f=fixture({throwOnPost:state==='post-failure'});
    const job=runOneShotWorker(f.worker,'test',7500,f.clock);
    if(state==='deadline')f.expire();
    if(state==='canceled')assert.equal(job.cancel(),true);
    if(['error','messageerror'].includes(state)) f.worker.dispatchEvent(new Event(state));
    f.worker.dispatchEvent(new MessageEvent('message',{data:'too late'}));
    assert.deepEqual(await job.result,{state:['deadline','canceled'].includes(state)?state:'failed'});
    assert.equal(f.live(),false);
    assert.equal(f.worker.terminations,1);
    assert.equal(job.cancel(),false);
  }
});
