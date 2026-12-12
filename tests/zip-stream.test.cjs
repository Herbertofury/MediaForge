const test=require('node:test');
const assert=require('node:assert/strict');
const {ZipWriter,ZipReader,Uint8ArrayReader,Uint8ArrayWriter}=require('../vendor/zipjs/zip-core.min.js');
const Z=require('../src/zip-stream.js');

const complete=(value,headers={})=>new Response(Uint8Array.of(value),{headers});
async function archive(records,fetchRecord){
 const chunks=[], progress=[];
 const sink=new WritableStream({write(chunk){chunks.push(Buffer.from(chunk));}});
 await Z.streamArchive({records,names:records.map(x=>x+'.bin'), fetchRecord,
   sink, ZipWriter,progress:count=>progress.push(count)});
 const bytes=Buffer.concat(chunks);
 const reader=new ZipReader(new Uint8ArrayReader(bytes));
 try{
   const results=[];
   for(const e of await reader.getEntries())results.push([e.filename,...await e.getData(new Uint8ArrayWriter(),{checkSignature:true})]);
   return {results,progress,bytes};
 }finally{await reader.close();}
}

test('disk writer retains every ordered item and starts at most four requests ahead of writes',async()=>{
 const records=[1,2,3,4,5,6,7,8],started=[];
 let release;
 const wait=new Promise(resolve=>release=resolve);
 const promise=archive(records,async n=>{started.push(n);if(n===1)await wait;return complete(n,{'Content-Length':'1'});});
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(started,[1,2,3,4]);release();
 const run=await promise;
 assert.deepEqual(run.results,records.map(n=>[n+'.bin',n]));
 assert.deepEqual(run.progress,records);
});

test('known-size inputs stay ZIP32; unknown length can use ZIP64 without losing payload',async()=>{
 const known=await archive([1],async()=>complete(1,{'Content-Length':'1'}));
 const unknown=await archive([1],async()=>complete(1));
 assert.ok(known.bytes.readUInt16LE(4)<45);
 assert.equal(unknown.bytes.readUInt16LE(4),45);
 assert.equal(unknown.bytes.readUInt32LE(18),0xffffffff);
 assert.deepEqual(unknown.results,known.results);
});

test('206 requires an identity full representation; both underflow and overflow fail',async()=>{
 const from=(range,value=Uint8Array.of(7))=>new Response(value,{status:206,headers:{'Content-Range':range}});
 assert.deepEqual((await archive([7],async()=>from('bytes 0-0/1'))).results,[['7.bin',7]]);
 await assert.rejects(archive([7],async()=>from('bytes 0-0/2')),/partial response/);
 await assert.rejects(archive([7],async()=>from('bytes 0-1/2')),/declared complete length/);
 await assert.rejects(archive([7],async()=>from('bytes 0-0/1',Uint8Array.of(7,8))),/exceeds/);
});

test('encoded response accepts decoded bytes without comparing wire Content-Length',async()=>{
 const result=await archive([1],async()=>complete(1,{'Content-Encoding':'gzip','Content-Length':'21'}));
 assert.deepEqual(result.results,[['1.bin',1]]);
});

test('failed archive aborts outstanding fetches, never closes its output as a complete archive',async()=>{
 const sinks=[],signals=[];
 const sink=new WritableStream({write(){},close(){sinks.push('closed');},abort(){sinks.push('aborted');}});
 await assert.rejects(Z.streamArchive({records:[1,2],names:['a','b'],sink,ZipWriter,
   fetchRecord:async(n,signal)=>{signals.push(signal);return n===1?new Response('',{status:403}):complete(n);},
   progress:()=>assert.fail('cannot report failed media complete')}),/No archive was downloaded/);
 assert.ok(signals.length===2&&signals.every(s=>s.aborted));
 assert.deepEqual(sinks,['aborted']);
});
