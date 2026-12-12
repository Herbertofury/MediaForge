import init,{ClearTrackMux} from '../vendor/hls-mux/mediaforge_hls_browser_mux.mjs';

globalThis.onmessage=async({data:tracks})=>{
  globalThis.onmessage=null;
  let job;
  try{
    if(!Array.isArray(tracks)||tracks.length!==2||tracks[0]?.kind!=='video'||tracks[1]?.kind!=='audio')
      throw new Error('invalid_tracks');
    await init();
    job=new ClearTrackMux(tracks[0].playlist,tracks[1].playlist);
    for(const {kind,resources} of tracks)
      for(const {name,bytes} of resources)job.add(kind==='audio',name,bytes);
    const finished=job.finish();
    job=null;
    const bytes=await finished;
    globalThis.postMessage({ok:true,bytes},[bytes.buffer]);
  }catch{
    job?.free();
    globalThis.postMessage({ok:false});
  }
};
