(function(root){
  'use strict';
  const cap=16*1024*1024;
  function mux(plan,signal,{start=()=>new Worker(chrome.runtime.getURL('src/stream-mux-worker.mjs'),{type:'module'}),timeout=20000}={}){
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
          if(data?.ok!==true || !(bytes instanceof Uint8Array) || !bytes.length || bytes.length>cap)
            return finish(failure());
          finish(null,bytes);
        };
        worker.onerror=worker.onmessageerror=()=>finish(failure());
        signal.throwIfAborted();
        const transfers=plan.tracks.flatMap(track=>track.resources.map(resource=>resource.bytes.buffer));
        worker.postMessage(plan.tracks,transfers);
      }catch(error){finish(signal.aborted?signal.reason:failure());}
    });
  }
  root.MediaForgeStreamMux=Object.freeze({mux});
  if(typeof module==='object'&&module.exports)module.exports=root.MediaForgeStreamMux;
})(globalThis);
