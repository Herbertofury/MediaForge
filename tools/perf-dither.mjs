import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {execFileSync} from 'node:child_process';
import * as opt from '../src/quantize.mjs';
// Baseline must be a local Git commit. No network, private media, or tool install.
const revision=process.argv[2]||'v0.5.7';
const commit=execFileSync('git',['rev-parse','--verify','--end-of-options',revision+'^{commit}'],{encoding:'utf8'}).trim();
assert.match(commit,/^[a-f0-9]{40}$/);
const source=execFileSync('git',['show',commit+':src/quantize.mjs']);
const old=await import('data:text/javascript;base64,'+source.toString('base64'));
function frame(w,h,shape,seed) {
 const a=new Uint8ClampedArray(w*h*4);
 let s=seed;
 for(let i=0;i<w*h;i++){
  s=(Math.imul(s,1664525)+1013904223)>>>0;
  const x=i%w,y=(i/w)|0;
  const n=s>>>24;
  a[4*i]=shape==='noise'?n:shape==='flat'?(x<w/2?80:145):(x*255/w)+(n&15)-7;
  a[4*i+1]=shape==='noise'?(s>>>16)&255:shape==='flat'?(y<h/2?15:115):(y*255/h)+((n>>>4)&15)-7;
  a[4*i+2]=shape==='noise'?(s>>>8)&255:shape==='flat'?90:((x+y)*255/(w+h))+(n&7)-3;
  a[4*i+3]=255;
 }
 return a;
}
const median=xs=>[...xs].sort((a,b)=>a-b)[xs.length>>1];
for(const [w,h,shape] of [[320,180,'flat'],[640,360,'gradient'],[640,360,'noise'],[960,540,'gradient'],[960,540,'noise'],[1920,1080,'noise']]){
 const runs=[[],[]];
 const first=frame(w,h,shape,72), palette=old.quantizeFrame(first,256);
 for(let i=-2;i<5;i++){
  const input=i===-2?first:frame(w,h,shape,72+i);
  const p=i===-2?palette:old.quantizeFrame(input,256);
  let a,b;
  for(const fn of (i%2?[1,0]:[0,1])){
   const t=performance.now(),out=(fn?opt:old).applyPaletteDither(input,p,w,8);
   if(i>=0)runs[fn].push(performance.now()-t);
   if(fn)b=out;else a=out;
  }
  assert.deepEqual(a,b,`${w}x${h} ${shape} ${i}`);
 }
 const base=median(runs[0]),candidate=median(runs[1]);
 console.log(JSON.stringify({w,h,shape,colors:palette.length,base:+base.toFixed(2),candidate:+candidate.toFixed(2),ratio:+(base/candidate).toFixed(3),same:true}));
}
