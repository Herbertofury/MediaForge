const test = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

test('compatible GIF tail planning preserves safe samples and total duration',async()=>{
  const {planGifTail,delayMillisecondsForFrame}=await import('../src/gif-utils.mjs');
  for(const fps of [5,10,20,24,29.97,30,40,49.9,49.99,50]){
    for(let ms=1;ms<=1300;ms++){
      const d=ms/1000;
      const total=10*Math.max(1,Math.round(d*100));
      let left=total;
      const baseline=[];
      for(let i=0;i<Math.max(1,Math.ceil(d*fps))&&left;i++){
        const hold=Math.min(left,delayMillisecondsForFrame(i,fps));
        baseline.push(hold);left-=hold;
      }
      const plan=planGifTail(d,fps);
      const holds=Array.from({length:plan.frameCount},(_,i)=>i===plan.frameCount-1?plan.tailMs:
        delayMillisecondsForFrame(i,fps)-(i===plan.donor?10:0));
      assert.equal(holds.reduce((a,b)=>a+b,0),total);
      if(holds.length>1)assert.ok(holds.every(h=>h>=20));
      if(baseline.length===1||baseline.at(-1)>=20){
        assert.deepEqual(holds,baseline);
        assert.equal(plan.tailIndex,baseline.length-1);
      }else if(holds.length>1)assert.equal(plan.tailIndex,baseline.length-1);
    }
  }
});

test('quantizer and GIF encoder produce a valid GIF89a stream', async () => {
  const q = await import(pathToFileURL(path.resolve(__dirname,'../src/quantize.mjs')));
  const g = await import(pathToFileURL(path.resolve(__dirname,'../vendor/gifenc/gifenc.mjs')));
  const rgba = new Uint8ClampedArray([
    255,0,0,255, 0,255,0,255,
    0,0,255,255, 255,255,255,255
  ]);
  const palette = q.quantizeFrame(rgba, 256);
  assert.ok(palette.length >= 2 && palette.length <= 256);
  const index = q.applyPalette(rgba, palette);
  assert.equal(index.length, 4);
  const enc = g.GIFEncoder();
  enc.writeFrame(index,2,2,{palette,delay:50,repeat:0});
  enc.writeFrame(index,2,2,{palette,delay:50,repeat:0});
  enc.finish();
  const bytes = enc.bytes();
  assert.equal(Buffer.from(bytes.slice(0,6)).toString('ascii'), 'GIF89a');
  assert.equal(bytes.at(-1), 0x3b);
  assert.ok(bytes.length > 40);
});

test('palette caches do not merge distinct exact colors in the same coarse bin', async () => {
  const q = await import('../src/quantize.mjs');
  const palette = [[0,0,0], [7,3,7]];
  for (const pixels of [[0,0,0,255,7,3,7,255], [7,3,7,255,0,0,0,255]]) {
    const rgba = Uint8Array.from(pixels);
    const expected = pixels[0] === 0 ? [0,1] : [1,0];
    assert.deepEqual([...q.applyPalette(rgba, palette)], expected);
    assert.deepEqual([...q.applyPaletteDither(rgba, palette, 2, 0)], expected);
  }
});

test('bounded palette caches match uncached weighted nearest-color references', async () => {
  const q = await import('../src/quantize.mjs');
  const palette = Array.from({length:32}, (_, i) => [i % 8, (i * 3) % 8, (i * 7) % 8]);
  const rgba = Uint8Array.from(Array.from({length:256}, (_, i) => [i % 8, (i >> 3) % 8, (i * 5) % 8, 255]).flat());
  function reference(greenWeight) {
    return Array.from({length:rgba.length/4}, (_, i) => {
      let best=0, distance=Infinity;
      palette.forEach((c,j) => {
        const p=i*4, d=2*(rgba[p]-c[0])**2+greenWeight*(rgba[p+1]-c[1])**2+(rgba[p+2]-c[2])**2;
        if(d<distance){distance=d;best=j;}
      });
      return best;
    });
  }
  assert.deepEqual([...q.applyPalette(rgba,palette)],reference(3));
  assert.deepEqual([...q.applyPaletteDither(rgba,palette,16,0)],reference(4));
});

test('GIF clip ranges use source duration, supported decimals and strictly bounded selections', async () => {
  const {resolveGifRange}=await import('../src/gif-utils.mjs');
  assert.deepEqual(resolveGifRange(1.2), {start:0,end:1.2,duration:1.2,trimmed:false});
  assert.deepEqual(resolveGifRange(2,'.5','1.25'), {start:.5,end:1.25,duration:.75,trimmed:true});
  assert.deepEqual(resolveGifRange(2,'1',''), {start:1,end:2,duration:1,trimmed:true});
  for (const [a,b,re] of [
    ['-1','',/seconds/], ['1:30','',/seconds/], ['4','',/within/],
    ['0','3',/within/], ['1','1',/after start/], ['1.1','0.7',/after start/],
    [Infinity,'',/within/], [false,'',/seconds/],
  ]) assert.throws(()=>resolveGifRange(2,a,b),re);
});

test('GIF source rejects partial bodies, HTML and explicit access refusal',async()=>{
  const {completeGifVideoBlob}=await import('../src/gif-utils.mjs');
  const response=(status,headers,bytes=[1,2])=>new Response(Uint8Array.from(bytes),{status,headers});
  assert.equal((await completeGifVideoBlob(response(206,{'Content-Range':'bytes 0-1/2'}))).size,2);
  await assert.rejects(completeGifVideoBlob(response(206,{'Content-Range':'bytes 0-1/9'})),/only part/);
  await assert.rejects(completeGifVideoBlob(response(206,{'Content-Range':'bytes 0-2/3'})),/length did not match/);
  await assert.rejects(completeGifVideoBlob(response(200,{'Content-Type':'text/html'})),/instead of a direct video/);
  await assert.rejects(completeGifVideoBlob(response(403,{})),{accessRefused:true});
});


test('aborts rejected GIF response bodies before reading, including open problem streams',async()=>{
  const {completeGifVideoBlob}=await import('../src/gif-utils.mjs');
  for(const [status,headers,reason] of [
    [403,{'Content-Type':'text/html'},/access was refused/],
    [200,{'Content-Type':'application/problem+json; charset=utf-8'},/problem document/],
    [200,{'Content-Type':'application/problem+xml'},/problem document/],
    [200,{'Content-Type':'application/json'},/instead of a direct video/],
    [206,{'Content-Range':'bytes 0-1/9'},/only part/]
  ]){
    let cancellations=0;
    const body=new ReadableStream({cancel(){cancellations++;}});
    const response=new Response(body,{status,headers});
    await assert.rejects(completeGifVideoBlob(response),reason);
    assert.equal(cancellations,1);
    assert.equal(response.bodyUsed,true);
  }
});
