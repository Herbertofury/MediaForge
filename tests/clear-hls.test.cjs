'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const hls=require('../src/clear-hls.js');
const root='https://media.example.test';
const main=root+'/best.m3u8';
const box=(type,...payload)=>{
  const data=Buffer.concat(payload);
  const header=Buffer.alloc(8);
  header.writeUInt32BE(data.length+8);
  header.write(type,4);
  return Buffer.concat([header,data]);
};
const kind=(value)=>box('trak',box('mdia',box('hdlr',Buffer.alloc(8),Buffer.from(value))));
const init=Buffer.concat([box('ftyp',Buffer.from('isomtest')),box('moov',kind('vide'),kind('soun'))]);
const fragment=(sequence,value='input body')=>{
  const header=Buffer.alloc(8);
  header.writeUInt32BE(sequence,4);
  return Buffer.concat([box('moof',box('mfhd',header)),box('mdat',Buffer.from(value))]);
};
const sample=fragment(1);
const media='#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:1\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:1,\nsegment.m4s\n#EXT-X-ENDLIST';
function fixture(changes={}){
  const hits=[];
  const table={'/best.m3u8':media,'/init.mp4':init,'/segment.m4s':sample,...changes};
  const request=async(url,parameters)=>{
    hits.push(new URL(url).pathname);
    assert.equal(parameters.credentials,'omit');
    assert.equal(parameters.redirect,'error');
    assert.equal(parameters.referrerPolicy,'no-referrer');
    const body=table[hits.at(-1)];
    if(body instanceof Response)return body;
    if(!body)throw new Error('unexpected '+url);
    const bytes=Buffer.from(body);
    return new Response(bytes,{headers:{'Content-Length':bytes.length}});
  };
  return {hits,request};
}
test('browser worker acquires one authorized clear MP4 byte-for-byte',async()=>{
  const {request,hits}=fixture();
  const report=await hls.assemble(main,root+'/watch',{request});
  assert.deepEqual(hits,['/best.m3u8','/init.mp4','/segment.m4s']);
  assert.equal(report.segments,1);
  assert.deepEqual(Buffer.from(await report.blob.arrayBuffer()),Buffer.concat([init,sample]));
});
test('no protected or incomplete movie can be silently published',async()=>{
  const session = [
    [media.replace('#EXTINF:','#EXT-X-KEY:METHOD=AES-128,URI="secret"\n#EXTINF:'),init,sample,1],
    [media.replace('segment.m4s','https://else.invalid/segment.m4s'),init,sample,1],
    [media.replace('#EXT-X-ENDLIST',''),init,sample,1],
    [media,Buffer.concat([init,box('pssh',Buffer.alloc(4))]),sample,2],
    [media,Buffer.concat([box('ftyp',Buffer.from('isomtest')),box('moov',kind('vide'))]),sample,2],
    [media,init,new Response('partial',{status:206,headers:{'Content-Length':7}}),3],
    [media,init,new Response('short',{headers:{'Content-Length':100}}),3],
    [media,init,sample.subarray(0,10),3],
  ];
  for(const [playlist,start,part,expected] of session){
    const {request,hits}=fixture({'/best.m3u8':playlist,'/init.mp4':start,'/segment.m4s':part});
    await assert.rejects(hls.assemble(main,root+'/watch',{request}));
    assert.equal(hits.length,expected,hits.join(','));
  }
});
test('a repeated or skipped movie fragment is never delivered as a complete stream',async()=>{
  const playlist=media.replace('#EXT-X-ENDLIST','#EXTINF:1,\nnext.m4s\n#EXT-X-ENDLIST');
  for(const number of [1,3]){
    const {request,hits}=fixture({'/best.m3u8':playlist,'/next.m4s':fragment(number,'other valid bytes')});
    await assert.rejects(hls.assemble(main,root+'/watch',{request}),/sequence/i);
    assert.deepEqual(hits,['/best.m3u8','/init.mp4','/segment.m4s','/next.m4s']);
  }
  const second=fragment(2,'other bytes');
  const {request}=fixture({'/best.m3u8':playlist,'/next.m4s':second});
  const result=await hls.assemble(main,root+'/watch',{request});
  assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()),Buffer.concat([init,sample,second]));
});
test('sequence validation uses every movie fragment, including multiple fragments in a resource',async()=>{
  const playlist=media.replace('#EXT-X-ENDLIST','#EXTINF:1,\nnext.m4s\n#EXT-X-ENDLIST');
  const {request}=fixture({
    '/best.m3u8':playlist,'/segment.m4s':Buffer.concat([fragment(8),fragment(9)]),'/next.m4s':fragment(10)
  });
  assert.equal((await hls.assemble(main,root+'/watch',{request})).segments,2);
  const empty=Buffer.concat([box('moof',box('free',Buffer.alloc(8))),box('mdat',Buffer.from('valid byte length'))]);
  const repeatedHeader=Buffer.concat([box('moof',box('mfhd',Buffer.from('0000000000000001','hex')),box('mfhd',Buffer.from('0000000000000002','hex'))),box('mdat',Buffer.from('valid byte length'))]);
  const zero=fixture({'/segment.m4s':fragment(0)}).request;
  assert.equal((await hls.assemble(main,root+'/watch',{request:zero})).segments,1);
  for(const bad of [empty,repeatedHeader]){
    const fixtureRequest=fixture({'/segment.m4s':bad}).request;
    await assert.rejects(hls.assemble(main,root+'/watch',{request:fixtureRequest}),/sequence/i);
  }
});
test('foreign origins and other protocols do not start any requests',async()=>{
  const {request,hits}=fixture();
  for(const url of [main.replace('https:','http:'),main.replace('media.','different.'),'file:///asset.m3u8',main+'#skip'])
    await assert.rejects(hls.assemble(url,root+'/watch',{request}));
  assert.deepEqual(hits,[]);
});

test('disk staging stays exclusive and leaves only its designated entry untouched during a busy job',async()=>{
 const {request,hits}=fixture();
 let accessed=false;
 const locks={request:async(name,opts,fn)=>{
    assert.equal(name,'mediaforge-clear-hls-v1');
    assert.equal(opts.ifAvailable,true);
    return fn(null);
 }};
 const storage={getDirectory:async()=>{accessed=true;throw new Error('unexpected storage read');}};
 await assert.rejects(hls.withSave(main,root+'/watch',{request},()=>assert.fail('busy job cannot save'),{locks,storage}),/Another MediaForge/);
 assert.equal(accessed,false);
 assert.deepEqual(hits,[]);
});
test('origin-private storage failure never refetches or downgrades the source',async()=>{
 const {request,hits}=fixture();
 const locks={request:async(_name,_opts,fn)=>fn({})};
 const storage={getDirectory:async()=>{throw new Error('Quota unavailable');}};
 await assert.rejects(hls.withSave(main,root+'/watch',{request},()=>assert.fail('unavailable disk cannot save'),{locks,storage}),/Quota unavailable/);
 assert.deepEqual(hits,[]);
});
