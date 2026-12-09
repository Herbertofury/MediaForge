import {MAX_LIBRARY_BACKUP_BYTES,previewInactiveBackup,exportInactiveBackup,exportSourceArchive,auditInactiveLibrary} from './local-library.mjs';

self.addEventListener('message',async ({data:file})=>{
  const start=performance.now();
  try {
    if(file?.kind==='audit'){
      self.postMessage({ok:true,audit:await auditInactiveLibrary()});
      return;
    }
    if(file?.kind==='export-source') {
      const archive=await exportSourceArchive(file.selected);
      self.postMessage({ok:true,archive,elapsedMs:performance.now()-start});
      return;
    }
    if(file==='export'||file?.kind==='export') {
      const bytes=new TextEncoder().encode(await exportInactiveBackup(file==='export'?undefined:file.selected));
      self.postMessage({ok:true,bytes,elapsedMs:performance.now()-start},[bytes.buffer]);
      return;
    }
    if (!(file instanceof File) || !file.size || file.size>MAX_LIBRARY_BACKUP_BYTES) {
      throw Error('Choose a Workshop backup within the local size limit.');
    }
    const {copies,source,omittedStyles}=await previewInactiveBackup(file);
    self.postMessage({ok:true,copies,source,omittedStyles,elapsedMs:performance.now()-start},copies.map(copy=>copy.bytes));
  } catch (error) {
    self.postMessage({ok:false,message:String(error?.message||'Backup could not be reviewed locally.').slice(0,180),
      elapsedMs:performance.now()-start});
  }
},{once:true});
