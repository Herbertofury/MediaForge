import {compareSource,SOURCE_LIMIT} from './source-diff.mjs';
import {compareDeclaredClassWrites} from './source-class-review.mjs';
import {fingerprintLocalBytes,readLocalCopy} from './local-library.mjs';

async function resolveSource(source){
  if(source instanceof File){
    if(!source.size||source.size>SOURCE_LIMIT)throw Error('Choose files up to 256 KiB each.');
    return source.arrayBuffer();
  }
  const id=source?.saved;
  if(typeof id!=='string'||!/^[a-f0-9]{64}$/u.test(id))throw Error('Choose both files or saved revisions.');
  const bytes=await readLocalCopy(id);
  if(!(bytes instanceof ArrayBuffer))throw Error('A saved revision was removed. Reopen comparison to refresh the list.');
  if(!bytes.byteLength||bytes.byteLength>SOURCE_LIMIT||(await fingerprintLocalBytes(bytes)).id!==id)
    throw Error('A saved revision no longer matches its fingerprint.');
  return bytes;
}

self.addEventListener('message',async ({data})=>{
  try {
    const [before,after]=await Promise.all([resolveSource(data?.before),resolveSource(data?.after)]);
    const started=performance.now();
    const report=compareSource(before,after);
    const classReview=(report.state==='same'||report.state==='changed')&&typeof data?.page==='string'&&data.page.length<=1000?
      compareDeclaredClassWrites(before,after,data.page):null;
    self.postMessage({...report,classReview,workerMs:performance.now()-started});
  } catch(error){
    self.postMessage({state:'invalid',message:String(error?.message||'Local comparison failed.').slice(0,180)});
  }
},{once:true});
