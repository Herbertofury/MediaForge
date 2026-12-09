import {nativeClassicSyntax} from './native-classic-syntax.mjs';
import {reviewNativeScript} from './native-script-plan.mjs';

self.addEventListener('message',async({data})=>{
  try{
    if(typeof data?.origin!=='string'||!data.origin.startsWith('https://')||data.origin.length>253)
      throw Error('Enter an exact HTTPS origin without a path, port, or wildcard.');
    const plan=await reviewNativeScript(data.bytes,data.origin);
    const syntax=nativeClassicSyntax(plan.registration.js.at(-1).code);
    if(!syntax.ok){
      self.postMessage({...syntax,message:syntax.line?
        'This draft has a classic JavaScript syntax error. Nothing was installed.':
        'The local syntax check could not finish. No verdict was made.'});
      return;
    }
    self.postMessage({ok:true,grants:plan.grants,timing:plan.registration.runAt.replace('_','-'),
      matches:plan.registration.matches.length,excluded:plan.registration.excludeMatches.length,
      fingerprint:plan.digest.slice(0,12)});
  }catch(error){self.postMessage({ok:false,message:String(error?.message||'The scoped companion could not review this draft.').slice(0,180)});}
},{once:true});
