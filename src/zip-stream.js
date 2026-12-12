/* Stored ZIP/ZIP64 streams into a private, temporary file; no remote runtime. */
'use strict';
(function(root){
  const folder='mediaforge-zip-v1';
  const entryPattern=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.zip$/;
  const lockName=name=>folder+':'+name;
  function expectedBytes(response){
    if(!response.ok)throw new Error(response.status+' '+response.statusText);
    const encoding=response.headers?.get('Content-Encoding');
    const encoded=encoding&&encoding.trim().toLowerCase()!=='identity';
    if(response.status===206){
      const range=/^bytes 0-(\d+)\/(\d+)$/i.exec(response.headers.get('Content-Range')||'');
      if(!range||encoded||BigInt(range[1])+1n!==BigInt(range[2]))
        throw new Error('Incomplete or unverifiable HTTP partial response (206).');
      return BigInt(range[2]);
    }
    const length=response.headers?.get('Content-Length');
    return !encoded&&/^\d+$/.test(length||'')?BigInt(length):null;
  }
  function verifiedBody(body, expected){
    if(!body){if(expected!==null&&expected!==0n)throw new Error('HTTP body is missing.'); return undefined;}
    if(expected===null)return body;
    let count=0n;
    return body.pipeThrough(new TransformStream({
      transform(chunk, controller){
        count+=BigInt(chunk.byteLength);
        if(count>expected)throw new Error('HTTP body exceeds its declared complete length.');
        controller.enqueue(chunk);
      },
      flush(){if(count!==expected)throw new Error('HTTP body length does not match its declared complete length.');},
    }));
  }
  async function streamArchive({records,names,fetchRecord,sink,ZipWriter,progress}){
    const abort=new AbortController();
    const pending=new Map();
    const schedule=i=>pending.set(i,Promise.resolve().then(()=>fetchRecord(records[i],abort.signal))
      .then(response=>({response}),error=>({error})));
    let done=0;
    try{
      const writer=new ZipWriter(sink,{level:0,useWebWorkers:false,bufferedWrite:false});
      for(let i=0;i<Math.min(4,records.length);i++)schedule(i);
      for(let i=0;i<records.length;i++){
        const slot=await pending.get(i);pending.delete(i);
        if('error' in slot)throw slot.error;
        const expected=expectedBytes(slot.response);
        const body=verifiedBody(slot.response.body,expected);
        const uncompressedSize=expected!==null&&expected<=BigInt(Number.MAX_SAFE_INTEGER)?Number(expected):undefined;
        await writer.add(names[i],body,{signal:abort.signal,uncompressedSize});
        done++;
        if(i+4<records.length)schedule(i+4);
        progress(done);
      }
      await writer.close();
    }catch(error){
      abort.abort();
      await sink.abort().catch(()=>{});
      const reason=String(error?.message||error);
      if(done===records.length)throw new Error('Could not finish the local archive. No archive was downloaded. '+reason);
      throw new Error('Could not archive selected file '+(done+1)+' of '+records.length+'. No archive was downloaded. '+reason);
    }
  }
  async function removeEntry(dir,name){
    try{await dir.removeEntry(name);}catch(error){if(error?.name!=='NotFoundError')throw error;}
  }
  async function reap(dir,locks){
    for await(const [name,entry] of dir.entries()){
      if(entry.kind!=='file'||!entryPattern.test(name))continue;
      await locks.request(lockName(name),{ifAvailable:true},async lock=>{
        if(lock)await removeEntry(dir,name).catch(()=>{});
      });
    }
  }
  async function withArchive({records,names,fetchRecord,progress,consume}){
    const storage=root.navigator?.storage,locks=root.navigator?.locks,ZipWriter=root.zip?.ZipWriter;
    if(!storage?.getDirectory||!locks||!ZipWriter||!root.crypto?.randomUUID)return false;
    let dir;
    try{dir=await (await storage.getDirectory()).getDirectoryHandle(folder,{create:true});}
    catch(error){if(['SecurityError','NotAllowedError','NotSupportedError','InvalidStateError'].includes(error?.name))return false;throw error;}
    // A prior worker that vanished can leave an orphan. A held per-file lock
    // protects jobs in other tabs through the browser download's terminal state.
    await reap(dir,locks);
    const name=root.crypto.randomUUID()+'.zip';
    return locks.request(lockName(name),async()=>{
      const entry=await dir.getFileHandle(name,{create:true});
      try{
        const sink=await entry.createWritable();
        await streamArchive({records,names,fetchRecord,sink,ZipWriter,progress});
        await consume(await entry.getFile());
        return true;
      }finally{
        // If cleanup is temporarily unavailable, retry the orphan next job.
        await removeEntry(dir,name).catch(()=>{});
      }
    });
  }
  const api={expectedBytes,verifiedBody,streamArchive,withArchive};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  else root.MediaForgeZipStream=api;
})(globalThis);
