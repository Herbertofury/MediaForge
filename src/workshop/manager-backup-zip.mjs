import '../zip-core.js';

const ZIP_LIMIT=4*1024*1024, ENTRY_LIMIT=256*1024, TOTAL_LIMIT=6*1024*1024;
// A full-size local library exported with per-script directory, metadata,
// storage, and original needs 480 entries. Byte and inflation caps stay fixed.
const MAX_ENTRIES=512;
const refuse=()=>Error('Unsupported ZIP layout. Use the local backup converter for this archive.');
function parseZipEntries(buffer){
  if(!(buffer instanceof ArrayBuffer)||buffer.byteLength<22||buffer.byteLength>ZIP_LIMIT)
    throw Error('Choose a script backup ZIP of at most 4 MiB.');
  const bytes=new Uint8Array(buffer),view=new DataView(buffer);
  const u16=p=>view.getUint16(p,true),u32=p=>view.getUint32(p,true);
  const size=bytes.length;
  let end=size-22;
  while(end>=Math.max(0,size-22-65535)){
    if(u32(end)===0x06054b50&&end+22+u16(end+20)===size)break;
    end--;
  }
  if(end<Math.max(0,size-22-65535)||u16(end+4)||u16(end+6))throw refuse();
  const count=u16(end+10),central=u32(end+16),centralSize=u32(end+12);
  if(count<2||u16(end+8)!==count||central+centralSize!==end)throw refuse();
  if(count>MAX_ENTRIES)throw Error(`ZIP exceeds the ${MAX_ENTRIES}-entry limit (folders and companion files count). The local converter has the same limit. Use a smaller backup if available. Nothing was restored.`);

  let offset=central,total=0;
  const entries=new Map(),folders=new Set(),folded=new Set(),ranges=[];
  const decode=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  for(let i=0;i<count;i++){
    if(offset+46>end||u32(offset)!==0x02014b50)throw refuse();
    const flag=u16(offset+8),method=u16(offset+10),checksum=u32(offset+16);
    const compressed=u32(offset+20),plain=u32(offset+24),nameLength=u16(offset+28);
    const attr=u32(offset+38),kind=(attr>>>16)&0xf000,directory=!!(attr&0x10);
    const local=u32(offset+42),next=offset+46+nameLength+u16(offset+30)+u16(offset+32);
    if(!nameLength||nameLength>240||next>end||u16(offset+34)||(flag&~0x0800)||
       (method!==0&&method!==8)||(method===0&&compressed!==plain)||
       (directory?(kind!==0&&kind!==0x4000)||method!==0||plain!==0||checksum!==0:(kind!==0&&kind!==0x8000))||plain>ENTRY_LIMIT||
       (total+=plain)>TOTAL_LIMIT||local+30>central||u32(local)!==0x04034b50)throw refuse();
    const nameBytes=bytes.subarray(offset+46,offset+46+nameLength);
    if(!(flag&0x0800)&&nameBytes.some(b=>b>=0x80))throw refuse();
    const name=decode.decode(nameBytes),key=name.normalize('NFKC').toLowerCase();
    const segments=key.split('/');
    if(directory){if(segments.length!==2||segments.pop()!=='')throw refuse();}
    else if(segments.length>2)throw refuse();
    if(folded.has(segments.join('/'))||segments.some(part=>!part||part==='.'||part==='..'||
       /[/\\:\u0000-\u001f\u007f-\u009f\ufeff]/u.test(part)))throw refuse();
    const start=local+30+nameLength+u16(local+28),stop=start+compressed;
    if(u16(local+6)!==flag||u16(local+8)!==method||u32(local+14)!==checksum||
       u32(local+18)!==compressed||u32(local+22)!==plain||u16(local+26)!==nameLength||
       stop>central||!nameBytes.every((b,j)=>bytes[local+30+j]===b))throw refuse();
    if(directory)folders.add(name.slice(0,-1));
    else entries.set(name,{start,stop,plain,checksum,method});
    ranges.push([local,stop]);folded.add(segments.join('/'));offset=next;
  }
  if(offset!==end)throw refuse();
  ranges.sort((a,b)=>a[0]-b[0]);
  let expected=0;
  for(const [start,stop] of ranges){
    if(start!==expected)throw refuse();
    expected=stop;
  }
  if(expected!==central)throw refuse();
  return {bytes,entries,folders};
}

async function readOriginal(bytes,{start,stop,plain,checksum,method}){
  const compressed=bytes.subarray(start,stop);
  let accepted;
  if(method===0)accepted=compressed.slice();
  else{
    let format;
    try {format=new DecompressionStream('deflate-raw');}
    catch {throw Error('This browser cannot open compressed backup ZIPs. Use the local backup converter.');}
    // Feed small chunks so a malformed stream cannot queue a large burst of
    // decoded data before the size check below sees the next chunk.
    let input=0;
    const stream=new ReadableStream({pull(controller){
      if(input===compressed.length){controller.close();return;}
      const next=Math.min(input+1024,compressed.length);
      controller.enqueue(compressed.subarray(input,next));
      input=next;
    }});
    const reader=stream.pipeThrough(format).getReader();
    accepted=new Uint8Array(plain);
    let written=0;
    try{
      for(;;){
        const {done,value}=await reader.read();
        if(done)break;
        if(value.length>plain-written)throw Error('Backup entry expands beyond its declared size.');
        accepted.set(value,written);
        written+=value.length;
      }
      if(written!==plain)throw Error('Backup entry is incomplete.');
    }finally{await reader.cancel().catch(()=>{});}
  }
  if(globalThis.MediaForgeZipCore.crc32(accepted)!==checksum)throw Error('A backup script checksum did not match.');
  return accepted.buffer;
}

async function greasemonkeyZipOriginals(bytes,entries,dirs,maxCopies,parseManifest,inspectSource){
  if(!dirs.size||dirs.size>maxCopies)throw refuse();
  const primaryCandidates=new Map();
  for(const name of entries.keys()){
    const split=name.indexOf('/');
    if(split<=0)throw refuse();
    const folder=name.slice(0,split);
    if(!dirs.has(folder))throw refuse();
    if(!name.endsWith('.user.js'))continue;
    const matches=primaryCandidates.get(folder);
    if(matches)matches.push(name);
    else primaryCandidates.set(folder,[name]);
  }
  const originals=[];
  for(const folder of dirs){
    const prefix=folder+'/';
    const marker=entries.get(prefix+'.gm.json');
    if(!marker||marker.plain>16384)throw Error('Missing or oversized Greasemonkey script details.');
    const details=parseManifest(await readOriginal(bytes,marker));
    if(!details||Array.isArray(details)||typeof details.enabled!=='boolean')
      throw Error('Invalid Greasemonkey script details.');
    const candidates=primaryCandidates.get(folder)??[];
    const linked=details.downloadUrl!==null;
    let path;
    if(linked){
      if(typeof details.downloadUrl!=='string'||/[\u0000-\u0020\u007f]/u.test(details.downloadUrl))throw refuse();
      const url=new URL(details.downloadUrl);
      if(!['https:','http:'].includes(url.protocol)||url.username||url.password)throw refuse();
      path=prefix+url.pathname.split('/').at(-1);
      if(!candidates.includes(path))throw Error('Greasemonkey source file does not match its recorded URL.');
    }else{
      if(candidates.length!==1)throw Error('A local Greasemonkey primary script is ambiguous.');
      [path]=candidates;
    }
    const map=entries.get(prefix+'.files.json');
    if(map){
      if(map.plain>16384)throw refuse();
      const names=parseManifest(await readOriginal(bytes,map));
      if(!names||typeof names!=='object'||Array.isArray(names)||
         Object.values(names).some(name=>typeof name!=='string'||name===path))
        throw Error('Greasemonkey resource map overlaps a primary file or is invalid.');
    }
    if(details.iconFilename===path)throw Error('Greasemonkey icon overlaps a primary file.');
    const original=await readOriginal(bytes,entries.get(path));
    if(!linked&&path!==prefix+inspectSource(original).name[0]+'.user.js')
      throw Error('Local Greasemonkey filename does not match the declared script name.');
    originals.push(original);
  }
  return {originals,source:'greasemonkey'};
}

export async function managerZipOriginals(buffer,maxCopies,parseManifest,inspectSource){
  const {entries,bytes,folders}=parseZipEntries(buffer);
  const sc=entries.has('scriptcat-config.json'),vm=entries.has('violentmonkey');
  if(folders.size||[...entries.keys()].some(name=>name.includes('/'))){
    if(sc||vm||!parseManifest||!inspectSource)throw refuse();
    return greasemonkeyZipOriginals(bytes,entries,folders,maxCopies,parseManifest,inspectSource);
  }
  if(sc===vm)throw Error('Choose a ScriptCat or Violentmonkey local backup ZIP, or a Greasemonkey 4 export.');
  const names=[...entries.keys()].filter(name=>name.endsWith('.user.js')).sort();
  if(!names.length||names.length>maxCopies)throw Error('Choose a manager backup with 1 to '+maxCopies+' originals.');
  if(sc){
    for(const name of names){
      const prefix=name.slice(0,-8);
      if(!prefix||!entries.has(prefix+'.options.json')||!entries.has(prefix+'.storage.json'))
        throw Error('A ScriptCat script is missing its companion entries.');
    }
  }else{
    const content=await readOriginal(bytes,entries.get('violentmonkey'));
    const manifest=parseManifest(content),scripts=manifest?.scripts;
    if(!scripts||typeof scripts!=='object'||Array.isArray(scripts)||
       Object.keys(scripts).length!==names.length||
       names.some(name=>name.length===8||!Object.hasOwn(scripts,name.slice(0,-8))))
      throw Error('Violentmonkey script files do not match the manifest.');
    for(const name of names){
      const row=scripts[name.slice(0,-8)];
      if(!Number.isSafeInteger(row?.position)||row.position<0||
         (row.config?.enabled!==0&&row.config?.enabled!==1))
        throw Error('A Violentmonkey manifest record is invalid.');
    }
    // The initial lexical sort is the stable tie order.
    names.sort((a,b)=>scripts[a.slice(0,-8)].position-scripts[b.slice(0,-8)].position);
  }
  const originals=[];
  for(const name of names)originals.push(await readOriginal(bytes,entries.get(name)));
  return {originals,source:sc?'scriptcat':'violentmonkey'};
}
