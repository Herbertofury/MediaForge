import {parse} from '../../vendor/acorn/acorn.mjs';
import {reviewNativeScript} from './native-script-plan.mjs';

self.addEventListener('message',async({data})=>{
  try{
    if(typeof data?.origin!=='string'||!data.origin.startsWith('https://')||data.origin.length>253)
      throw Error('Enter an exact HTTPS origin without a path, port, or wildcard.');
    const plan=await reviewNativeScript(data.bytes,data.origin);
    // The native browser registers a classic script, not an ES module.
    try {parse(plan.registration.js.at(-1).code,{ecmaVersion:'latest',sourceType:'script',locations:true});}
    catch(error){
      if(error instanceof SyntaxError&&Number.isInteger(error.loc?.line)&&Number.isInteger(error.loc?.column)){
        self.postMessage({ok:false,line:error.loc.line,column:error.loc.column+1,
          message:'This draft has a classic JavaScript syntax error. Nothing was installed.'});
        return;
      }
      throw Error('The local syntax check could not finish. No verdict was made.');
    }
    self.postMessage({ok:true,grants:plan.grants,timing:plan.registration.runAt.replace('_','-'),
      matches:plan.registration.matches.length,excluded:plan.registration.excludeMatches.length,
      fingerprint:plan.digest.slice(0,12)});
  }catch(error){self.postMessage({ok:false,message:String(error?.message||'The scoped companion could not review this draft.').slice(0,180)});}
},{once:true});
