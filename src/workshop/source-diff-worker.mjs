import {compareSource,SOURCE_LIMIT} from './source-diff.mjs';

self.addEventListener('message',async ({data})=>{
  try {
    const files=[data?.before,data?.after];
    if(files.some(file=>!(file instanceof File)||!file.size||file.size>SOURCE_LIMIT))throw Error('Choose both complete UTF-8 files up to 256 KiB each.');
    const [before,after]=await Promise.all(files.map(file=>file.arrayBuffer()));
    self.postMessage(compareSource(before,after));
  } catch(error){
    self.postMessage({state:'invalid',message:String(error?.message||'Local comparison failed.').slice(0,180)});
  }
},{once:true});
