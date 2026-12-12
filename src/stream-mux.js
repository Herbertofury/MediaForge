(function(root){
  'use strict';
  const cap=16*1024*1024;
  const diskCap=128*1024*1024;
  const startWorker=path=>new Worker(chrome.runtime.getURL(path),{type:'module'});
  function run(payload,signal,start,timeout,valid,transfers=[]){
    return new Promise((resolve,reject)=>{
      if(signal.aborted){reject(signal.reason);return;}
      let worker,timer,done=false;
      function finish(error,bytes){
        if(done)return;
        done=true;
        clearTimeout(timer);
        signal.removeEventListener('abort',abort);
        worker?.terminate();
        if(error)reject(error);else resolve(bytes);
      }
      const abort=()=>finish(signal.reason);
      const failure=()=>new Error('Could not combine the original video and audio. No alternate source was used.');
      try{
        worker=start();
        signal.addEventListener('abort',abort,{once:true});
        timer=setTimeout(()=>finish(new Error('Combining the original video and audio timed out. Nothing was saved.')),timeout);
        worker.onmessage=({data})=>{
          const bytes=data?.bytes;
          if(data?.ok!==true || !valid(bytes))
            return finish(failure());
          finish(null,bytes);
        };
        worker.onerror=worker.onmessageerror=()=>finish(failure());
        signal.throwIfAborted();
        worker.postMessage(payload,transfers);
      }catch(error){finish(signal.aborted?signal.reason:failure());}
    });
  }
  function mux(plan,signal,{start=()=>startWorker('src/stream-mux-worker.mjs'),timeout=20000}={}){
    const transfers=plan.tracks.flatMap(track=>track.resources.map(resource=>resource.bytes.buffer));
    return run(plan.tracks,signal,start,timeout,bytes=>bytes instanceof Uint8Array&&bytes.length>0&&bytes.length<=cap,transfers);
  }
  function muxStaged(plan,signal,{start=()=>startWorker('src/stream-disk-mux-worker.mjs'),timeout=60000}={}){
    return run(plan,signal,start,timeout,bytes=>Number.isSafeInteger(bytes)&&bytes>0&&bytes<=diskCap);
  }
  root.MediaForgeStreamMux=Object.freeze({mux,muxStaged});
  if(typeof module==='object'&&module.exports)module.exports=root.MediaForgeStreamMux;
})(globalThis);
