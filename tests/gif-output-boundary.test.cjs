'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs/promises');
const path=require('node:path');
const vm=require('node:vm');
const root=path.resolve(__dirname,'..');
const roles=['converter.js','vendor/gifenc/gifenc.mjs','src/quantize.mjs','src/gif-utils.mjs'];
const selected=(source,start,end)=>{
  const a=source.indexOf(start),b=source.indexOf(end,a+1);
  assert.ok(a>=0&&b>a);
  return source.slice(a,b);
};
const fromText=text=>import('data:text/javascript;base64,'+Buffer.from(text).toString('base64'));
function renderHarness(source,{GIFEncoder,quantize,utils},frames,limit,clip,videoWidth=64,videoHeight=48){
  const writes=[];let createdBlobs=0,frameData;
  const context={
    ...quantize,...utils,performance,MAX_SAFE_GIF_BYTES:limit,MAX_GIF_FRAME_DELAY_MS:655350,
    video:{duration:.5,videoWidth,videoHeight},canvas:{},
    ctx:{drawImage(){},getImageData(){return {data:frameData};}},
    statusEl:{},retryClip:clip,localMode:true,setProgress(){},yieldBackground:async()=>{},
    qualifiesForRustGifPalette(){return false;},async seekDecoded(t){frameData=frames(t);},
    GIFEncoder(){
      const encoder=GIFEncoder(),write=encoder.writeFrame.bind(encoder);
      encoder.writeFrame=(...args)=>{write(...args);writes.push(encoder.byteLength());};
      return encoder;
    },
    Blob:class extends Blob {constructor(...args){super(...args);createdBlobs++;}},
  };
  // Actual converter rendering orchestration, not a second implementation.
  const frameFns=selected(source,source.includes('function assertSafeGifSize(')?
    'function assertSafeGifSize(':'function encodePending(','function waitForDownload(');
  const render=vm.runInNewContext(frameFns+
    selected(source,'async function renderGif(','async function fetchSource(')+';renderGif',context);
  return {writes,blobCount:()=>createdBlobs,
    run:()=>render({filename:'Fixture.gif',fps:20},{name:'clean',colors:256,dither:0},
      new AbortController().signal,false,()=>{})};
}

async function localInputs(){
  const texts=Object.fromEntries(await Promise.all(roles.map(async role=>
    [role,await fs.readFile(path.join(root,role),'utf8')])));
  const [{GIFEncoder},quantize,utils]=await Promise.all(roles.slice(1).map(role=>fromText(texts[role])));
  return {texts,libs:{GIFEncoder,quantize,utils}};
}

async function exercise(source,libs,frames,clip){
  const normal=renderHarness(source,libs,frames,Infinity,clip);
  const result=await normal.run(), n=result.gifBlob.size;
  assert.ok(normal.writes.length>=clip.minFrames);
  assert.equal(n,normal.writes.at(-1)+1,'the GIF trailer contributes exactly one byte');
  const exact=renderHarness(source,libs,frames,n,clip);
  assert.deepEqual(Buffer.from(await (await exact.run()).gifBlob.arrayBuffer()),Buffer.from(await result.gifBlob.arrayBuffer()));
  assert.equal(exact.blobCount(),1);
  for(const cap of [n-1,n-2]){
    const refused=renderHarness(source,libs,frames,cap,clip);
    await assert.rejects(refused.run(),/browser-safe 3\.75 GiB output boundary/u);
    assert.equal(refused.blobCount(),0,'the oversized result must never reach Blob construction');
  }
  if(normal.writes.length>1){
    const refused=renderHarness(source,libs,frames,normal.writes[0]-1,clip);
    await assert.rejects(refused.run(),/browser-safe 3\.75 GiB output boundary/u);
    assert.equal(refused.blobCount(),0);
    assert.equal(refused.writes.length,1,'keep the early incremental guard');
  }
  return {result,writes:normal.writes};
}

test('GIF size cap includes the final frame and trailer, keeping exact valid output',async()=>{
  const {texts,libs}=await localInputs();
  const frame=t=>{
    const pixels=new Uint8ClampedArray(64*48*4);
    for(let k=0;k<pixels.length;k+=4){
      pixels[k]=t<.1?40:220;
      pixels[k+1]=t<.1?200:60;
      pixels[k+2]=96;
      pixels[k+3]=255;
    }
    return pixels;
  };
  await exercise(texts['converter.js'],libs,frame,{start:0,end:.049,minFrames:1});
  await exercise(texts['converter.js'],libs,frame,{start:0,end:.2,minFrames:2});
});

function localExportHarness(source,{GIFEncoder,quantize,utils},frames,limit,fixtureBytes){
  let approved,frame,chooserFocus=0,svgRequests=0,runtimeCalls=0,madeOutput=0,counter=0;
  const objects=new Map(),saved=[],seen=new Map();
  const statusEl={textContent:'',classList:{add(){},remove(){}}},detail={textContent:''};
  const localFileInput={value:'',files:[],focus(){chooserFocus++;}},localIntake={hidden:false},
    reviewLocalVideo={},retryButton={hidden:true};
  const elements={'clip-start':{value:'0'},'clip-end':{value:''}};
  const file=new File([fixtureBytes],'Authored.webm',{type:'video/webm'});
  const names={sanitizeSegment:part=>part,downloadPath:(folder,name)=>folder+'/'+name};
  const context={
    ...quantize,...utils,performance,AbortController,setTimeout,clearTimeout,MAX_SAFE_GIF_BYTES:limit,
    MAX_GIF_FRAME_DELAY_MS:655350,MAX_HELD_REVIEWED_VIDEO_BYTES:128*1024*1024,GIFEncoder,
    currentDownloadId:null,jobId:'',localMode:true,
    localIntake,localFileInput,reviewLocalVideo,alternateAvailable:false,statusEl,detail,retryButton,
    alternateButton:{},stopButton:{},closeButton:{},fill:{style:{}},step:{},localTypes:new Map([['webm','video/webm']]),
    localCandidate:'selected-local-file',document:{getElementById:key=>elements[key]},
    video:{duration:.5,videoWidth:64,videoHeight:48,readyState:4,removeAttribute(){},load(){}},
    canvas:{},ctx:{drawImage(){},getImageData(){return {data:frame};}},
    async once(){},async chooseClip(){return utils.resolveGifRange(.5,approved.start,approved.end);},
    async seekDecoded(time){frame=frames(time);},
    async fetchSource(){svgRequests++;throw Error('local-only fixture may not fetch');},
    qualifiesForRustGifPalette(){return false;},yieldBackground:async()=>{},
    Blob:class extends Blob {constructor(...args){super(...args);madeOutput++;}},
    URL:{createObjectURL(value){const ref='blob:fixture-'+(++counter);objects.set(ref,value);return ref;},
      revokeObjectURL(ref){objects.delete(ref);}},
    MediaForgeDownloadPath:names,
    chrome:{
      storage:{local:{async get(){return {gifFps:20,gifMaxWidth:0,gifQuality:'clean',saveAs:false,folder:'MediaForge GX'};}}},
      runtime:{async sendMessage(){runtimeCalls++;throw Error('local-mode must not use the background or site');}},
      downloads:{
        async download({url,filename}){
          const object=objects.get(url);
          assert.equal(object?.type,'image/gif');
          const bytes=Buffer.from(await object.arrayBuffer()),id=100+saved.length;
          seen.set(id,{id,state:'complete',exists:true,fileSize:bytes.length});
          saved.push({filename,bytes});
          return id;
        },
        async search({id}){return [seen.get(id)];},
        onChanged:{addListener(){},removeListener(){}}
      }
    }
  };
  const frameFns=selected(source,source.includes('function assertSafeGifSize(')?
    'function assertSafeGifSize(':'function encodePending(','function waitForDownload(');
  const pick=vm.runInNewContext([
    selected(source,'function setProgress(','const retryButton='),
    selected(source,'let reviewedSource=','function once('),
    frameFns,selected(source,'function waitForDownload(','function chooseClip('),
    selected(source,'async function renderGif(','async function fetchSource('),
    selected(source,'async function run(','retryButton?.addEventListener'),
    selected(source.replace(/\r\n/gu,'\n'),'function resetLocalIntake(','if(localMode){\n  localIntake.hidden=false;'),
    'chooseLocalVideo'
  ].join('\n'),context);
  return {saved,statusEl,detail,localIntake,retryButton,
    counters:()=>({chooserFocus,svgRequests,runtimeCalls,madeOutput}),
    async select(clip){approved=clip;localFileInput.files=[file];localFileInput.value=file.name;await pick({isTrusted:true});}};
}

test('local GIF cap gives a usable retry-by-reselecting path without a partial save',async()=>{
  const {texts,libs}=await localInputs();
  const source=texts['converter.js'];
  const fixture=await fs.readFile(path.join(root,'tests/fixtures/gif-recovery-motion.webm'));
  const frames=time=>{
    const data=new Uint8ClampedArray(64*48*4);
    for(let i=0;i<data.length;i+=4){data[i]=time<.1?32:216;data[i+1]=128;data[i+2]=64;data[i+3]=255;}
    return data;
  };
  const longer={start:0,end:.2},shorter={start:0,end:.049};
  const expectedLong=(await renderHarness(source,libs,frames,Infinity,longer).run()).gifBlob;
  const expectedShort=(await renderHarness(source,libs,frames,Infinity,shorter).run()).gifBlob;
  assert.ok(expectedShort.size+1<expectedLong.size);
  const session=localExportHarness(source,libs,frames,expectedLong.size-1,fixture);
  await session.select(longer);
  assert.match(session.statusEl.textContent,/browser-safe 3\.75 GiB output boundary.*no partial\/corrupt file was saved/u);
  assert.match(session.detail.textContent,/Nothing was saved/u);
  assert.equal(session.retryButton.hidden,true,'do not offer to repeat the same oversized encode');
  assert.equal(session.localIntake.hidden,false,'the same converter can accept a new explicitly chosen range');
  assert.deepEqual(session.counters(),{chooserFocus:1,svgRequests:0,runtimeCalls:0,madeOutput:0});
  assert.equal(session.saved.length,0);
  await session.select(shorter);
  assert.equal(session.statusEl.textContent,'GIF saved.');
  assert.equal(session.saved.length,1);
  assert.equal(session.saved[0].filename,'MediaForge GX/Authored-clip.gif');
  assert.deepEqual(session.saved[0].bytes,Buffer.from(await expectedShort.arrayBuffer()));
  assert.deepEqual(session.counters(),{chooserFocus:2,svgRequests:0,runtimeCalls:0,madeOutput:1});
});

test('the production GIF limit is an inclusive byte count without 32-bit truncation',async()=>{
  const {texts}=await localInputs();
  const source=texts['converter.js'];
  const declaration=source.split('\n').find(line=>line.startsWith('const MAX_SAFE_GIF_BYTES = '));
  assert.ok(declaration);
  const [limit,guard]=vm.runInNewContext(declaration+'\n'+
    selected(source,'function assertSafeGifSize(','function encodePending(')+
    '\n[MAX_SAFE_GIF_BYTES,assertSafeGifSize]');
  assert.equal(BigInt(limit),15n*2n**28n);
  for(const size of [limit-1,limit])assert.doesNotThrow(()=>guard({byteLength:()=>size}));
  for(const size of [limit+1,2**32])assert.throws(()=>guard({byteLength:()=>size}),/browser-safe 3\.75 GiB output boundary/u);
});

test('the local download accepts the finished GIF at the exact threshold',async()=>{
  const {texts,libs}=await localInputs();
  const source=texts['converter.js'];
  const frames=()=>Uint8ClampedArray.from({length:64*48*4},(_,i)=>i%4===3?255:i%251);
  const fixture=await fs.readFile(path.join(root,'tests/fixtures/gif-recovery-motion.webm'));
  const clip={start:0,end:.049};
  const expected=(await renderHarness(source,libs,frames,Infinity,clip).run()).gifBlob;
  const h=localExportHarness(source,libs,frames,expected.size,fixture);
  await h.select(clip);
  assert.equal(h.statusEl.textContent,'GIF saved.');
  assert.equal(h.saved.length,1);
  assert.equal(h.saved[0].bytes.length,expected.size);
  assert.equal(h.saved[0].bytes.at(-1),0x3b);
  assert.deepEqual(h.saved[0].bytes,Buffer.from(await expected.arrayBuffer()));
  assert.deepEqual(h.counters(),{chooserFocus:1,svgRequests:0,runtimeCalls:0,madeOutput:1});
});
