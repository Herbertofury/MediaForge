import './src/download-path.js';
import { GIFEncoder } from './vendor/gifenc/gifenc.mjs';
import { quantizeFrame, applyPalette, applyPaletteDither } from './src/quantize.mjs';
import { loadRustGifPalette, qualifiesForRustGifPalette } from './src/gif-dither-wasm.mjs';
import { delayMillisecondsForFrame, planGifTail, sameFrameBytes, chooseGifQuality, resolveGifRange, completeGifVideoBlob } from './src/gif-utils.mjs';

const statusEl=document.getElementById('status'), fill=document.getElementById('fill'), step=document.getElementById('step'), detail=document.getElementById('detail');
const video=document.getElementById('video'), canvas=document.getElementById('canvas'), ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true,desynchronized:true});
const jobId=(()=>{try{return decodeURIComponent(location.hash.slice(1));}catch{return '';}})();
const localMode=!jobId&&location.search==='?local=1';
const localFileInput=document.getElementById('local-video-file');
const localIntake=document.getElementById('local-video-intake');
const reviewLocalVideo=document.getElementById('review-local-video');
const localTypes=new Map([['mp4','video/mp4'],['m4v','video/mp4'],['webm','video/webm'],['ogv','video/ogg'],['mov','video/quicktime']]);
const localCandidate='selected-local-file';
let currentDownloadId=null;
// GIF graphic-control delay is an unsigned 16-bit centisecond value.
const MAX_GIF_FRAME_DELAY_MS = 65535 * 10;
const MAX_SAFE_GIF_BYTES = Math.floor(3.75 * 1024 * 1024 * 1024);
const DECODED_PRESENTATION_GRACE_MS = 50;

function setProgress(p,msg){p=Math.max(0,Math.min(100,p||0));fill.style.width=`${p}%`;step.textContent=`${Math.round(p)}%`;if(msg)detail.textContent=msg;if(localMode)return;try{chrome.runtime.sendMessage({type:'mfgx:gifProgress',jobId,progress:p,detail:msg})?.catch?.(()=>{});}catch{}}
const retryButton=document.getElementById('retry-export');
const closeButton=document.getElementById('dismiss-export');
const stopButton=document.getElementById('stop-export');
const alternateButton=document.getElementById('alternate-export');
let alternateAvailable=false;
const MAX_HELD_REVIEWED_VIDEO_BYTES=128*1024*1024;
let reviewedSource=null, reviewedUrl=null, suggestedClip=null;
function forgetReviewedVideo(){
  reviewedSource=reviewedUrl=suggestedClip=retryClip=null;
}
let stopController=null;
let activeRun=false, recoveryJob=null, pendingOutput=null, retryClip=null, saveUncertain=false;
async function terminal(result) {
  if(localMode)return true;
  try { return (await chrome.runtime.sendMessage({type:'mfgx:gifDone',jobId,...result}))?.ok===true; }
  catch { return false; }
}
async function fail(error){
  const msg=String(error?.message||error||'GIF conversion failed');
  statusEl.textContent=msg;statusEl.classList.add('error');
  detail.textContent=saveUncertain?'Check Chrome Downloads before starting another export.':
    pendingOutput?'The GIF is ready. Retry saving it without converting again.':localMode?'Choose a supported video and review it again. Nothing was saved.':reviewedSource?'Retry the exact video you reviewed without downloading it again.':reviewedUrl?'The video must be opened and reviewed again before saving.':alternateAvailable?'No GIF was saved. Retry the best source, or choose an alternate that may be lower quality.':'No GIF was saved. Retry this export or open the original post if its link expired.';
  if(retryButton){retryButton.hidden=!recoveryJob||saveUncertain;retryButton.textContent=pendingOutput?'Retry save':'Retry conversion';}
  if(alternateButton)alternateButton.hidden=!alternateAvailable||!!pendingOutput||saveUncertain;
  if(closeButton)closeButton.hidden=false;
  if(localMode&&!pendingOutput&&!saveUncertain){
    resetLocalIntake();
    retryButton.hidden=true;
  }
  await terminal({ok:false,error:msg,uncertain:saveUncertain,accessLimited:error?.accessRefused===true||error?.rateLimited===true});
}
class MediaReadError extends Error {}
function once(el,name,timeout=15000,signal){
  signal?.throwIfAborted();
  return new Promise((resolve,reject)=>{
    let timer=0;
    const ok=()=>{clean();resolve();};
    const bad=()=>{clean();reject(new MediaReadError(`Media ${name} failed`));};
    const abort=()=>{clean();reject(signal.reason);};
    const clean=()=>{
      clearTimeout(timer);el.removeEventListener(name,ok);el.removeEventListener('error',bad);
      signal?.removeEventListener('abort',abort);
    };
    el.addEventListener(name,ok,{once:true});el.addEventListener('error',bad,{once:true});
    signal?.addEventListener('abort',abort,{once:true});
    timer=setTimeout(()=>{clean();reject(new MediaReadError(`Timed out waiting for media ${name}`));},timeout);
  });
}
async function loadJob(){const key=`gifJob:${jobId}`;let area=chrome.storage.session||chrome.storage.local;let data=await area.get(key);if(!data[key]&&area!==chrome.storage.local){area=chrome.storage.local;data=await area.get(key);}return{job:data[key],area,key};}
function closeSelf(){chrome.tabs.getCurrent((tab)=>{if(tab?.id)chrome.tabs.remove(tab.id).catch(()=>{});});}
function yieldBackground(){if(globalThis.scheduler?.postTask)return globalThis.scheduler.postTask(()=>{}, {priority:'background'});if(globalThis.scheduler?.yield)return globalThis.scheduler.yield();return new Promise((resolve)=>setTimeout(resolve,0));}
async function waitForDecodedFrame(target,signal){
  signal.throwIfAborted();
  await new Promise((resolve,reject)=>{
    let frameId,finished=false;
    function finish(error){
      if(finished)return;
      finished=true;
      clearTimeout(timer);video.removeEventListener('error',onError);signal.removeEventListener('abort',onAbort);
      if(frameId!==undefined)video.cancelVideoFrameCallback?.(frameId);
      if(!error&&(video.error||video.seeking||video.readyState<2||Math.abs(video.currentTime-target)>.001)){
        error=new MediaReadError('Media frame could not be decoded at the requested time');
      }
      if(error)reject(error);else resolve();
    }
    const onError=()=>finish(new MediaReadError('Media frame decode failed'));
    video.addEventListener('error',onError,{once:true});
    // After seeked and HAVE_CURRENT_DATA, canvas can draw the video frame at
    // currentTime. Paused/offscreen video need not submit another compositor
    // frame. Prefer its callback, but don't stall every validated seek for it.
    const onAbort=()=>finish(signal.reason);
    const timer=setTimeout(()=>finish(),DECODED_PRESENTATION_GRACE_MS);
    signal.addEventListener('abort',onAbort,{once:true});
    if(typeof video.requestVideoFrameCallback==='function')frameId=video.requestVideoFrameCallback(()=>finish());
    else requestAnimationFrame(()=>requestAnimationFrame(()=>finish()));
  });
}

async function seekDecoded(t,signal){
  signal.throwIfAborted();
  if(video.error)throw new MediaReadError('Media frame decode failed');
  const duration=Number(video.duration)||0;
  const target=Math.max(0,Math.min(Math.max(0,duration-0.0005),t));
  if(Math.abs(video.currentTime-target)>0.0004 || video.readyState<2){
    const p=once(video,'seeked',12000,signal);
    video.currentTime=target;
    await p;
  }
  await waitForDecodedFrame(target,signal);
  if(video.error||video.readyState<2)throw new MediaReadError('Media frame could not be decoded');
}

function assertSafeGifSize(encoder){
  if(encoder.byteLength()>MAX_SAFE_GIF_BYTES)throw new Error('The GIF grew beyond the browser-safe 3.75 GiB output boundary. Reduce dimensions/FPS or trim the source; no partial/corrupt file was saved.');
}

function encodePending(encoder, rgba, width, height, delayMs, quality, paletteDither){
  const palette=quantizeFrame(rgba,quality.colors);
  const index=paletteDither ? paletteDither(rgba,palette,width,quality.dither) :
    quality.dither>0 ? applyPaletteDither(rgba,palette,width,quality.dither) : applyPalette(rgba,palette);
  encoder.writeFrame(index,width,height,{palette,delay:delayMs,repeat:0,dispose:1});
  assertSafeGifSize(encoder);
}

function waitForDownload(downloadId,expectedBytes){
  return new Promise((resolve,reject)=>{
    let settled=false;
    function finish(error){
      if(settled)return;settled=true;
      clearTimeout(timer);chrome.downloads.onChanged.removeListener(onChanged);
      if(error)reject(error);else resolve();
    }
    function inspect(){
      chrome.downloads.search({id:downloadId}).then(items=>{
        if(settled)return;
        const item=items[0];
        if(!item||item.id!==downloadId){
          finish(new Error('GIF download is no longer available. Completion could not be verified.'));
        }else if(item.state==='complete'){
          if(item.exists===false||item.fileSize!==expectedBytes){
            finish(new Error('The browser could not verify the full GIF file. Check Downloads before retrying.'));
            return;
          }
          saveUncertain=false;
          finish();
        }else if(item.state==='interrupted'){
          saveUncertain=false;
          finish(new Error(`GIF download interrupted: ${item.error||'unknown reason'}. Retry saving.`));
        }
      },finish);
    }
    function onChanged(delta){if(delta.id===downloadId&&delta.state?.current)inspect();}
    const timer=setTimeout(()=>finish(new Error('The browser has not confirmed that the GIF finished saving.')),10*60*1000);
    // Subscribe before the first read, then verify the same download and
    // expected length even if completion is first seen in the event.
    chrome.downloads.onChanged.addListener(onChanged);
    inspect();
  });
}

function chooseClip(duration,previous,alternate){
  const form=document.getElementById('clip-editor'), start=document.getElementById('clip-start'),end=document.getElementById('clip-end');
  const error=document.getElementById('clip-error');
  if(previous){
    start.value=String(previous.start);
    end.value=String(previous.end);
  }
  document.getElementById('clip-hint').textContent=(previous?'Previous range restored. Review it before exporting. ':'')+`Video length: ${duration.toFixed(3)}s. Leave the end blank to use the end of the video.`;
  form.hidden=false;video.controls=true;video.classList.add('clip-video');start.focus();
  statusEl.textContent=alternate?'Preview the alternate video and confirm the clip before exporting.':'Preview the video and choose what to export.';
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
    if(localMode)form.addEventListener('keydown',event=>{
      if(event.key==='Enter'&&(event.target===start||event.target===end))event.preventDefault();
    },opts);
    form.addEventListener('submit',event=>{
      event.preventDefault();
      try{finish(resolveGifRange(duration,start.value,end.value));}
      catch(reason){error.hidden=false;error.textContent=reason.message;start.setAttribute('aria-invalid','true');end.setAttribute('aria-invalid','true');}
    },opts);
  });
}

async function renderGif(job,quality,signal,alternate,rememberReview){
  const duration=video.duration;
  const full=resolveGifRange(duration);
  const reviewing=job.reviewRange===true&&!retryClip;
  if(reviewing&&stopButton)stopButton.hidden=true;
  const clip=retryClip?resolveGifRange(duration,retryClip.start,retryClip.end):reviewing?await chooseClip(duration,suggestedClip||job.resumeRange,alternate):full;
  if(reviewing&&clip&&stopButton)stopButton.hidden=false;
  if(clip&&job.reviewRange===true){
    retryClip=clip;
    if(reviewing)rememberReview();
    // The browser can restore the editor after this tab closes. A transient
    // save failure here must not interrupt the user's active conversion.
    try {if(!localMode)await chrome.runtime.sendMessage({type:'mfgx:gifRememberClip',jobId,
      range:{start:clip.start,end:clip.end,duration}});} catch {}
  }
  if(!clip)return null;
  const filename=clip.trimmed?job.filename.replace(/\.gif$/i,'')+'-clip.gif':job.filename;
  // Keep scheduled samples at two or more centiseconds each for high-motion GIFs.
  const fps=Math.max(5,Math.min(50,Number(job.fps)||20));
  const {frameCount,tailIndex,tailMs,donor}=planGifTail(clip.duration,fps);
  let width=video.videoWidth,height=video.videoHeight;if(!width||!height)throw new Error('Could not determine video dimensions.');
  const maxWidth=Math.max(0,Number(job.maxWidth)||0);if(maxWidth&&width>maxWidth){height=Math.max(1,Math.round(height*(maxWidth/width)));width=maxWidth;}
  if(width>65535||height>65535)throw new Error('Source dimensions exceed GIF format limits.');
  const paletteDither=qualifiesForRustGifPalette(width,height) ? await loadRustGifPalette(quality.dither>0) : null;
  signal.throwIfAborted();
  canvas.width=width;canvas.height=height;
  const encoder=GIFEncoder();
  let pendingRgba=null,pendingDelay=0,uniqueFrames=0,duplicateFrames=0;
  statusEl.textContent=`${quality.name[0].toUpperCase()+quality.name.slice(1)} GIF · ${fps} fps target · ${frameCount.toLocaleString()} samples · ${width}×${height}`;
  const started=performance.now();

  for(let i=0;i<frameCount;i++){
    const final=i===frameCount-1;
    const t=Math.min(Math.max(clip.start,clip.end-0.0005),clip.start+(final?tailIndex:i)/fps);
    await seekDecoded(t,signal);
    try{ctx.drawImage(video,0,0,width,height);}
    catch(error){
      if(video.error||video.readyState<2)throw new MediaReadError('Media frame could not be drawn');
      throw error;
    }
    const rgba=ctx.getImageData(0,0,width,height).data;
    const frameDelay=final?tailMs:delayMillisecondsForFrame(i,fps)-(i===donor?10:0);

    // Flush an identical frame before its hold duration would wrap on disk.
    // This preserves long static scenes without changing their pixels/timing.
    if(pendingRgba && pendingDelay+frameDelay<=MAX_GIF_FRAME_DELAY_MS && sameFrameBytes(pendingRgba,rgba)){
      pendingDelay+=frameDelay;
      duplicateFrames++;
    }else{
      if(pendingRgba){
        encodePending(encoder,pendingRgba,width,height,pendingDelay,quality,paletteDither);
        uniqueFrames++;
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

  signal.throwIfAborted();
  if(pendingRgba){encodePending(encoder,pendingRgba,width,height,pendingDelay,quality,paletteDither);uniqueFrames++;}
  encoder.finish();
  // The last frame and GIF trailer are part of the same output limit.
  assertSafeGifSize(encoder);
  const gifBlob=new Blob(encoder.parts(),{type:'image/gif'});
  if(!gifBlob.size)throw new Error('GIF encoder returned an empty file.');
  return {gifBlob,filename,uniqueFrames,duplicateFrames,clip,
    videoSize:{sourceWidth:video.videoWidth,sourceHeight:video.videoHeight,gifWidth:width,gifHeight:height}};
}

async function fetchSource(url,stopSignal){
  for(let attempt=0;;attempt++){
    stopSignal.throwIfAborted();
    // The same per-attempt signal covers headers and the entire response body.
    const request=new AbortController();
    const cancel=()=>request.abort(stopSignal.reason);
    const timeout=setTimeout(()=>request.abort(new DOMException('Timed out downloading video','TimeoutError')),180000);
    stopSignal.addEventListener('abort',cancel,{once:true});
    try{return await completeGifVideoBlob(await fetch(url,{credentials:'include',cache:'no-store',signal:request.signal}));}
    catch(error){
      stopSignal.throwIfAborted();
      if(attempt||!(error?.retryableSource||error?.name==='TimeoutError'||error instanceof TypeError))throw error;
      setProgress(1,'The source did not finish loading. Retrying the same rendition once…');
    }finally{
      clearTimeout(timeout);stopSignal.removeEventListener('abort',cancel);
    }
    await new Promise(resolve=>setTimeout(resolve,500));
  }
}

async function run(explicitRetry,signal,allowAlternate){
  if(!jobId&&!localMode)throw new Error('Missing conversion job.');
  if(pendingOutput)return saveOutput(recoveryJob,pendingOutput);
  const job=recoveryJob||(await loadJob()).job;
  if(!job)throw new Error('This conversion has expired. Start it again from the original item.');
  recoveryJob=job;
  if(!explicitRetry&&job.stage==='saving'){
    saveUncertain=true;
    throw new Error('This export stopped while Chrome was saving it. Check Downloads before starting over.');
  }
  if(!explicitRetry&&job.stage==='failed')throw new Error(job.error||'The previous GIF attempt failed.');
  const quality=chooseGifQuality(job.quality);
  const candidates=localMode?[localCandidate]:globalThis.MediaForgeX?.gifSourceCandidates(job.sourceUrl,job.record)||[job.sourceUrl];
  if(!candidates.length)throw new Error('No direct video was available. Open the original post and try again.');
  signal.throwIfAborted();
  if(stopButton)stopButton.hidden=false;
  let src,lastError,result;
  function releaseSource(){
    if(!src)return;
    URL.revokeObjectURL(src);src=null;
    video.removeAttribute?.('src');video.load?.();
  }
  try{
    // Keep at most one complete rendition. If the primary is discarded,
    // its old clip times can prefill the editor, but cannot approve new bytes.
    if(allowAlternate)reviewedSource=null;
    const reviewedIndex=reviewedUrl?candidates.indexOf(reviewedUrl):0;
    if(!allowAlternate&&reviewedIndex<0)throw new MediaReadError('The reviewed video is no longer available. Open the original item to choose a new source.');
    const startIndex=allowAlternate?1:reviewedIndex;
    const limit=allowAlternate?candidates.length:startIndex+1;
    for(let index=startIndex;index<limit;index++){
      const candidate=candidates[index];
      let opened=false, approvedAttempt=false;
      try{
        const exact=reviewedSource?.url===candidate?reviewedSource.blob:null;
        approvedAttempt=Boolean(exact);
        statusEl.textContent=localMode?'Opening only the selected local video.':exact?'Reopening the exact reviewed video.':index?'Trying another rendition from this same post…':'Fetching the original video locally…';
        setProgress(1,localMode?'Reading the selected file in this tab.':exact?'Using the reviewed video without downloading again':index?`Trying rendition ${index+1}/${candidates.length}`:'Fetching source');
        const blob=localMode?job.localVideo:(exact??await fetchSource(candidate,signal));
        src=URL.createObjectURL(blob);
        video.preload='auto';video.muted=true;video.playsInline=true;
        const metadata=once(video,'loadedmetadata',15000,signal);video.src=src;await metadata;
        if(video.readyState<2)await once(video,'loadeddata',15000,signal);
        if(!Number.isFinite(video.duration)||video.duration<=0||!video.videoWidth||!video.videoHeight){
          throw new MediaReadError('Could not determine video duration or dimensions.');
        }
        opened=true;
        // A reviewed trim may not fit this rendition. Explicit alternate recovery
        // can try the next candidate, but must never shorten the selected range.
        if(allowAlternate&&index>0&&retryClip&&retryClip.end>video.duration){
          throw new MediaReadError('This rendition ends before the selected clip ends. The original range was kept.');
        }
        // Each attempt has fresh sampling, palette and encoder state.
        if(!exact&&retryClip){
          suggestedClip=retryClip;
          retryClip=null;
        }
        result=await renderGif(job,quality,signal,index>0,()=>{
          approvedAttempt=true;
          reviewedUrl=candidate;
          suggestedClip=null;
          // Large inputs can still encode at the original quality. Only the
          // optional in-memory retry copy is capped, not the download.
          reviewedSource=blob.size<=MAX_HELD_REVIEWED_VIDEO_BYTES?{url:candidate,blob}:null;
        });
        if(result)result.videoSize.alternate=index>0;
        break;
      }catch(error){
        signal.throwIfAborted();
        lastError=error;
        if(error?.accessRefused||error?.rateLimited||error?.name==='AbortError'||
           (opened&&!(error instanceof MediaReadError)))throw error;
        releaseSource();
        if(index===0&&candidates.length>1)alternateAvailable=true;
        // Choosing alternate candidates never authorizes moving on after the
        // user has approved one of them and that reviewed conversion fails.
        if(approvedAttempt)throw error;
      }
    }
    signal.throwIfAborted();
    if(stopButton)stopButton.hidden=true;
    if(!src)throw lastError||new Error('The video could not be opened.');
    forgetReviewedVideo();
    if(!result){
      statusEl.textContent='GIF export canceled. Nothing was saved.';
      if(localMode){resetLocalIntake();return;}
      if(await terminal({ok:false,cancelled:true}))setTimeout(closeSelf,3500);
      else if(closeButton)closeButton.hidden=false;
      return;
    }
    pendingOutput=result;
    await saveOutput(job,result);
  }finally{releaseSource();}
}

async function saveOutput(job,result){
  const {gifBlob,filename,uniqueFrames,duplicateFrames,clip,videoSize}=result;
  const gifUrl=URL.createObjectURL(gifBlob);setProgress(98,'Starting download');
  try{
    // Mark this stage before requesting a download so tab closure cannot be mistaken for a safe re-encode.
    if(localMode)saveUncertain=true;
    else {
      const tracked=await chrome.runtime.sendMessage({type:'mfgx:gifSaving',jobId});
      if(tracked?.ok!==true)throw new Error('The browser could not track this save. Retry saving.');
    }
    currentDownloadId=await chrome.downloads.download({url:gifUrl,filename,saveAs:Boolean(job.saveAs),conflictAction:'uniquify'});
    saveUncertain=true;
    if(localMode&&(!Number.isInteger(currentDownloadId)||currentDownloadId<0))throw new Error('The browser did not confirm the download.');
    statusEl.textContent='Saving GIF…';setProgress(99,'Waiting for browser download completion');
    await waitForDownload(currentDownloadId,gifBlob.size);
  }finally{URL.revokeObjectURL(gifUrl);}
  pendingOutput=null;
  setProgress(100,`${(gifBlob.size/1048576).toFixed(1)} MB · ${uniqueFrames.toLocaleString()} encoded frames · ${duplicateFrames.toLocaleString()} duplicates folded`);
  statusEl.textContent='GIF saved.';
  const acknowledged=await terminal({ok:true,downloadId:currentDownloadId,size:gifBlob.size,filename,uniqueFrames,duplicateFrames,quality:chooseGifQuality(job.quality).name,videoSize,...(clip.trimmed?{startSeconds:clip.start,endSeconds:clip.end}:{})});
  if(localMode){saveUncertain=false;resetLocalIntake();}
  else if(acknowledged)setTimeout(closeSelf,5000);
  else if(closeButton)closeButton.hidden=false;
}
async function start(explicitRetry=false,allowAlternate=false){
  if(activeRun||(allowAlternate&&!alternateAvailable))return;
  alternateAvailable=false;
  if(alternateButton)alternateButton.hidden=true;
  activeRun=true;
  statusEl.classList.remove?.('error');
  if(retryButton)retryButton.hidden=true;
  if(closeButton)closeButton.hidden=true;
  const controller=new AbortController();
  stopController=controller;
  try{await run(explicitRetry,controller.signal,allowAlternate);}
  catch(error){
    if(stopButton)stopButton.hidden=true;
    if(controller.signal.aborted){
      forgetReviewedVideo();
      statusEl.textContent='GIF export canceled. Nothing was saved.';
      detail.textContent='Stopped before saving.';
      if(closeButton)closeButton.hidden=false;
      if(localMode)resetLocalIntake();
      await terminal({ok:false,cancelled:true});
    }else await fail(error);
  }finally{
    if(stopButton)stopButton.hidden=true;
    stopController=null;activeRun=false;
  }
}
retryButton?.addEventListener('click',()=>void start(true));
alternateButton?.addEventListener('click',()=>void start(true,true));
stopButton?.addEventListener('click',()=>{
  if(!stopButton.hidden)stopController?.abort();
});
closeButton?.addEventListener('click',closeSelf);
globalThis.addEventListener?.('pagehide',()=>{
  forgetReviewedVideo();
  if(localMode){
    stopController?.abort();
    recoveryJob=null;pendingOutput=null;
    localFileInput.value='';
  }
});
function resetLocalIntake(){
  recoveryJob=null;pendingOutput=null;
  forgetReviewedVideo();
  document.getElementById('clip-start').value='0';
  document.getElementById('clip-end').value='';
  localFileInput.value='';
  localIntake.hidden=false;
  localFileInput.disabled=reviewLocalVideo.disabled=false;
  localFileInput.focus();
}
async function chooseLocalVideo(event){
  if(!event.isTrusted||activeRun||recoveryJob||saveUncertain)return;
  const file=localFileInput.files?.[0];
  const suffix=file&&/\.([a-z0-9]+)$/iu.exec(file.name);
  const type=suffix&&localTypes.get(suffix[1].toLowerCase());
  if(!type||!file.size||file.size>MAX_HELD_REVIEWED_VIDEO_BYTES){
    localFileInput.value='';
    statusEl.textContent='Choose a nonempty MP4, M4V, WebM, OGV or MOV up to 128 MiB. Nothing was saved.';
    localFileInput.focus();
    return;
  }
  localFileInput.disabled=reviewLocalVideo.disabled=true;
  try{
    const prefs=await chrome.storage.local.get({gifFps:20,gifMaxWidth:0,gifQuality:'maximum',saveAs:false,folder:'MediaForge GX'});
    const names=globalThis.MediaForgeDownloadPath;
    const filename=names.sanitizeSegment(file.name.slice(0,suffix.index),'local-video')+'.gif';
    recoveryJob={localVideo:file.slice(0,file.size,type),filename:names.downloadPath(prefs.folder,filename),
      fps:prefs.gifFps,maxWidth:prefs.gifMaxWidth,quality:prefs.gifQuality,saveAs:prefs.saveAs,reviewRange:true};
    localFileInput.value='';
    localIntake.hidden=true;
    await start();
  }catch(error){
    statusEl.textContent=String(error?.message||'Could not open the selected video. Nothing was saved.');
  }finally{localFileInput.disabled=reviewLocalVideo.disabled=false;}
}
if(localMode){
  localIntake.hidden=false;
  statusEl.textContent='Choose a local video to make a GIF.';
  reviewLocalVideo.addEventListener('click',chooseLocalVideo);
}else void start();
