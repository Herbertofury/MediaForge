'use strict';

(function initBrowserSave(root){
  function verify(downloads,id,{expectedBytes,signal,unexpectedDocument,canceledMessage}={}){
    if(typeof downloads?.search!=='function'||typeof downloads?.onChanged?.addListener!=='function'||
        typeof downloads?.onChanged?.removeListener!=='function'){
      return Promise.reject(new Error('This browser cannot confirm a completed download. Check Downloads before retrying.'));
    }
    if(!Number.isSafeInteger(id)||id<0)return Promise.reject(new Error('No browser download ID. Check Downloads before retrying.'));
    return new Promise((resolve,reject)=>{
      let timer,settled=false;
      const finish=(message,downloadReason)=>{
        if(settled)return;
        settled=true;
        clearTimeout(timer);
        try { downloads.onChanged.removeListener(change); } catch {}
        signal?.removeEventListener('abort',abandon);
        if(message){
          const error=new Error(message);
          if(downloadReason)error.downloadReason=downloadReason;
          reject(error);
        }else resolve();
      };
      const inspect=()=>Promise.resolve().then(()=>downloads.search({id})).then(items=>{
        const item=items?.[0];
        if(settled)return;
        if(!item||item.id!==id)finish('The browser did not retain the download. Check Downloads before retrying.');
        else if(item.state==='complete'){
          if(item.exists===false||(expectedBytes!==undefined&&item.fileSize!==expectedBytes)){
            finish('The browser could not verify the complete file.');
          }else{
            const type=unexpectedDocument?.(item.mime);
            if(type){
              const kind=type==='problem document'||type==='JSON document'?type:'web page';
              finish('The server returned a '+kind+' instead of media. Check Downloads before retrying.');
            }else finish('');
          }
        }
        else if(item.state==='interrupted'){
          const reason=item.error;
          if(reason==='USER_CANCELED')finish(canceledMessage||'Download canceled. You can retry from the media card.',reason);
          else if(reason==='SERVER_UNAUTHORIZED'||reason==='SERVER_FORBIDDEN'){
            finish('The site denied this download. Open the source page and check your access.');
          }else if(reason==='SERVER_BAD_CONTENT'){
            finish('The site could not deliver this file. Refresh the source page and select an available copy.');
          }else if(reason==='FILE_NO_SPACE'){
            finish('The destination is out of space. Free space or choose another destination before retrying.');
          }else if(reason==='FILE_VIRUS_INFECTED'||reason==='FILE_BLOCKED'||reason==='FILE_SECURITY_CHECK_FAILED'){
            finish('The browser blocked this file for safety. No complete save was verified.');
          }else finish('The browser interrupted the download. No complete save was verified.');
        }
      }).catch(()=>finish('Check browser Downloads for the result before retrying.'));
      const change=event=>{if(event.id===id&&event.state?.current)inspect();};
      const abandon=()=>finish('No longer watching this download.');
      if(signal?.aborted){abandon();return;}
      signal?.addEventListener('abort',abandon,{once:true});
      try { downloads.onChanged.addListener(change); }
      catch {finish('The browser cannot watch the download. Check Downloads before retrying.');return;}
      // Do not retry an uncertain browser save; the original may still complete.
      timer=setTimeout(()=>finish('Check browser Downloads for the result before retrying.'),120000);
      inspect();
    });
  }
  const api={verify};
  if(typeof module==='object'&&module.exports)module.exports=api;
  root.MediaForgeBrowserSave=api;
})(globalThis);
