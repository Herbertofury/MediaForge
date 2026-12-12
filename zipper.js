'use strict';

const statusEl=document.getElementById('status');
const fill=document.getElementById('fill');
const step=document.getElementById('step');
const detail=document.getElementById('detail');
const jobId=decodeURIComponent(location.hash.slice(1));

function setProgress(p,msg){p=Math.max(0,Math.min(100,Number(p)||0));fill.style.width=`${p}%`;step.textContent=`${Math.round(p)}%`;if(msg)detail.textContent=msg;try{chrome.runtime.sendMessage({type:'mfgx:zipProgress',jobId,progress:p,detail:msg});}catch{}}
function closeSelf(){chrome.tabs.getCurrent((tab)=>{if(tab?.id)chrome.tabs.remove(tab.id).catch(()=>{});});}
function fail(error){const msg=String(error?.message||error||'ZIP failed');statusEl.textContent=msg;statusEl.classList.add('error');detail.textContent='Archive stopped';chrome.runtime.sendMessage({type:'mfgx:zipDone',jobId,ok:false,error:msg});chrome.runtime.sendMessage({type:'mfgx:zipComplete',jobId});setTimeout(closeSelf,5500);}
async function loadJob(){const key=`zipJob:${jobId}`;let area=chrome.storage.session||chrome.storage.local;let data=await area.get(key);if(!data[key]&&area!==chrome.storage.local){area=chrome.storage.local;data=await area.get(key);}return data[key];}
function uniqueName(name,seen){
  const clean=MediaForgeZipCore.sanitizePath(name,'media.bin');
  // Avoid extraction collisions on case-insensitive filesystems (Windows/macOS).
  const key=name=>name.toUpperCase();
  if(!seen.has(key(clean))){seen.add(key(clean));return clean;}
  const dot=clean.lastIndexOf('.'),slash=clean.lastIndexOf('/');
  const hasExtension=dot>slash+1&&clean.length-dot<=32;
  const stem=hasExtension?clean.slice(0,dot):clean,ext=hasExtension?clean.slice(dot):'';
  let i=2,candidate;
  do{
    const suffix=` (${i++})`;
    // Reserve suffix space before the ZIP core applies its 240-character cap.
    candidate=MediaForgeZipCore.sanitizePath(`${stem.slice(0,240-suffix.length-ext.length)}${suffix}${ext}`);
  }while(seen.has(key(candidate)));
  seen.add(key(candidate));return candidate;
}
async function fetchResponse(rec,signal){
  const response=await fetch(rec.url,{credentials:'include',cache:'no-store',redirect:'follow',signal});
  const document=response.ok&&globalThis.MediaForgeClassifier?.unexpectedDocument(response.headers?.get?.('Content-Type'),rec);
  if(document){
    await response.body?.cancel?.().catch(()=>{});
    throw new Error('The site returned a '+document+' instead of media. No archive was downloaded.');
  }
  return response;
}
async function fetchRecord(rec){
  const response=await fetchResponse(rec);
  if(!response.ok)throw new Error(`${response.status} ${response.statusText}`);
  // A successful HTTP status is not proof of a complete selected file. Some
  // media origins/CDNs return 206 even without a Range request. Do not turn
  // an arbitrary fragment into a valid-looking ZIP entry with its own CRC.
  let expected=null;
  if(response.status===206){
    const range=response.headers.get('Content-Range')||'';
    const match=/^bytes 0-(\d+)\/(\d+)$/i.exec(range);
    const encoding=response.headers.get('Content-Encoding');
    if(!match||(encoding&&encoding.toLowerCase()!=='identity')||
       BigInt(match[1])+1n!==BigInt(match[2])){
      throw new Error('Incomplete or unverifiable HTTP partial response (206).');
    }
    expected=BigInt(match[2]);
  }
  const data=new Uint8Array(await response.arrayBuffer());
  if(expected!==null&&BigInt(data.byteLength)!==expected){
    throw new Error('HTTP partial response length does not match its declared complete range.');
  }
  return data;
}

// download() only creates an item; its ID is not proof that bytes reached disk.
function waitForDownload(downloadId){
  return new Promise((resolve,reject)=>{
    let settled=false;
    function finish(error){
      if(settled)return;settled=true;
      chrome.downloads.onChanged.removeListener(onChanged);
      if(error)reject(error);else resolve();
    }
    function check(state,error){
      if(state==='complete')finish();
      else if(state==='interrupted')finish(new Error(`ZIP download interrupted: ${error||'unknown reason'}. Retry the export.`));
    }
    function onChanged(delta){if(delta.id===downloadId)check(delta.state?.current,delta.error?.current);}
    // Subscribe before searching so completion during the snapshot cannot be missed.
    chrome.downloads.onChanged.addListener(onChanged);
    chrome.downloads.search({id:downloadId}).then(items=>{
      if(!items.length)finish(new Error('ZIP download is no longer available. Completion could not be verified.'));
      else check(items[0].state,items[0].error);
    },finish);
  });
}

async function run(){
  if(!jobId)throw new Error('Missing ZIP job.');
  const job=await loadJob();if(!job)throw new Error('ZIP job expired.');
  const records=Array.isArray(job.records)?job.records:[];if(!records.length)throw new Error('ZIP has no media records.');
  const seen=new Set();
  const names=records.map((rec,index)=>uniqueName(rec.zipName||rec.filename||`media-${index+1}.bin`,seen));
  async function save(blob,mode){
    const url=URL.createObjectURL(blob);setProgress(96,'Starting ZIP download');
    let downloadId;
    try{
      downloadId=await chrome.downloads.download({url,filename:job.filename,saveAs:Boolean(job.saveAs),conflictAction:'uniquify'});
      statusEl.textContent='Saving ZIP…';setProgress(97,'Waiting for browser download completion');
      await waitForDownload(downloadId);
    }finally{URL.revokeObjectURL(url);}
    setProgress(100,`${(blob.size/1048576).toFixed(blob.size>=10*1048576?1:2)} MB · ${records.length} files`);
    statusEl.textContent='ZIP saved. Nothing was uploaded.';
    chrome.runtime.sendMessage({type:'mfgx:zipDone',jobId,ok:true,downloadId,size:blob.size,count:records.length,failed:0,errors:[],mode});
    chrome.runtime.sendMessage({type:'mfgx:zipComplete',jobId});
    setTimeout(closeSelf,5000);
  }
  if(typeof MediaForgeZipStream!=='undefined'){
    statusEl.textContent='Streaming ZIP to temporary local storage…';
    const saved=await MediaForgeZipStream.withArchive({records,names,fetchRecord:fetchResponse,
      progress:done=>setProgress(5+86*(done/records.length),`Archived ${done}/${records.length}`),
      consume:blob=>save(blob,'disk-stream')});
    if(saved)return;
  }
  statusEl.textContent=`Fetching ${records.length.toLocaleString()} selected file${records.length===1?'':'s'}…`;
  const files=new Array(records.length);const errors=[];let cursor=0,done=0;
  async function worker(){
    while(cursor<records.length){
      const index=cursor++;const rec=records[index];
      try{const data=await fetchRecord(rec);files[index]={name:names[index],data};}
      catch(error){errors.push({url:rec.url,error:String(error?.message||error)});}
      done++;setProgress(5+70*(done/records.length),`Fetched ${done}/${records.length}${errors.length?` · ${errors.length} failed`:''}`);
    }
  }
  await Promise.all(Array.from({length:Math.min(4,records.length)},worker));
  // Selected files are an export contract: never label a partial archive as success.
  if(errors.length)throw new Error(`${errors.length} of ${records.length} selected files failed to fetch. No archive was downloaded. Retry the selection after restoring access. First error: ${errors[0].error}`);
  const okFiles=files;
  statusEl.textContent='Building ZIP locally…';setProgress(82,`${okFiles.length} file${okFiles.length===1?'':'s'} ready`);
  // The in-memory fallback can run in a background tab or browser panel
  // whose compositor never requests a frame. Yield one task without waiting
  // for paint; saving must not depend on whether this tab is visible.
  await new Promise(resolve=>{
    const channel=new MessageChannel();
    channel.port1.onmessage=()=>{channel.port1.close();channel.port2.close();resolve();};
    channel.port2.postMessage(null);
  });
  await save(MediaForgeZipCore.buildStoredZip(okFiles),'memory-zip32');
}

run().catch(fail);
