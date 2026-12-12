const test=require('node:test');
const assert=require('node:assert/strict');
// Independent definition of the ordered matrix used by the pre-index mapper.
const matrix=[
 0,32,8,40,2,34,10,42,48,16,56,24,50,18,58,26,
 12,44,4,36,14,46,6,38,60,28,52,20,62,30,54,22,
 3,35,11,43,1,33,9,41,51,19,59,27,49,17,57,25,
 15,47,7,39,13,45,5,37,63,31,55,23,61,29,53,21
];
function reference(input,palette,width,amp){
 const out=new Uint8Array(input.length/4);
 for(let i=0;i<out.length;i++){
  const p=i*4, x=i%width, y=(i/width)|0, delta=(matrix[(y&7)*8+(x&7)]-31.5)/31.5*amp;
  const adjust=v=>Math.min(255,Math.max(0,Math.round(v+delta)));
  const r=adjust(input[p]),g=adjust(input[p+1]),b=adjust(input[p+2]);
  let best=Infinity;
  for(let j=0;j<palette.length;j++){
   const [cr,cg,cb]=palette[j],dr=r-cr,dg=g-cg,db=b-cb;
   const score=2*dr*dr+4*dg*dg+db*db;
   if(score<best){best=score;out[i]=j;}
  }
 }
 return out;
}
function inputFrame(w,h,seed){
 const src=new Uint8Array(w*h*4);
 let s=seed;
 for(let p=0;p<src.length;p+=4){
  s=(Math.imul(1664525,s)+1013904223)>>>0;
  src[p]=s>>>24;src[p+1]=s>>>16;src[p+2]=s>>>8;src[p+3]=255;
 }
 return src;
}

test('indexed maximum-quality dither preserves every palette index and complete animated GIF byte',async()=>{
 const q=await import('../src/quantize.mjs');
 const {GIFEncoder}=await import('../vendor/gifenc/gifenc.mjs');
 const width=193,height=179;
 const actual=GIFEncoder(),expected=GIFEncoder();
 for(const [seed,amp,delay] of [[123,6,30],[862,18,20],[700,0,20]]){
  const rgba=inputFrame(width,height,seed);
  const palette=q.quantizeFrame(rgba,256);
  assert.equal(palette.length,256);
  const a=q.applyPaletteDither(rgba,palette,width,amp),b=reference(rgba,palette,width,amp);
  assert.deepEqual(a,b);
  actual.writeFrame(a,width,height,{palette,delay,repeat:0});
  expected.writeFrame(b,width,height,{palette,delay,repeat:0});
 }
 actual.finish();expected.finish();
 assert.deepEqual(actual.bytes(),expected.bytes());
 assert.equal(actual.bytes().at(-1),0x3b);
});

test('exact and equidistant colors always keep the first original palette slot in a large palette',async()=>{
 const q=await import('../src/quantize.mjs');
 const width=256,height=128;
 const palette=[[102,102,100],[102,102,104],[102,102,100],
   ...Array.from({length:180},(_,i)=>[i,0,(i*43)&255])];
 const input=new Uint8Array(width*height*4);
 for(let p=0;p<input.length;p+=4) input.set([102,102,102,255],p);
 input[2]=100;
 const actual=q.applyPaletteDither(input,palette,width,0);
 assert.ok(actual.every(v=>v===0));
 assert.deepEqual(actual,reference(input,palette,width,0));
});

test('cached byte adjustments preserve partial rows and fractional dither amounts',async()=>{
 const q=await import('../src/quantize.mjs');
 const width=37;
 const source=inputFrame(width,19,555).subarray(0,(width*18+13)*4);
 const palette=q.quantizeFrame(source,80);
 for(const amount of [8.5,0,7.875,8.5,18,0.5]){
  assert.deepEqual(q.applyPaletteDither(source,palette,width,amount),reference(source,palette,width,amount));
  const canvasBytes=new Uint8ClampedArray(source);
  assert.deepEqual(q.applyPaletteDither(canvasBytes,palette,width,amount),reference(canvasBytes,palette,width,amount));
 }
});
