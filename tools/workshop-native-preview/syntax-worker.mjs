import {nativeClassicSyntax} from './src/workshop/native-classic-syntax.mjs';

self.addEventListener('message',({data})=>{
  if(typeof data!=='string'||data.length>262144){self.postMessage({ok:false});return;}
  self.postMessage(nativeClassicSyntax(data));
},{once:true});
