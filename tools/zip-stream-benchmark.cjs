const fs=require('node:fs');
const {Writable}=require('node:stream');
const {once}=require('node:events');
const {performance}=require('node:perf_hooks');
const root=require('node:path').resolve(__dirname,'..');
const core=require(root+'/src/zip-core.js');
const S=require(root+'/src/zip-stream.js');
const {ZipWriter}=require(root+'/vendor/zipjs/zip-core.min.js');
const [mode,out]=process.argv.slice(2);
const n=16,size=8*1024*1024,chunk=64*1024;
const records=Array.from({length:n},(_,i)=>i);
const names=records.map(i=>`media-${i}.bin`);
(async()=>{
 const timer=performance.now();
 const dest=fs.createWriteStream(out,{flags:'wx'});
 if(mode==='disk'){
  await S.streamArchive({records,names,ZipWriter,sink:Writable.toWeb(dest),progress(){},fetchRecord:async i=>{
    let left=size;
    return new Response(new ReadableStream({pull(c){if(left===0){c.close();return;}const bytes=Buffer.alloc(Math.min(chunk,left),i);left-=bytes.length;c.enqueue(bytes);}}),{headers:{'Content-Length':String(size)}});
  }});
 }else{
  const files=records.map(i=>({name:names[i],data:Buffer.alloc(size,i)}));
  const blob=core.buildStoredZip(files);
  for await(const piece of blob.stream()){
    if(!dest.write(piece))await once(dest,'drain');
  }
  const finished=once(dest,'finish');dest.end();await finished;
 }
 console.log(JSON.stringify({mode,ms:performance.now()-timer,peak_kib:process.resourceUsage().maxRSS,size:fs.statSync(out).size}));
})().catch(e=>{console.error(e);process.exitCode=1;});
