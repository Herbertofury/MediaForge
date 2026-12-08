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
  if (!response.ok) {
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
  if (/^(?:text\/|image\/|application\/(?:json|(?:x-)?mpegurl|vnd\.apple\.mpegurl|dash\+xml))/.test(mime)) {
    throw new Error('The source returned a page, playlist, or image instead of a direct video.');
  }
  const encoding=String(response.headers?.get('Content-Encoding')||'').trim().toLowerCase();
  let expected=null;
  if(response.status===206){
    const range=/^bytes 0-(\d+)\/(\d+)$/i.exec(response.headers?.get('Content-Range')||'');
    if(!range||(encoding&&encoding!=='identity')||BigInt(range[1])+1n!==BigInt(range[2])){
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
