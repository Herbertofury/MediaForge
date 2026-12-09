import {parse,version} from '../../vendor/acorn/acorn.mjs';
import {inspectPerformanceShapes} from './source-performance.mjs';

self.addEventListener('message',({data})=>{
  const {text,mode}=data||{};
  if(typeof text!=='string'||text.length>262144||!['script','module'].includes(mode)||
    new TextEncoder().encode(text).byteLength>262144){
    self.postMessage({state:'refused',message:'Choose a JavaScript draft up to 256 KiB.'});return;
  }
  const started=performance.now();
  try {
    const tree=parse(text,{ecmaVersion:'latest',sourceType:mode,locations:true});
    const hints=inspectPerformanceShapes(tree);
    self.postMessage({state:'valid',version,performance:hints,workerMs:performance.now()-started});
  } catch(error){
    if(error instanceof SyntaxError&&Number.isInteger(error.loc?.line)&&Number.isInteger(error.loc?.column)){
      const message=String(error.message).slice(0,220).replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2060-\u206f]/gu,'');
      self.postMessage({state:'syntax',line:error.loc.line,column:error.loc.column+1,message,workerMs:performance.now()-started});
    } else self.postMessage({state:'refused',message:'The parser could not finish. No syntax verdict was made.'});
  }
},{once:true});
