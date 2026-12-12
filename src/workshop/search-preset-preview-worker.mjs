import {inspectSearchPresetCollection,MAX_PRESET_BYTES} from './search-preset-preview.mjs';

self.addEventListener('message',async ({data:file})=>{
  if (!(file instanceof File) || file.size>MAX_PRESET_BYTES) {
    self.postMessage({status:'too-large'}); return;
  }
  try { self.postMessage(inspectSearchPresetCollection(await file.arrayBuffer())); }
  catch { self.postMessage({status:'review-failed'}); }
},{once:true});
