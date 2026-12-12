'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const get=(leaf)=>fs.readFileSync(path.join(__dirname,'..',leaf),'utf8');
const candidate=get('src/background.js'),panelSource=get('sidepanel.js');
const sourcefiles=Object.fromEntries(['x-media.js','media-classifier.js','download-path.js'].map(n=>[n,get('src/'+n)]));
const base='chrome-extension://fixture-id/';
const oldJob='a88a5555-a333-4a77-b111-2434567890ab';
const newJob='b88b5555-b333-4b77-b111-2434567890ab';
const tab=42,source=8;
const originalMedia='https://fixture-source.invalid/original.webm';
const replacement='https://unrelated-page.invalid/a-different-video';
const sourceSender={id:'fixture-id',tab:{id:source,url:'https://fixture-source.invalid/post'},frameId:3,
  url:'https://fixture-source.invalid/embed',documentId:'source-doc'};
const panelSender={id:'fixture-id',url:base+'sidepanel.html',frameId:0};
const senderWorker={id:'fixture-id',url:base+'converter.html#'+oldJob,tab:{id:tab,url:base+'converter.html#'+oldJob},frameId:0};
const makeJob=(extra={})=>({id:oldJob,sourceUrl:originalMedia,record:{type:'video',url:originalMedia},filename:'same-original.gif',
  sourceTabId:source,sourceFrameId:sourceSender.frameId,sourceDocumentId:sourceSender.documentId,saveAs:true,reviewRange:true,
  quality:'maximum',fps:50,resumeRange:{start:1,end:2,duration:4},...extra});
const navigation=(extra={})=>({id:tab,url:replacement,status:'complete',...extra});
function harness(js,{job=makeJob(),currentTab=navigation(),last,session=true}={}){
  const journal={['gifJob:'+oldJob]:job,['gifWorker:'+tab]:oldJob};
  if(last)journal.mfgxGifLast=last;
  const writes=[],opened=[],updates=[],sourceMessages=[],getCalls=[];
  let downloads=0;
  const ev=()=>({fn:null,addListener(fn){this.fn=fn;}});
  const area={
    async get(keys){const list=Array.isArray(keys)?keys:typeof keys==='string'?[keys]:Object.keys(keys||journal);
      return Object.fromEntries(list.filter(k=>Object.hasOwn(journal,k)).map(k=>[k,structuredClone(journal[k])]));},
    async set(obj){writes.push(structuredClone(obj));Object.assign(journal,structuredClone(obj));},
    async remove(keys){for(const k of Array.isArray(keys)?keys:[keys])delete journal[k];}
  };
  const chrome={
    runtime:{id:'fixture-id',getURL:p=>base+p,onMessage:ev(),onInstalled:ev()},
    action:{onClicked:ev()},downloads:{async download(){downloads++;throw new Error('downloads not allowed')}},
    storage:{local:area,...(session?{session:area}:{})},
    tabs:{onRemoved:ev(),async get(n){getCalls.push(n);
      if(n===tab&&currentTab) return currentTab;
      if(n===99&&opened.length)return {id:99,url:opened.at(-1).url,status:'complete'};
      throw new Error('fixture has no such tab');},
      async update(n,patch){updates.push({n,patch});return {};},
      async create(options){opened.push(structuredClone(options));return{id:99};},
      async sendMessage(n,payload,scope){sourceMessages.push({n,payload:structuredClone(payload),scope:structuredClone(scope)});}
    }
  };
  const ctx=vm.createContext({URL,TextEncoder,TextDecoder,AbortSignal,AbortController,chrome,console,
    crypto:{randomUUID:()=>newJob},setTimeout,clearTimeout,Response,fetch:()=>{throw Error('network not allowed');},
    module:{exports:{}}});
  ctx.importScripts=(...files)=>files.forEach(n=>vm.runInContext(sourcefiles[n],ctx,{filename:n}));
  vm.runInContext(js,ctx,{filename:'sealed-background.js'});
  function message(type,sender=sourceSender,extra={}){
    return new Promise((resolve,reject)=>{
      const keep=chrome.runtime.onMessage.fn({type,jobId:oldJob,converterTabId:tab,...extra},sender,r=>resolve(structuredClone(r)));
      if(!keep)queueMicrotask(()=>resolve(undefined));
    });
  }
  return {journal,writes,opened,updates,sourceMessages,getCalls,message,close:()=>ctx.module.exports.closedGif(tab),
    downloads:()=>downloads};
}

test('explicit owned source action publishes exactly one terminal report, then original bytes/settings can be retried',async()=>{
  const h=harness(candidate);
  const [result]=await Promise.all([h.message('mfgx:openSourceGif'),h.message('mfgx:openSourceGif'),h.close()]);
  assert.equal(result.reconciled,true);
  assert.match(result.error,/Retry last GIF/);
  assert.equal(h.journal.mfgxGifLast.status,'failed');
  assert.equal(h.journal.mfgxGifLast.tabId,null);
  const made=h.writes.filter(x=>x.mfgxGifLast?.status==='failed');
  assert.equal(made.length,1);
  assert.equal(made[0]['gifJob:'+oldJob],null);
  assert.equal(made[0]['gifWorker:'+tab],null);
  assert.equal(h.sourceMessages.length,1);
  assert.deepEqual(h.sourceMessages[0].scope,{documentId:sourceSender.documentId});
  assert.match(h.sourceMessages[0].payload.error,/Retry last GIF/);
  assert.equal(h.opened.length,0);
  assert.equal(h.updates.length,0);
  assert.equal(h.downloads(),0);
  const retry=await h.message('mfgx:retryClosedGif',panelSender);
  assert.equal(retry.ok,true);
  assert.equal(h.opened[0].url,base+'converter.html#'+newJob);
  const clone=h.journal['gifJob:'+newJob];
  assert.equal(clone.sourceUrl,originalMedia);
  assert.equal(clone.record.url,originalMedia);
  assert.equal(clone.saveAs,true);
  assert.equal(clone.quality,'maximum');
  assert.equal(clone.fps,50);
  assert.deepEqual(clone.resumeRange,{start:1,end:2,duration:4});
  assert.equal(h.downloads(),0);
});

test('preserves normal focus, refuses fragment/pending/inaccessible/discarded without terminal write',async()=>{
  const exact=harness(candidate,{currentTab:navigation({url:base+'converter.html#'+oldJob})});
  assert.equal((await exact.message('mfgx:openSourceGif')).ok,true);
  assert.equal(exact.updates.length,1);
  assert.equal(exact.writes.length,0);
  for(const currentTab of [
    navigation({url:base+'converter.html#new-location'}),
    navigation({status:'loading'}),
    navigation({pendingUrl:base+'converter.html#'+oldJob}),
    navigation({url:'about:blank'}),
    navigation({discarded:true}),
    navigation({id:67}),
    navigation({url:undefined}),
    null,
  ]){
    const h=harness(candidate,{currentTab});
    assert.equal((await h.message('mfgx:openSourceGif')).ok,false);
    assert.equal(h.writes.length,0);
    assert.equal(h.updates.length,0);
  }
});

test('foreign source document, subframe, tab or panel sender cannot read the other tab',async()=>{
  for(const sender of [
    {...sourceSender,documentId:'source-was-replaced'},
    {...sourceSender,frameId:4},
    {...sourceSender,tab:{...sourceSender.tab,id:19}},
    {...sourceSender,id:'other-extension'},
  ]){
    const h=harness(candidate);
    assert.equal((await h.message('mfgx:openSourceGif',sender)).ok,false);
    assert.equal(h.getCalls.length,0);assert.equal(h.writes.length,0);
  }
  const h=harness(candidate,{last:{jobId:oldJob,status:'failed',tabId:tab}});
  assert.equal((await h.message('mfgx:openPanelGif',sourceSender)).ok,false);
  assert.equal(h.getCalls.length,0);
});

test('current sidebar resolves abandoned failed converter; an old/saved sidebar row is non-authoritative',async()=>{
  const last={jobId:oldJob,status:'failed',tabId:tab};
  const h=harness(candidate,{job:makeJob({stage:'failed',error:'Could not read media'}),last});
  const r=await h.message('mfgx:openPanelGif',panelSender);
  assert.equal(r.reconciled,true);
  assert.match(r.report.error,/Could not read media/);
  assert.ok(r.report.closedRetryUntil>Date.now());
  for(const seen of [{...last,jobId:newJob},{...last,status:'saved'},{...last,tabId:19},null]){
    const unreconciled=harness(candidate,{last:seen});
    assert.equal((await unreconciled.message('mfgx:openPanelGif',panelSender)).ok,false);
    assert.equal(unreconciled.getCalls.length,0);
    assert.equal(unreconciled.writes.length,0);
  }
});

test('saving, access refusal, expired retry and browsers without session storage cannot retry',async()=>{
  for(const opt of [
    {job:makeJob({stage:'saving'})},
    {job:makeJob({stage:'failed',error:'Access refused',retryBlocked:true})},
    {job:makeJob({retryExpiresAt:Date.now()-1})},
    {session:false},
  ]){
    const h=harness(candidate,opt);
    const r=await h.message('mfgx:openSourceGif');
    assert.equal(r.reconciled,true);
    assert.equal(r.report.closedRetryUntil,undefined);
    assert.doesNotMatch(r.report.error,/Retry last GIF/);
    const retry=await h.message('mfgx:retryClosedGif',panelSender);
    assert.equal(retry.ok,false);
    assert.equal(h.opened.length,0);
    assert.equal(h.downloads(),0);
  }
});

test('already explicitly canceled stays canceled after attempting to reopen',async()=>{
  const h=harness(candidate,{currentTab:navigation({url:base+'converter.html#'+oldJob})});
  assert.equal((await h.message('mfgx:gifDone',senderWorker,{ok:false,cancelled:true})).ok,true);
  assert.equal(h.journal.mfgxGifLast.status,'canceled');
  assert.equal((await h.message('mfgx:openSourceGif')).ok,false);
  assert.equal(h.journal.mfgxGifLast.status,'canceled');
  assert.equal(h.writes.length,1);
});


test('the actual sidebar handler uses the owned route, shows the retry receipt, and preserves a newer result',async()=>{
  const source=panelSource;
  const left=source.indexOf("gifOpen?.addEventListener('click'");
  const right=source.indexOf("gifRetry?.addEventListener('click'",left);
  assert.ok(left>=0&&right>left);
  const before={jobId:oldJob,tabId:tab,status:'failed'};
  const newer={jobId:newJob,tabId:99,status:'failed'};
  const report={...before,tabId:null,closedRetryUntil:Date.now()+60000};
  const calls=[],shown=[];
  let click,resolve;
  const gifOpen={disabled:false,addEventListener(type,fn){assert.equal(type,'click');click=fn;}};
  const ctx=vm.createContext({gifOpen,lastGifReport:before,gifMessage:{textContent:''},
    showGifResult(r){shown.push(structuredClone(r));},
    sendRuntime(request){calls.push(structuredClone(request));return new Promise(r=>{resolve=r;});}});
  vm.runInContext(source.slice(left,right),ctx,{filename:'sidepanel-actual-handler.js'});
  await click({isTrusted:false});assert.equal(calls.length,0);
  const req=click({isTrusted:true});
  assert.equal(gifOpen.disabled,true);
  await click({isTrusted:true});
  assert.deepEqual(calls,[{type:'mfgx:openPanelGif',jobId:oldJob,converterTabId:tab}]);
  resolve({ok:false,reconciled:true,report});await req;
  assert.deepEqual(shown,[report]);assert.equal(gifOpen.disabled,false);
  const stale=click({isTrusted:true});
  ctx.lastGifReport=newer;
  resolve({ok:false,reconciled:true,report});await stale;
  assert.equal(shown.length,1);
});
