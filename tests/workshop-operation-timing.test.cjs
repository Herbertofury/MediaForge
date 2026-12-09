const assert=require('node:assert/strict');
const test=require('node:test');

test('Workshop measures only explicitly named first-party work and holds only eight ephemeral outcomes',async()=>{
  const {createOperationTiming}=await import('../src/workshop/operation-timing.mjs');
  let clock=0;
  const log=createOperationTiming(()=>clock);
  assert.throws(()=>log.begin('script-from-page'),/Unknown Workshop/);
  const beforeClear=log.begin('rules');
  log.clear(); clock=1; beforeClear('canceled');
  assert.deepEqual(log.recent(),[]);
  const metadata=log.begin('metadata'); clock=3;metadata('complete',11);metadata('complete');
  assert.deepEqual(log.recent(),[{kind:'metadata',outcome:'complete',elapsedMs:2,workerMs:null}]);
  for(let i=0;i<9;i++){const done=log.begin('rules');clock+=5;done('complete',3);}
  assert.equal(log.recent().length,8);
  assert.deepEqual(log.recent()[0],{kind:'rules',outcome:'complete',elapsedMs:5,workerMs:3});
  const source=log.begin('source-diff');clock+=12;source('complete',7);
  assert.deepEqual(log.recent()[0],{kind:'source-diff',outcome:'complete',elapsedMs:12,workerMs:7});
  const canceled=log.begin('source-diff');clock+=6;canceled('canceled');
  assert.deepEqual(log.recent()[0],{kind:'source-diff',outcome:'canceled',elapsedMs:6,workerMs:null});
  const syntax=log.begin('syntax'); clock+=10; syntax('refused',3);
  assert.deepEqual(log.recent()[0],{kind:'syntax',outcome:'refused',elapsedMs:10,workerMs:3});
  const report=log.report();
  assert.deepEqual(Object.keys(report),['format','version','scope','samples']);
  assert.equal(report.version,1);
  assert.equal(report.format,'mediaforge-workshop-operation-timings');
  assert.equal(report.scope,'this-tab-workshop-operations');
  assert.deepEqual(report.samples,log.recent());
  assert.deepEqual(Object.keys(report.samples[0]),['kind','outcome','elapsedMs','workerMs']);
  log.clear(); assert.equal(log.recent().length,0);
  assert.equal(log.report().samples.length,0);
  assert.equal(report.samples.length,8,'a deliberately saved snapshot is independent from later operations');
});
