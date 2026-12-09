import {MAX_PROJECT_BYTES,previewChapterProject} from './chapter-project.mjs';

self.addEventListener('message',async({data:file})=>{
  try{
    if(!(file instanceof File)||!file.size||file.size>MAX_PROJECT_BYTES)
      throw Error('Use a local chapter project within the file size limit.');
    const chapters=previewChapterProject(new Uint8Array(await file.arrayBuffer()));
    self.postMessage({ok:true,chapters});
  }catch(error){self.postMessage({ok:false,message:String(error?.message||'Could not read this chapter project.').slice(0,160)});}
},{once:true});
