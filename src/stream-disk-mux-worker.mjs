import init,{StagedMux} from '../vendor/hls-mux/mediaforge_hls_browser_mux.mjs';

const maxTransfer=16*1024*1024;
const totalCap=128*1024*1024;
globalThis.onmessage=async({data:plan})=>{
  globalThis.onmessage=null;
  const handles=[];
  let outcome={ok:false};
  try{
    if(!Number.isSafeInteger(plan?.total)||plan.total<1||plan.total>totalCap||
       plan.tracks?.length!==2||plan.tracks[0]?.kind!=='video'||plan.tracks[1]?.kind!=='audio')
      throw new Error('invalid stage');
    for(const file of [plan.input,plan.fragments,plan.output])
      handles.push(await file.createSyncAccessHandle());
    if(handles[0].getSize()!==plan.total||handles[1].getSize()!==0||handles[2].getSize()!==0)
      throw new Error('unexpected stage size');
    globalThis.mfRead=(slot,offset,buffer)=>{
      const h=handles[slot];
      if(!h||!Number.isSafeInteger(offset)||offset<0||buffer.length>maxTransfer||
         offset>h.getSize()-buffer.length)return -1;
      return h.read(buffer,{at:offset});
    };
    globalThis.mfWrite=(slot,offset,buffer)=>{
      const h=handles[slot];
      if(!h||slot===0||!Number.isSafeInteger(offset)||offset<0||buffer.length>maxTransfer||
         offset>h.getSize()||offset>totalCap-buffer.length)return -1;
      const n=h.write(buffer,{at:offset});
      return n===buffer.length?n:-1;
    };
    await init();
    let mux=new StagedMux(plan.total);
    let size;
    try{
      for(const track of plan.tracks)
        for(const {name,position,length} of [...track.resources,track.manifest])
          mux.add(track.kind==='audio',name,position,length);
      const finished=mux.finish();
      mux=null;
      size=await finished;
    }finally{mux?.free();}
    if(!Number.isSafeInteger(size)||size<1||handles[2].getSize()!==size)
      throw new Error('incomplete output');
    handles[2].flush();
    outcome={ok:true,bytes:size};
  }catch{/* the panel reports one local failure without exposing the source */}
  finally{
    for(const h of handles){
      try{h.close();}catch{outcome={ok:false};}
    }
  }
  globalThis.postMessage(outcome);
};
