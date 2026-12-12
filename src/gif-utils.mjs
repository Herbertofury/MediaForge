export function delayCentisecondsForFrame(index, fps) {
  const safeFps = Math.max(1, Number(fps) || 1);
  const a = Math.round((index * 100) / safeFps);
  const b = Math.round(((index + 1) * 100) / safeFps);
  return Math.max(1, b - a);
}

export function delayMillisecondsForFrame(index, fps) {
  return delayCentisecondsForFrame(index, fps) * 10;
}

export function totalScheduledMilliseconds(frameCount, fps) {
  let total = 0;
  for (let i = 0; i < Math.max(0, frameCount | 0); i++) total += delayMillisecondsForFrame(i, fps);
  return total;
}

/** Plan only the partial tail; ordinary GIF samples keep their original timing. */
export function planGifTail(duration, fps) {
  const ticks=Math.max(1,Math.round(duration*100));
  const elapsed=i=>Math.round(i*100/fps);
  let frameCount=Math.max(1,Math.ceil(duration*fps));
  while(frameCount>1&&elapsed(frameCount-1)>=ticks)frameCount--;
  const last=frameCount-1;
  const delay=ticks-elapsed(last);
  if(delay>=2||last===0)return {frameCount,tailIndex:last,tailMs:delay*10,donor:-1};
  // Blink stretches a 10 ms hold to 100 ms. Find the latest prior hold
  // with a spare centisecond by binary-searching the nondecreasing surplus.
  const surplus=i=>elapsed(i)-2*i;
  const spare=surplus(last);
  if(spare>0){
    let lo=1,hi=last;
    while(lo<hi){
      const mid=lo+Math.floor((hi-lo)/2);
      if(surplus(mid)<spare)lo=mid+1;else hi=mid;
    }
    return {frameCount,tailIndex:last,tailMs:20,donor:lo-1};
  }
  // All prior holds are exactly 20 ms, so the clip cannot fit every
  // sample. Replace the penultimate sample with the final image instead.
  // If two samples must collapse to one, retain the opening image.
  return {frameCount:last,tailIndex:last===1?0:last,tailMs:30,donor:-1};
}

export function sameFrameBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  // Compare wide words first. ImageData buffers are aligned and byte length is a multiple of four.
  const aw = new Uint32Array(a.buffer, a.byteOffset, Math.floor(a.byteLength / 4));
  const bw = new Uint32Array(b.buffer, b.byteOffset, Math.floor(b.byteLength / 4));
  for (let i = 0; i < aw.length; i++) if (aw[i] !== bw[i]) return false;
  for (let i = aw.length * 4; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function chooseGifQuality(raw) {
  const value = String(raw || 'maximum').toLowerCase();
  if (value === 'clean') return { name: 'clean', colors: 256, dither: 0 };
  if (value === 'fast') return { name: 'fast', colors: 192, dither: 0 };
  return { name: 'maximum', colors: 256, dither: 6 };
}

/** Resolve user-entered seconds after real media metadata is available. */
export function resolveGifRange(duration, startSeconds='', endSeconds='') {
  if (!Number.isFinite(duration) || duration<=0) throw new Error('Could not determine video duration.');
  const parse=(input, fallback)=>{
    if (input==null || (typeof input==='string' && !input.trim())) return fallback;
    if (typeof input!=='number' && (typeof input!=='string' || !/^(?:\d+(?:\.\d*)?|\.\d+)$/u.test(input.trim()))) {
      throw new Error('Enter start and end times in seconds.');
    }
    const value=Number(input);
    if (!Number.isFinite(value) || value<0 || value>duration) throw new Error('Use times within this video.');
    return value;
  };
  const start=parse(startSeconds,0), end=parse(endSeconds,duration);
  if (end<=start) throw new Error('End time must be after start time.');
  return {start,end,duration:end-start,trimmed:start>0||end<duration};
}

export async function completeGifVideoBlob(response) {
  const discard=()=>{
    // Reject headers early without leaving an irrelevant response streaming
    // until the converter's timeout or its next explicit attempt.
    try { if(response.body&&!response.body.locked)void response.body.cancel().catch(()=>{}); }catch {}
  };
  if (!response.ok) {
    discard();
    const error=new Error([401,403,451].includes(response.status)
      ? `Video access was refused (${response.status}). Open the original post with authorized access and try again.`
      : `Source fetch failed (${response.status}).`);
    error.accessRefused=[401,403,451].includes(response.status);
    error.retryableSource=[408,425,502,503,504].includes(response.status);
    error.rateLimited=response.status===429;
    if(error.rateLimited)error.message='The source is rate-limiting requests (429). Try again later.';
    throw error;
  }
  const mime=String(response.headers?.get('Content-Type')||'').split(';')[0].trim().toLowerCase();
  if (mime==='application/problem+json'||mime==='application/problem+xml'){
    discard();
    throw new Error('The source returned a problem document instead of a direct video. Open the original item and check that it plays.');
  }
  if (/^(?:text\/|image\/|application\/(?:json|(?:x-)?mpegurl|vnd\.apple\.mpegurl|dash\+xml))/.test(mime)) {
    discard();
    throw new Error('The source returned a page, playlist, or image instead of a direct video.');
  }
  const encoding=String(response.headers?.get('Content-Encoding')||'').trim().toLowerCase();
  let expected=null;
  if(response.status===206){
    const range=/^bytes 0-(\d+)\/(\d+)$/i.exec(response.headers?.get('Content-Range')||'');
    if(!range||(encoding&&encoding!=='identity')||BigInt(range[1])+1n!==BigInt(range[2])){
      discard();
      throw new Error('The video server returned only part of the video. No GIF was saved.');
    }
    expected=BigInt(range[2]);
  }else if(!encoding||encoding==='identity'){
    const length=response.headers?.get('Content-Length');
    if(/^\d+$/.test(length||''))expected=BigInt(length);
  }
  const blob=await response.blob();
  if(!blob.size||(expected!==null&&BigInt(blob.size)!==expected)){
    const error=new Error(!blob.size?'The source video was empty.':'The video length did not match the server’s complete response.');
    // The server promised a complete representation, but its body ended
    // early. Retry the same rendition once before settling for lower quality.
    error.retryableSource=expected!==null&&BigInt(blob.size)<expected;
    throw error;
  }
  return blob;
}
