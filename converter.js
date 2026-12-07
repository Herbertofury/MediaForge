import { GIFEncoder } from './vendor/gifenc/gifenc.mjs';
import { quantizeFrame, applyPalette, applyPaletteDither } from './src/quantize.mjs';
import { delayMillisecondsForFrame, sameFrameBytes, chooseGifQuality, resolveGifRange, completeGifVideoBlob } from './src/gif-utils.mjs';

const statusEl=document.getElementById('status'), fill=document.getElementById('fill'), step=document.getElementById('step'), detail=document.getElementById('detail');
const video=document.getElementById('video'), canvas=document.getElementById('canvas'), ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true,desynchronized:true});
const jobId=decodeURIComponent(location.hash.slice(1));
let currentDownloadId=null;
// GIF graphic-control delay is an unsigned 16-bit centisecond value.
const MAX_GIF_FRAME_DELAY_MS = 65535 * 10;
const MAX_SAFE_GIF_BYTES = Math.floor(3.75 * 1024 * 1024 * 1024);

function setProgress(p,msg){p=Math.max(0,Math.min(100,p||0));fill.style.width=`${p}%`;step.textContent=`${Math.round(p)}%`;if(msg)detail.textContent=msg;try{chrome.runtime.sendMessage({type:'mfgx:gifProgress',jobId,progress:p,detail:msg});}catch{}}
function fail(error){const msg=String(error?.message||error||'GIF conversion failed');statusEl.textContent=msg;statusEl.classList.add('error');detail.textContent='Conversion stopped safely — the source was not overwritten.';chrome.runtime.sendMessage({type:'mfgx:gifDone',jobId,ok:false,error:msg});chrome.runtime.sendMessage({type:'mfgx:gifComplete',jobId});setTimeout(closeSelf,7000);}
class MediaReadError extends Error {}
function once(el,name,timeout=15000){return new Promise((resolve,reject)=>{let timer=0;const ok=()=>{clean();resolve();},bad=()=>{clean();reject(new MediaReadError(`Media ${name} failed`));},clean=()=>{clearTimeout(timer);el.removeEventListener(name,ok);el.removeEventListener('error',bad)};el.addEventListener(name,ok,{once:true});el.addEventListener('error',bad,{once:true});timer=setTimeout(()=>{clean();reject(new MediaReadError(`Timed out waiting for media ${name}`));},timeout);});}
async function loadJob(){const key=`gifJob:${jobId}`;let area=chrome.storage.session||chrome.storage.local;let data=await area.get(key);if(!data[key]&&area!==chrome.storage.local){area=chrome.storage.local;data=await area.get(key);}return{job:data[key],area,key};}
function closeSelf(){chrome.tabs.getCurrent((tab)=>{if(tab?.id)chrome.tabs.remove(tab.id).catch(()=>{});});}
function yieldBackground(){if(globalThis.scheduler?.postTask)return globalThis.scheduler.postTask(()=>{}, {priority:'background'});if(globalThis.scheduler?.yield)return globalThis.scheduler.yield();return new Promise((resolve)=>setTimeout(resolve,0));}
function waitRaf(){return new Promise((resolve)=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));}

async function waitForDecodedFrame(){
  if(typeof video.requestVideoFrameCallback!=='function'){await waitRaf();return;}
  await new Promise((resolve,reject)=>{
    function finish(error){
      clearTimeout(timer);video.removeEventListener('error',onError);
      video.cancelVideoFrameCallback?.(frameId);
      if(error)reject(error);else resolve();
    }
    const onError=()=>finish(new MediaReadError('Media frame decode failed'));
    // Frame callbacks are not guaranteed for paused/hidden video. Keep the
    // existing deadline fallback, but do not accept an explicit decoder error.
    const timer=setTimeout(()=>finish(),2500);
    const frameId=video.requestVideoFrameCallback(()=>finish());
    video.addEventListener('error',onError,{once:true});
  });
}

async function seekDecoded(t){
  if(video.error)throw new MediaReadError('Media frame decode failed');
  const duration=Number(video.duration)||0;
  const target=Math.max(0,Math.min(Math.max(0,duration-0.0005),t));
  if(Math.abs(video.currentTime-target)>0.0004 || video.readyState<2){
    const p=once(video,'seeked',12000);
    video.currentTime=target;
    await p;
  }
  await waitForDecodedFrame();
  if(video.error||video.readyState<2)throw new MediaReadError('Media frame could not be decoded');
}

function encodePending(encoder, rgba, width, height, delayMs, quality){
  const palette=quantizeFrame(rgba,quality.colors);
  const index=quality.dither>0 ? applyPaletteDither(rgba,palette,width,quality.dither) : applyPalette(rgba,palette);
  encoder.writeFrame(index,width,height,{palette,delay:delayMs,repeat:0,dispose:1});
}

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
      else if(state==='interrupted')finish(new Error(`GIF download interrupted: ${error||'unknown reason'}. Retry the export.`));
    }
    function onChanged(delta){if(delta.id===downloadId)check(delta.state?.current,delta.error?.current);}
    // Subscribe before searching so completion during the snapshot cannot be missed.
    chrome.downloads.onChanged.addListener(onChanged);
    chrome.downloads.search({id:downloadId}).then(items=>{
      if(!items.length)finish(new Error('GIF download is no longer available. Completion could not be verified.'));
      else check(items[0].state,items[0].error);
    },finish);
  });
}

function chooseClip(duration){
  const form=document.getElementById('clip-editor'), start=document.getElementById('clip-start'),end=document.getElementById('clip-end');
  const error=document.getElementById('clip-error');
  document.getElementById('clip-hint').textContent=`Video length: ${duration.toFixed(3)}s. Leave the end blank to use the end of the video.`;
  form.hidden=false;video.controls=true;video.classList.add('clip-video');start.focus();
  statusEl.textContent='Preview the video and choose what to export.';
  return new Promise(resolve=>{
    const listeners=new AbortController(),opts={signal:listeners.signal};
    function resetError(){error.hidden=true;error.textContent='';start.removeAttribute('aria-invalid');end.removeAttribute('aria-invalid');}
    function finish(range){
      listeners.abort();video.pause();video.controls=false;video.classList.remove('clip-video');form.hidden=true;
      statusEl.focus?.();resolve(range);
    }
    document.getElementById('clip-use-start').addEventListener('click',()=>{start.value=String(Math.min(duration,Math.round(video.currentTime*1000)/1000));resetError();},opts);
    document.getElementById('clip-use-end').addEventListener('click',()=>{end.value=String(Math.min(duration,Math.round(video.currentTime*1000)/1000));resetError();},opts);
    document.getElementById('clip-reset').addEventListener('click',()=>{start.value='0';end.value='';resetError();start.focus();},opts);
    document.getElementById('clip-cancel').addEventListener('click',()=>finish(null),opts);
    form.addEventListener('input',resetError,opts);
    form.addEventListener('submit',event=>{
      event.preventDefault();
      try{finish(resolveGifRange(duration,start.value,end.value));}
      catch(reason){error.hidden=false;error.textContent=reason.message;start.setAttribute('aria-invalid','true');end.setAttribute('aria-invalid','true');}
    },opts);
  });
}

async function renderGif(job,quality){
  const duration=video.duration;
  const full=resolveGifRange(duration);
  const clip=job.reviewRange===true?await chooseClip(duration):full;
  if(!clip)return null;
  const filename=clip.trimmed?job.filename.replace(/\.gif$/i,'')+'-clip.gif':job.filename;
  const fps=Math.max(5,Math.min(30,Number(job.fps)||20));const frameCount=Math.max(1,Math.ceil(clip.duration*fps));
  let width=video.videoWidth,height=video.videoHeight;if(!width||!height)throw new Error('Could not determine video dimensions.');
  const maxWidth=Math.max(0,Number(job.maxWidth)||0);if(maxWidth&&width>maxWidth){height=Math.max(1,Math.round(height*(maxWidth/width)));width=maxWidth;}
  if(width>65535||height>65535)throw new Error('Source dimensions exceed GIF format limits.');
  canvas.width=width;canvas.height=height;
  const encoder=GIFEncoder();
  let pendingRgba=null,pendingDelay=0,uniqueFrames=0,duplicateFrames=0;
  statusEl.textContent=`Maximum-quality GIF · ${frameCount.toLocaleString()} samples · ${width}×${height}`;
  const started=performance.now();

  // The last sample may cover less than a full FPS interval. Preserve the
  // clip duration at GIF centisecond precision, with a minimum one tick.
  let remainingDelayMs=Math.max(1,Math.round(clip.duration*100))*10;
  for(let i=0;i<frameCount && remainingDelayMs>0;i++){
    const t=Math.min(Math.max(clip.start,clip.end-0.0005),clip.start+i/fps);
    await seekDecoded(t);
    try{ctx.drawImage(video,0,0,width,height);}
    catch(error){
      if(video.error||video.readyState<2)throw new MediaReadError('Media frame could not be drawn');
      throw error;
    }
    const rgba=ctx.getImageData(0,0,width,height).data;
    const frameDelay=Math.min(delayMillisecondsForFrame(i,fps),remainingDelayMs);
    remainingDelayMs-=frameDelay;

    // Flush an identical frame before its hold duration would wrap on disk.
    // This preserves long static scenes without changing their pixels/timing.
    if(pendingRgba && pendingDelay+frameDelay<=MAX_GIF_FRAME_DELAY_MS && sameFrameBytes(pendingRgba,rgba)){
      pendingDelay+=frameDelay;
      duplicateFrames++;
    }else{
      if(pendingRgba){
        encodePending(encoder,pendingRgba,width,height,pendingDelay,quality);
        uniqueFrames++;
        if(encoder.byteLength()>MAX_SAFE_GIF_BYTES)throw new Error('The GIF grew beyond the browser-safe 3.75 GiB output boundary. Reduce dimensions/FPS or trim the source; no partial/corrupt file was saved.');
      }
      pendingRgba=rgba;
      pendingDelay=frameDelay;
    }

    if(i===0||i===frameCount-1||i%Math.max(1,Math.floor(fps/2))===0){
      const p=4+92*((i+1)/frameCount);
      const elapsed=(performance.now()-started)/1000;
      const rate=(i+1)/Math.max(.1,elapsed);
      const eta=(frameCount-i-1)/Math.max(.1,rate);
      const outMB=encoder.byteLength()/1048576;
      setProgress(p,`Sample ${i+1}/${frameCount} · ${duplicateFrames.toLocaleString()} exact duplicate${duplicateFrames===1?'':'s'} folded · ${outMB.toFixed(outMB>=100?0:1)} MB · ${eta<1?'finishing':`${Math.ceil(eta)}s left`}`);
      await yieldBackground();
    }
  }

  if(pendingRgba){encodePending(encoder,pendingRgba,width,height,pendingDelay,quality);uniqueFrames++;}
  encoder.finish();
  const gifBlob=new Blob(encoder.parts(),{type:'image/gif'});
  if(!gifBlob.size)throw new Error('GIF encoder returned an empty file.');
  return {gifBlob,filename,uniqueFrames,duplicateFrames,clip};
}

async function run(){
  if(!jobId)throw new Error('Missing conversion job.');
  const {job,area,key}=await loadJob();if(!job)throw new Error('Conversion job expired.');
  // A visible, explicitly opened editor owns its unsaved draft in this tab;
  // do not leave the input URL in job storage if the user closes the editor.
  if(job.reviewRange===true)await area.remove(key);
  const quality=chooseGifQuality(job.quality);
  const candidates=globalThis.MediaForgeX?.gifSourceCandidates(job.sourceUrl,job.record)||[job.sourceUrl];
  if(!candidates.length)throw new Error('No direct video was available. Open the original post and try again.');
  let src,lastError,result;
  function releaseSource(){
    if(!src)return;
    URL.revokeObjectURL(src);src=null;
    video.removeAttribute?.('src');video.load?.();
  }
  try{
    for(const [index,candidate] of candidates.entries()){
      let opened=false;
      try{
        statusEl.textContent=index?'Trying another rendition from this same post…':'Fetching the original video locally…';
        setProgress(1,index?`Trying rendition ${index+1}/${candidates.length}`:'Fetching source');
        const response=await fetch(candidate,{credentials:'include',cache:'no-store'});
        const blob=await completeGifVideoBlob(response);
        src=URL.createObjectURL(blob);
        video.preload='auto';video.muted=true;video.playsInline=true;
        const metadata=once(video,'loadedmetadata');video.src=src;await metadata;
        if(video.readyState<2)await once(video,'loadeddata',15000);
        if(!Number.isFinite(video.duration)||video.duration<=0||!video.videoWidth||!video.videoHeight){
          throw new MediaReadError('Could not determine video duration or dimensions.');
        }
        opened=true;
        // Each attempt has fresh sampling, palette and encoder state.
        result=await renderGif(job,quality);
        break;
      }catch(error){
        lastError=error;
        if(error?.accessRefused||error?.name==='AbortError'||
           (opened&&(!(error instanceof MediaReadError)||job.reviewRange===true)))throw error;
        releaseSource();
      }
    }
    if(!src)throw lastError||new Error('The video could not be opened.');
    if(!result){
      statusEl.textContent='GIF export canceled. Nothing was saved.';
      chrome.runtime.sendMessage({type:'mfgx:gifDone',jobId,ok:false,cancelled:true});
      chrome.runtime.sendMessage({type:'mfgx:gifComplete',jobId});
      setTimeout(closeSelf,3500);return;
    }
    const {gifBlob,filename,uniqueFrames,duplicateFrames,clip}=result;
    // A download is attempted only after one rendition has fully encoded.
    // Save failures never cause an implicit second download or source fetch.
  const gifUrl=URL.createObjectURL(gifBlob);setProgress(98,'Starting download');
  try{
  currentDownloadId=await chrome.downloads.download({url:gifUrl,filename,saveAs:Boolean(job.saveAs),conflictAction:'uniquify'});
  statusEl.textContent='Saving GIF…';setProgress(99,'Waiting for browser download completion');
  await waitForDownload(currentDownloadId);
  }finally{URL.revokeObjectURL(gifUrl);}
  setProgress(100,`${(gifBlob.size/1048576).toFixed(1)} MB · ${uniqueFrames.toLocaleString()} encoded frames · ${duplicateFrames.toLocaleString()} duplicates folded`);
  statusEl.textContent='GIF saved — frame-synchronized, long-video-safe, maximum palette quality.';
  chrome.runtime.sendMessage({type:'mfgx:gifDone',jobId,ok:true,downloadId:currentDownloadId,size:gifBlob.size,filename,uniqueFrames,duplicateFrames,quality:quality.name,...(clip.trimmed?{startSeconds:clip.start,endSeconds:clip.end}:{})});
  chrome.runtime.sendMessage({type:'mfgx:gifComplete',jobId});
  setTimeout(closeSelf,5000);
  }finally{releaseSource();}
}
run().catch(fail);
