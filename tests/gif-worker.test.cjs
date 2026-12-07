const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

async function worker(state='complete',duration=.1,captureFailure=false,changingFrames=false, fault=''){
 const {GIFEncoder}=await import('../vendor/gifenc/gifenc.mjs');
 const quantize=await import('../src/quantize.mjs'),utils=await import('../src/gif-utils.mjs');
 const messages=[],revoked=[],blobs=[],listeners=new Set(),events=new Map(),reads=[];
 const primary='https://fixture.test/video',alternate='https://fixture.test/backup';
 const elements=Object.fromEntries(['status','fill','step','detail'].map(id=>[id,{textContent:'',style:{},classList:{add(){}}}]));
 let currentTime=0, sourceIndex=0, draws=0, downloadCalls=0;
 const video={duration,readyState:2,get currentTime(){return currentTime;},set currentTime(value){currentTime=value;queueMicrotask(()=>events.get(fault==='late'&&sourceIndex===1&&value>=.39?'error':'seeked')?.());},videoWidth:1,videoHeight:1,addEventListener:(n,f)=>events.set(n,f),removeEventListener:n=>events.delete(n),set src(value){sourceIndex++;currentTime=0;queueMicrotask(()=>events.get('loadedmetadata')?.());}};
 elements.video=video;elements.canvas={getContext:()=>({drawImage(){draws++;},getImageData:()=>{if(captureFailure)throw new Error('Frame capture failed');return {data:Uint8Array.of(changingFrames?Math.round(currentTime*100):255,0,0,255)};}})};
 let finish;const done=new Promise(resolve=>finish=resolve);let count=0;
 const context={...quantize,...utils,GIFEncoder,document:{getElementById:id=>elements[id]},location:{hash:'#gif-fixture'},Blob,performance,Uint8Array,
 MediaForgeX:fault?{gifSourceCandidates:()=>[primary,alternate]}:undefined,
 fetch:async url=>{reads.push(url);if(fault==='denied')return {ok:false,status:403};return {ok:true,blob:async()=>new Blob(['source fixture'])};},
 URL:{createObjectURL:blob=>{blobs.push(blob);return `blob:${++count}`;},revokeObjectURL:u=>revoked.push(u)},requestAnimationFrame:fn=>fn(),setTimeout:()=>0,clearTimeout(){},scheduler:{yield:async()=>{}},
 chrome:{storage:{session:{get:async()=>({'gifJob:gif-fixture':{sourceUrl:'https://fixture.test/video',filename:'fixture.gif',fps:5}})}},tabs:{},runtime:{sendMessage:m=>{messages.push(m);if(m.type==='mfgx:gifComplete')finish();}},downloads:{download:async()=>{downloadCalls++;return 17;},onChanged:{addListener:f=>listeners.add(f),removeListener:f=>listeners.delete(f)},search:async()=>typeof state==='function'?state({messages,revoked,listeners,elements}):[{id:17,state,error:'USER_CANCELED'}]}}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../converter.js'),'utf8').replace(/^import .*;\n/gm,''),context);
 await done;return {messages,revoked,listeners,elements,blobs,reads,draws,downloadCalls};
}
test('GIF waits for disk completion before success and releases blobs afterward',async()=>{
 let checked=false;
 const result=await worker(({messages,revoked,listeners,elements})=>{
  checked=true;assert.equal(messages.some(m=>m.type==='mfgx:gifDone'),false);
  assert.equal(revoked.length,0);assert.match(elements.status.textContent,/Saving GIF/);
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
 assert.deepEqual(delays,[20,1]);
 assert.equal(result.messages.find(m=>m.type==='mfgx:gifDone').uniqueFrames,2);
});


test('a failed late seek discards its frame state and encodes a complete backup from the beginning',async()=>{
 const result=await worker('complete',.61,false,true,'late');
 assert.equal(result.reads.length,2);
 assert.equal(result.draws,6); // two abandoned samples, four complete backup samples
 assert.equal(result.downloadCalls,1);
 assert.equal(result.messages.filter(m=>m.type==='mfgx:gifDone').length,1);
 assert.equal(result.messages.find(m=>m.type==='mfgx:gifDone').ok,true);
 assert.deepEqual(gifDelays(Buffer.from(await result.blobs[2].arrayBuffer())),[20,20,20,1]);
 assert.deepEqual(result.revoked,['blob:1','blob:3','blob:2']);
});
test('explicit refusal and non-media failures do not fetch a fallback rendition',async()=>{
 for(const [status,captureFailure,fault,downloads] of [['complete',false,'denied',0],['complete',true,'alternate',0],['interrupted',false,'alternate',1]]){
  const result=await worker(status,.21,captureFailure,false,fault);
  assert.equal(result.reads.length,1);
  assert.equal(result.downloadCalls,downloads);
  assert.equal(result.messages.find(m=>m.type==='mfgx:gifDone').ok,false);
 }
});
