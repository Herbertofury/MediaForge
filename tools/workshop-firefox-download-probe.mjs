async function verifyDownload() {
  const sendFromSidebar=message=>new Promise((resolve,reject)=>chrome.runtime.sendMessage(message,answer=>{
    if(chrome.runtime.lastError){reject(Error(chrome.runtime.lastError.message));return;}
    resolve(answer);
  }));
  const valid=await sendFromSidebar({type:'mfgx:download',saveAs:false,record:{url:RECEIPT+'/original.png',kind:'image',ext:'png'}});
  if(!valid?.ok || !Number.isInteger(valid.downloadId)) throw Error('Sidebar download refused: '+(valid?.error||'no ID'));
  const bad=await sendFromSidebar({type:'mfgx:download',saveAs:false,record:{url:'javascript:void(0)',kind:'image',ext:'png'}});
  if(bad?.ok!==false) throw Error('Unusable input not refused');
  let detail;
  for(let i=0;i<75;i++){
    [detail]=await chrome.downloads.search({id:valid.downloadId});
    if(detail?.state==='complete')break;
    if(detail?.state==='interrupted')throw Error('Download interrupted: '+detail.error);
    await new Promise(resolve=>setTimeout(resolve,75));
  }
  if(detail?.state!=='complete') throw Error('Download completion unconfirmed');
  return {verified:true,saved:true,rejected:true};
}

if (window.top===window.self && !window.frameElement) {
  await navigator.locks.request('mfgx-fixture-download-receipt',async()=>{
    const key='mfgx:firefox-fixture-download-started:'+chrome.runtime.getManifest().version;
    if ((await chrome.storage.session.get(key))[key]) return;
    await chrome.storage.session.set({[key]:true});
    const report=await verifyDownload().catch(error=>({verified:false,downloadReason:String(error).slice(0,200)}));
    await fetch(RECEIPT,{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify(report),credentials:'omit'});
  });
}
