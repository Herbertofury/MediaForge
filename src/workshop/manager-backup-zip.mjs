import '../zip-core.js';

const ZIP_LIMIT=4*1024*1024, ENTRY_LIMIT=256*1024, TOTAL_LIMIT=6*1024*1024;
const MAX_ENTRIES=48;
const refuse=()=>Error('Unsupported ZIP layout. Use the local backup converter for this archive.');
function parseRootEntries(buffer){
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
  if(count<2||count>MAX_ENTRIES||u16(end+8)!==count||central+centralSize!==end)throw refuse();

  let offset=central,total=0;
  const entries=new Map(),folded=new Set(),ranges=[];
  const decode=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  for(let i=0;i<count;i++){
    if(offset+46>end||u32(offset)!==0x02014b50)throw refuse();
    const flag=u16(offset+8),method=u16(offset+10),checksum=u32(offset+16);
    const compressed=u32(offset+20),plain=u32(offset+24),nameLength=u16(offset+28);
    const attr=u32(offset+38),kind=(attr>>>16)&0xf000;
    const local=u32(offset+42),next=offset+46+nameLength+u16(offset+30)+u16(offset+32);
    if(!nameLength||nameLength>240||next>end||u16(offset+34)||(flag&~0x0800)||
       (method!==0&&method!==8)||(method===0&&compressed!==plain)||
       (attr&0x10)||(kind!==0&&kind!==0x8000)||plain>ENTRY_LIMIT||
       (total+=plain)>TOTAL_LIMIT||local+30>central||u32(local)!==0x04034b50)throw refuse();
    const nameBytes=bytes.subarray(offset+46,offset+46+nameLength);
    if(!(flag&0x0800)&&nameBytes.some(b=>b>=0x80))throw refuse();
    const name=decode.decode(nameBytes),key=name.normalize('NFKC').toLowerCase();
    if(key==='.'||key==='..'||folded.has(key)||/[/\\:\u0000-\u001f\u007f-\u009f\ufeff]/u.test(key))
      throw refuse();
    const start=local+30+nameLength+u16(local+28),stop=start+compressed;
    if(u16(local+6)!==flag||u16(local+8)!==method||u32(local+14)!==checksum||
       u32(local+18)!==compressed||u32(local+22)!==plain||u16(local+26)!==nameLength||
       stop>central||!nameBytes.every((b,j)=>bytes[local+30+j]===b))throw refuse();
    entries.set(name,{start,stop,plain,checksum,method});
    ranges.push([local,stop]);folded.add(key);offset=next;
  }
  if(offset!==end)throw refuse();
  ranges.sort((a,b)=>a[0]-b[0]);
  let expected=0;
  for(const [start,stop] of ranges){
    if(start!==expected)throw refuse();
    expected=stop;
  }
  if(expected!==central)throw refuse();
  return {bytes,entries};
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

export async function managerZipOriginals(buffer,maxCopies,parseManifest){
  const {entries,bytes}=parseRootEntries(buffer);
  const sc=entries.has('scriptcat-config.json'),vm=entries.has('violentmonkey');
  if(sc===vm)throw Error('Choose a ScriptCat or Violentmonkey local backup ZIP. Other ZIPs need conversion.');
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
