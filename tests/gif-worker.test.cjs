const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const clipRenditions=['64x48','32x24','16x12'].map(size=>'https://video.twimg.com/ext_tw_video/1234567890/pu/vid/'+size+'/fixture.mp4');

async function worker(state='complete',duration=.1,captureFailure=false,changingFrames=false, fault='', retrySave=false, stage=null, fps=5, acceptAlternate=false){
 const {GIFEncoder}=await import('../vendor/gifenc/gifenc.mjs');
 const quantize=await import('../src/quantize.mjs'),utils=await import('../src/gif-utils.mjs'),dither=await import('../src/gif-dither-wasm.mjs');
 const messages=[],revoked=[],blobs=[],listeners=new Set(),events=new Map(),reads=[];
 const clipCase=fault==='short-alternate-range'||fault==='all-short-alternate-range';
 const [primary,shortAlternate,alternate]=clipCase?clipRenditions:
  ['https://fixture.test/video',null,'https://fixture.test/backup'];
 const clipFields=clipCase?['clip-editor','clip-start','clip-end','clip-error','clip-hint',
  'clip-use-start','clip-use-end','clip-reset','clip-cancel']:[];
 const elements=Object.fromEntries(['status','fill','step','detail','retry-export','dismiss-export','stop-export','alternate-export',...clipFields].map(id=>[id,{textContent:'',style:{},hidden:true,classList:{add(){}},
  focus(){},removeAttribute(){},addEventListener(name,fn){this[name]=fn;}}]));
 if(clipCase) elements['clip-editor'].addEventListener=(name,fn)=>{
  if(name==='submit')queueMicrotask(()=>fn({preventDefault(){}}));
 };
 let currentTime=0, sourceIndex=0, draws=0, downloadCalls=0;
 const video={duration,readyState:2,classList:{add(){},remove(){}},pause(){},get currentTime(){return currentTime;},
  set currentTime(value){currentTime=value;queueMicrotask(()=>events.get(
   sourceIndex===1&&(clipCase||fault==='late'&&value>=.39)?'error':'seeked')?.());},
  videoWidth:1,videoHeight:1,addEventListener:(n,f)=>events.set(n,f),removeEventListener:n=>events.delete(n),
  set src(value){sourceIndex++;currentTime=0;if(clipCase)this.duration=[.5,.2,fault==='all-short-alternate-range'?.3:.5][sourceIndex-1];
   queueMicrotask(()=>events.get('loadedmetadata')?.());}};
 let canceledFrameCallbacks=0;
 if(fault==='stop-frame'){
  video.requestVideoFrameCallback=()=>{setImmediate(()=>elements['stop-export'].click());return 1;};
  video.cancelVideoFrameCallback=()=>{canceledFrameCallbacks++;};
 }
 elements.video=video;elements.canvas={getContext:()=>({drawImage(){draws++;},getImageData:()=>{if(captureFailure)throw new Error('Frame capture failed');return {data:Uint8Array.of(changingFrames?Math.round(currentTime*100):255,0,0,255)};}})};
 let finish;const done=new Promise(resolve=>finish=resolve);let count=0;const closeTimers=[];
 const context={...quantize,...utils,...dither,GIFEncoder,AbortController,DOMException,document:{getElementById:id=>elements[id]},location:{hash:'#gif-fixture'},Blob,performance,Uint8Array,
 MediaForgeX:clipCase?require('../src/x-media.js'):fault?{gifSourceCandidates:()=>[primary,alternate]}:undefined,
 fetch:async (url,{signal})=>{
  reads.push(url);
  if(fault==='stop-fetch')return new Promise((_,reject)=>{
   signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
   setImmediate(()=>elements['stop-export'].click());
  });
  if(fault==='denied')return {ok:false,status:403};
  if(fault==='temporary'&&reads.length===1)return {ok:false,status:503};
  if(fault==='limited')return {ok:false,status:429};
  if(fault==='all-short'||(url===primary&&(fault==='short-always'||(fault==='short-once'&&reads.length===1)))){
   return new Response('short',{headers:{'Content-Type':'video/mp4','Content-Length':'14'}});
  }
  return {ok:true,blob:async()=>new Blob(['source fixture'])};
 },
 URL:{createObjectURL:blob=>{blobs.push(blob);return `blob:${++count}`;},revokeObjectURL:u=>revoked.push(u)},requestAnimationFrame:fn=>fn(),setTimeout:(fn,ms)=>{if(ms===500)queueMicrotask(fn);if(ms===5000||ms===7000)closeTimers.push(ms);return 0;},clearTimeout(){},scheduler:{yield:async()=>{}},
 chrome:{storage:{session:{get:async()=>({'gifJob:gif-fixture':{sourceUrl:primary,filename:'fixture.gif',fps,stage,...(clipCase?{reviewRange:true,resumeRange:{start:.05,end:.4},record:{type:'video',url:primary,variants:[{url:shortAlternate},{url:alternate}]}}:{})}})}},tabs:{},runtime:{sendMessage:m=>{messages.push(m);if(m.type==='mfgx:gifDone'){if(retrySave&&!m.ok&&downloadCalls===1)setImmediate(()=>elements['retry-export'].click());else if(acceptAlternate&&(!clipCase||reads.length===1)&&!m.ok&&!elements['alternate-export'].hidden)setImmediate(()=>elements['alternate-export'].click());else setImmediate(finish);}return Promise.resolve({ok:true});}},downloads:{download:async()=>{downloadCalls++;return 17;},onChanged:{addListener:f=>listeners.add(f),removeListener:f=>listeners.delete(f)},search:async()=>typeof state==='function'?state({messages,revoked,listeners,elements,outputBytes:blobs.at(-1)?.size}):[{id:17,fileSize:blobs.at(-1)?.size,state:retrySave&&downloadCalls>1?'complete':state,error:'USER_CANCELED'}]}}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../converter.js'),'utf8').replace(/^import [^\r\n]+;\r?\n/gm,''),context);
 await done;return {messages,revoked,listeners,elements,blobs,reads,draws,downloadCalls,closeTimers,canceledFrameCallbacks};
}
test('stopping a held GIF download cancels instead of trying another rendition',async()=>{
 const r=await worker('complete',.1,false,false,'stop-fetch');
 assert.deepEqual(r.reads,['https://fixture.test/video']);
 assert.equal(r.downloadCalls,0);
 assert.equal(r.blobs.length,0);
 assert.deepEqual(r.messages.filter(m=>m.type==='mfgx:gifDone').map(m=>[m.ok,m.cancelled]),[[false,true]]);
 assert.match(r.elements.status.textContent,/canceled/);
 assert.equal(r.elements['stop-export'].hidden,true);
 assert.equal(r.elements['retry-export'].hidden,true);
});
test('stopping a pending frame cancels the decoder callback and never saves',async()=>{
 const r=await worker('complete',.1,false,false,'stop-frame');
 assert.equal(r.canceledFrameCallbacks,1);
 assert.equal(r.downloadCalls,0);
 assert.equal(r.draws,0);
 assert.equal(r.messages.find(m=>m.type==='mfgx:gifDone').cancelled,true);
 assert.deepEqual(r.revoked,['blob:1']);
});
test('GIF retries a truncated best-quality transfer before falling back',async()=>{
 const r=await worker('complete',.1,false,false,'short-once');
 assert.deepEqual(r.reads,Array(2).fill('https://fixture.test/video'));
 assert.equal(r.messages.find(m=>m.type==='mfgx:gifDone').ok,true);
 assert.equal(r.downloadCalls,1);
});
test('GIF does not request an alternate or save by default after repeat truncation',async()=>{
 const r=await worker('complete',.1,false,false,'short-always');
 assert.deepEqual(r.reads,Array(2).fill('https://fixture.test/video'));
 assert.equal(r.downloadCalls,0);
 assert.equal(r.elements['alternate-export'].hidden,false);
 assert.equal(r.messages.find(m=>m.type==='mfgx:gifDone').ok,false);
});
test('explicit GIF alternate choice starts only the alternate and saves its validated output',async()=>{
 const r=await worker('complete',.1,false,false,'short-always',false,null,5,true);
 assert.deepEqual(r.reads,['https://fixture.test/video','https://fixture.test/video','https://fixture.test/backup']);
 assert.equal(r.messages.at(-1).ok,true);
 assert.equal(r.downloadCalls,1);
});
test('GIF reports exhausted truncated renditions without saving a partial result',async()=>{
 const r=await worker('complete',.1,false,false,'all-short',false,null,5,true);
 assert.deepEqual(r.reads,['https://fixture.test/video','https://fixture.test/video','https://fixture.test/backup','https://fixture.test/backup']);
 assert.equal(r.messages.find(m=>m.type==='mfgx:gifDone').ok,false);
 assert.match(r.elements.status.textContent,/video length did not match/);
 assert.equal(r.elements['retry-export'].hidden,false);
 assert.equal(r.downloadCalls,0);
});
test('GIF waits for disk completion before success and releases blobs afterward',async()=>{
 let checked=false;
 const result=await worker(({messages,revoked,listeners,elements,outputBytes})=>{
  if(checked)return [{id:17,state:'complete',fileSize:outputBytes}];
  checked=true;assert.equal(messages.some(m=>m.type==='mfgx:gifDone'),false);
  assert.equal(revoked.length,0);assert.match(elements.status.textContent,/Saving GIF/);
  assert.equal(elements['stop-export'].hidden,true);
  elements['stop-export'].click();
  queueMicrotask(()=>{for(const listener of listeners)listener({id:17,state:{current:'complete'}});});
  return [{id:17,state:'in_progress'}];
 });
 assert.equal(checked,true);assert.equal(result.messages.find(m=>m.type==='mfgx:gifDone').ok,true);
 assert.deepEqual(result.revoked,['blob:2','blob:1']);assert.equal(result.listeners.size,0);
});
test('interrupted GIF never reports saved and releases resources',async()=>{
 const result=await worker('interrupted');
 assert.equal(result.messages.find(m=>m.type==='mfgx:gifDone').ok,false);
 assert.match(result.elements.status.textContent,/GIF download interrupted/);
 assert.deepEqual(result.revoked,['blob:2','blob:1']);assert.equal(result.listeners.size,0);
});
test('a completed browser receipt with the wrong GIF length remains unverified',async()=>{
 const result=await worker(({outputBytes})=>[{id:17,state:'complete',fileSize:outputBytes-1}]);
 const receipt=result.messages.find(m=>m.type==='mfgx:gifDone');
 assert.equal(receipt.ok,false);
 assert.equal(receipt.uncertain,true);
 assert.match(receipt.error,/could not verify the full GIF file/);
 assert.equal(result.elements['retry-export'].hidden,true);
 assert.equal(result.downloadCalls,1);
 assert.equal(result.listeners.size,0);
});
test('already completed GIF download is recognized by snapshot',async()=>{
 const result=await worker();assert.equal(result.messages.find(m=>m.type==='mfgx:gifDone').ok,true);
 assert.equal(result.listeners.size,0);
});

// Read the actual emitted GIF block structure, not a simulated timing counter.
function gifDelays(bytes){
 let at=13;const delays=[];
 if(bytes[10]&128)at+=3*(1<<((bytes[10]&7)+1));
 function subblocks(){while(bytes[at])at+=1+bytes[at];at++;}
 while(at<bytes.length){
  const type=bytes[at++];if(type===0x3b)break;
  if(type===0x21){const label=bytes[at++];if(label===0xf9)delays.push(bytes.readUInt16LE(at+2));subblocks();}
  else if(type===0x2c){const fields=bytes[at+8];at+=9;if(fields&128)at+=3*(1<<((fields&7)+1));at++;subblocks();}
  else throw new Error(`Unexpected GIF block ${type}`);
 }
 return delays;
}
for(const duration of [655.2,655.4,700,1400])test(`static video retains ${duration}s across GIF delay boundaries`,async()=>{
 const result=await worker('complete',duration);
 assert.equal(result.messages.find(m=>m.type==='mfgx:gifDone').ok,true);
 const delays=gifDelays(Buffer.from(await result.blobs[1].arrayBuffer()));
 assert.equal(delays.reduce((sum,n)=>sum+n,0),Math.round(duration*100));
 assert.equal(delays.length,Math.ceil(duration/655.2));assert.ok(delays.every(n=>n>0&&n<=65535));
});

for(const duration of [0,NaN,Infinity])test(`invalid video duration ${duration} releases its source blob`,async()=>{
 const result=await worker('complete',duration);
 assert.equal(result.messages.find(m=>m.type==='mfgx:gifDone').ok,false);
 assert.match(result.elements.status.textContent,/video duration/);
 assert.equal(result.blobs.length,1);
 assert.deepEqual(result.revoked,['blob:1']);
 assert.equal(result.listeners.size,0);
});
test('frame extraction failure releases source without creating output',async()=>{
 const result=await worker('complete',.1,true);
 assert.equal(result.messages.find(m=>m.type==='mfgx:gifDone').ok,false);
 assert.match(result.elements.status.textContent,/Frame capture failed/);
 assert.equal(result.blobs.length,1);
 assert.deepEqual(result.revoked,['blob:1']);
 assert.equal(result.listeners.size,0);
});

for(const duration of [.001,.1,.21,.401,1.23])test(`GIF preserves fractional source duration ${duration}s`,async()=>{
 const result=await worker('complete',duration);
 assert.equal(result.messages.find(m=>m.type==='mfgx:gifDone').ok,true);
 const delays=gifDelays(Buffer.from(await result.blobs[1].arrayBuffer()));
 assert.equal(delays.reduce((sum,n)=>sum+n,0),Math.max(1,Math.round(duration*100)));
 assert.ok(delays.every(n=>n>0&&n<=65535));
});
test('changing-frame GIF keeps its final partial interval without stretching it',async()=>{
 const result=await worker('complete',.21,false,true);
 const delays=gifDelays(Buffer.from(await result.blobs[1].arrayBuffer()));
 assert.deepEqual(delays,[19,2]);
 assert.equal(result.messages.find(m=>m.type==='mfgx:gifDone').uniqueFrames,2);
});

for(const [duration,fps,count] of [[.21,50,10],[.41,40,17],[1.01,30,31],[1,50,50]])test(`changing GIF keeps its ${duration}s loop at a ${fps} fps target`,async()=>{
 const result=await worker('complete',duration,false,true,'',false,null,fps);
 const bytes=Buffer.from(await result.blobs[1].arrayBuffer()), delays=gifDelays(bytes);
 assert.equal(delays.reduce((a,b)=>a+b,0),Math.round(duration*100));
 assert.equal(delays.length,count);
 assert.ok(delays.every(delay=>delay>=2));
});


test('a failed late seek discards its frame state and encodes a complete backup from the beginning',async()=>{
 const result=await worker('complete',.61,false,true,'late',false,null,5,true);
 assert.equal(result.reads.length,2);
 assert.equal(result.draws,6); // two abandoned samples, four complete backup samples
 assert.equal(result.downloadCalls,1);
 assert.deepEqual(result.messages.filter(m=>m.type==='mfgx:gifDone').map(m=>m.ok),[false,true]);
 assert.deepEqual({...result.messages.at(-1).videoSize},{sourceWidth:1,sourceHeight:1,gifWidth:1,gifHeight:1,alternate:true});
 assert.deepEqual(gifDelays(Buffer.from(await result.blobs[2].arrayBuffer())),[20,20,19,2]);
 assert.deepEqual(result.revoked,['blob:1','blob:3','blob:2']);
});
test('explicit refusal and non-media failures do not fetch a fallback rendition',async()=>{
 for(const [status,captureFailure,fault,downloads] of [['complete',false,'denied',0],['complete',true,'alternate',0],['interrupted',false,'alternate',1]]){
  const result=await worker(status,.21,captureFailure,false,fault);
  assert.equal(result.reads.length,1);
  assert.equal(result.elements['alternate-export'].hidden,true);
  assert.equal(result.downloadCalls,downloads);
  assert.equal(result.messages.find(m=>m.type==='mfgx:gifDone').ok,false);
 }
});

test('a save interruption stays visible and retries the same encoded bytes without refetching',async()=>{
 const r=await worker('interrupted',.31,false,true,'',true);
 assert.deepEqual(r.messages.filter(m=>m.type==='mfgx:gifDone').map(m=>m.ok),[false,true]);
 assert.equal(r.downloadCalls,2);assert.equal(r.reads.length,1);
 assert.equal(r.blobs[1],r.blobs[2]);
 assert.deepEqual({...r.messages.at(-1).videoSize},{sourceWidth:1,sourceHeight:1,gifWidth:1,gifHeight:1,alternate:false});
 assert.deepEqual(r.closeTimers,[5000]);
});
test('terminal failed work stays open with its retry and a readable error',async()=>{
 const r=await worker('complete',.1,true);
 assert.equal(r.elements['retry-export'].hidden,false);
 assert.equal(r.elements['retry-export'].textContent,'Retry conversion');
 assert.equal(r.elements['dismiss-export'].hidden,false);
 assert.deepEqual(r.closeTimers,[]);
});
test('transport errors retry the same rendition once; refused and throttled responses stop',async()=>{
 const transient=await worker('complete',.31,false,true,'temporary');
 assert.equal(transient.messages.find(m=>m.type==='mfgx:gifDone').ok,true);
 assert.equal(transient.reads.length,2);assert.equal(transient.reads[0],transient.reads[1]);
 const limited=await worker('complete',.31,false,true,'limited');
 assert.equal(limited.reads.length,1);assert.match(limited.elements.status.textContent,/rate-limiting/);
});

test('reloading a converter with an unverified save never starts a duplicate',async()=>{
 const r=await worker('complete',.3,false,true,'',false,'saving');
 assert.equal(r.reads.length,0);assert.equal(r.downloadCalls,0);
 assert.equal(r.elements['retry-export'].hidden,true);
 assert.match(r.elements.detail.textContent,/Check Chrome Downloads/);
 assert.equal(r.messages.find(m=>m.type==='mfgx:gifDone').uncertain,true);
});


test('explicit GIF alternate skips a shorter rendition without changing the reviewed range',async()=>{
 const primaryOnly=await worker('complete',.5,false,false,'short-alternate-range');
 assert.deepEqual(primaryOnly.reads,clipRenditions.slice(0,1));
 assert.equal(primaryOnly.downloadCalls,0);
 const result=await worker('complete',.5,false,false,'short-alternate-range',false,null,5,true);
 assert.deepEqual(result.reads,clipRenditions);
 const outcomes=result.messages.filter(m=>m.type==='mfgx:gifDone');
 assert.deepEqual(outcomes.map(m=>m.ok),[false,true]);
 assert.equal(result.downloadCalls,1);
 assert.equal(outcomes[1].startSeconds,.05);
 assert.equal(outcomes[1].endSeconds,.4);
 assert.equal(outcomes[1].videoSize.alternate,true);
});

test('explicit GIF alternate cannot silently shorten a reviewed range to make it fit',async()=>{
 const result=await worker('complete',.5,false,false,'all-short-alternate-range',false,null,5,true);
 assert.deepEqual(result.reads,clipRenditions);
 const outcomes=result.messages.filter(m=>m.type==='mfgx:gifDone');
 assert.deepEqual(outcomes.map(m=>m.ok),[false,false]);
 assert.equal(result.downloadCalls,0);
 assert.match(result.elements.status.textContent,/original range was kept/i);
});
