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
test('one temporary media failure retries the same original and preserves every byte',async()=>{
  const {request}=fixture();
  const hits=[];
  const result=await hls.assemble(main,root+'/watch',{request:async(url,options)=>{
    hits.push(new URL(url).pathname);
    if(url.endsWith('segment.m4s')&&hits.length===3)return new Response('busy',{status:503});
    return request(url,options);
  }});
  assert.deepEqual(hits,['/best.m3u8','/init.mp4','/segment.m4s','/segment.m4s']);
  assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()),Buffer.concat([init,sample]));
});
test('stream retry is bounded and respects access denial, back-off, and manifest failure',async()=>{
  const playlist=media.replace('#EXT-X-ENDLIST','#EXTINF:1,\nnext.m4s\n#EXT-X-ENDLIST');
  for(const [target,status,headers,wanted] of [
    ['/segment.m4s',503,{},2],
    ['/segment.m4s',403,{},1],
    ['/segment.m4s',429,{},1],
    ['/segment.m4s',503,{'Retry-After':'2'},1],
    ['/best.m3u8',503,{},1],
    ['/init.mp4',502,{},1],
  ]){
    const {request}=fixture();
    let hits=0;
    await assert.rejects(hls.assemble(main,root+'/watch',{request:(url,options)=>{
      if(new URL(url).pathname===target){hits++;return new Response('not available',{status,headers});}
      return request(url,options);
    }}));
    assert.equal(hits,wanted,target+' HTTP '+status);
  }
  const {request}=fixture({'/best.m3u8':playlist});
  const paths=[];
  await assert.rejects(hls.assemble(main,root+'/watch',{request:(url,options)=>{
    const name=new URL(url).pathname;
    paths.push(name);
    if((name==='/segment.m4s'&&paths.length===3)||name==='/next.m4s')return new Response('',{status:504});
    return request(url,options);
  }}));
  assert.deepEqual(paths,['/best.m3u8','/init.mp4','/segment.m4s','/segment.m4s','/next.m4s']);
});
test('cancel during the transient pause never attempts the second request',async()=>{
  const controller=new AbortController();
  const {request}=fixture();
  let hits=0;
  await assert.rejects(hls.assemble(main,root+'/watch',{signal:controller.signal,request:(url,options)=>{
    if(url.endsWith('segment.m4s')){
      hits++;
      setTimeout(()=>controller.abort(),20);
      return new Response('',{status:503});
    }
    return request(url,options);
  }}),/abort/i);
  assert.equal(hits,1);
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

test('explicit memory retry never touches denied storage and preserves the same original bytes',async()=>{
  const {request,hits}=fixture();
  let storageChecks=0,lockChecks=0,saves=0;
  const browser={
    locks:{request:async(_name,_options,fn)=>{lockChecks++;return fn({});}},
    storage:{getDirectory:async()=>{storageChecks++;throw new DOMException('Storage refused','SecurityError');}},
  };
  const consume=async result=>{
    saves++;
    assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()),Buffer.concat([init,sample]));
    return result.segments;
  };
  await assert.rejects(hls.withSave(main,root+'/watch',{request},consume,browser),{code:'STREAM_STORAGE_UNAVAILABLE'});
  assert.deepEqual(hits,[]);assert.equal(saves,0);
  assert.equal(await hls.withSave(main,root+'/watch',{request,memoryOnly:true},consume,browser),1);
  assert.equal(storageChecks,1);assert.equal(lockChecks,1);assert.equal(saves,1);
  assert.deepEqual(hits,['/best.m3u8','/init.mp4','/segment.m4s']);
});
function multistream(groups) {
  return ['#EXTM3U','#EXT-X-VERSION:7',...groups,
    '#EXT-X-STREAM-INF:BANDWIDTH=7000000,RESOLUTION=480x270,FRAME-RATE=30,CODECS="avc1.42001e,mp4a.40.2"',
    'preview.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=1700000,RESOLUTION=1280x720,FRAME-RATE=120,CODECS="avc1.42001e,mp4a.40.2",AUDIO="original"',
    'highest.m3u8',
  ].join('\n');
}
const planSplit = rows => hls.inspectSplitMaster(multistream(rows),main,root+'/view');

test('split planner picks highest picture quality and the selected group audio',()=>{
  const answer=planSplit([
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="alternate",NAME="other",DEFAULT=YES,URI="alternate.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="original",NAME="second",DEFAULT=NO,URI="second.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="original",NAME="main",DEFAULT=YES,URI="audio.m3u8"',
  ]);
  assert.deepEqual(answer,{video:root+'/highest.m3u8',audio:root+'/audio.m3u8',width:1280,height:720,fps:120});
});

test('split planning never silently chooses a preview or an ambiguous or foreign audio track',()=>{
  const audio=(name,preferred,uri)=>'#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="original",NAME="'+name+'",DEFAULT='+preferred+',URI="'+uri+'"';
  for(const rows of [[],[audio('one','NO','one.m3u8'),audio('two','NO','two.m3u8')],
    [audio('one','YES','one.m3u8'),audio('two','YES','two.m3u8')],
  ]) assert.throws(()=>planSplit(rows),/unambiguous/);
  assert.throws(()=>planSplit([audio('one','YES','https://other.example/audio.m3u8')]),/outside the original site/);
  assert.throws(()=>planSplit([audio('one','YES','highest.m3u8')]),/outside the supported/);
});

function splitFixture(extra={}){
  const single=k=>Buffer.concat([box('ftyp',Buffer.from('isomtest')),box('moov',kind(k))]);
  return fixture({
    '/best.m3u8':multistream(['#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="original",NAME="Main",DEFAULT=YES,URI="audio.m3u8"']),
    '/highest.m3u8':media.replace('init.mp4','video-init.mp4').replace('segment.m4s','video-segment.m4s'),
    '/audio.m3u8':media.replace('init.mp4','audio-init.mp4').replace('segment.m4s','audio-segment.m4s'),
    '/video-init.mp4':single('vide'),'/audio-init.mp4':single('soun'),
    '/video-segment.m4s':fragment(5),'/audio-segment.m4s':fragment(1),...extra
  });
}
test('split preflight verifies both initializations and keeps source URLs out of the mux input',async()=>{
  const f=splitFixture();const progress=[];
  const result=await hls.prepareSplit(main,root+'/watch',{request:f.request,progress:(done,total)=>progress.push([done,total])});
  assert.deepEqual(f.hits,['/best.m3u8','/highest.m3u8','/audio.m3u8','/video-init.mp4','/audio-init.mp4','/video-segment.m4s','/audio-segment.m4s']);
  assert.deepEqual(result.quality,{width:1280,height:720,fps:120});
  assert.deepEqual(progress,[[1,2],[2,2]]);
  for(const {kind,playlist,resources} of result.tracks){
    assert.match(playlist,new RegExp('init-'+kind+'.m4s'));
    assert.doesNotMatch(playlist,/https:|segment\.m4s/);
    assert.deepEqual(resources.map(x=>x.name),['init-'+kind+'.m4s','chunk-'+kind+'-00001.m4s']);
  }
});
test('split preflight refuses a wrong audio role or a reused fragment before fetching media',async()=>{
  const f=splitFixture({'/audio-init.mp4':init});
  await assert.rejects(hls.prepareSplit(main,root+'/watch',{request:f.request}));
  assert.deepEqual(f.hits,['/best.m3u8','/highest.m3u8','/audio.m3u8','/video-init.mp4','/audio-init.mp4']);
  const shared=splitFixture({'/audio.m3u8':media.replace('init.mp4','audio-init.mp4').replace('segment.m4s','video-segment.m4s')});
  await assert.rejects(hls.prepareSplit(main,root+'/watch',{request:shared.request}),/reuse/);
  assert.deepEqual(shared.hits,['/best.m3u8','/highest.m3u8','/audio.m3u8']);
});

test('split preflight retains nine-digit stream durations without accepting unbounded precision',async()=>{
  const audio = media.replace('init.mp4','audio-init.mp4').replace('segment.m4s','audio-segment.m4s');
  const source = (audio.match(/^#EXTINF:.*$/m)||[])[0];
  assert.ok(source);
  const precise=splitFixture({'/audio.m3u8':audio.replace(source,'#EXTINF:1.024000001,')});
  const result=await hls.prepareSplit(main,root+'/watch',{request:precise.request});
  assert.match(result.tracks[1].playlist, /#EXTINF:1[.]024000001,/);
  const invalid=splitFixture({'/audio.m3u8':audio.replace(source,'#EXTINF:1.0240000001,')});
  await assert.rejects(hls.prepareSplit(main,root+'/watch',{request:invalid.request}));
  assert.deepEqual(invalid.hits,['/best.m3u8','/highest.m3u8','/audio.m3u8']);
});

test('export routes the one selected split stream to the mux without reacquiring it',async()=>{
  const f=splitFixture();
  const expected=Uint8Array.of(0,0,0,12,102,116,121,112,1,2,3,4);
  const result=await hls.assemble(main,root+'/watch',{request:f.request,muxSplit:async(prepared,signal)=>{
    assert.equal(signal.aborted,false);
    assert.deepEqual(prepared.quality,{width:1280,height:720,fps:120});
    assert.deepEqual(prepared.tracks.map(x=>x.kind),['video','audio']);
    return expected;
  }});
  assert.deepEqual(new Uint8Array(await result.blob.arrayBuffer()),expected);
  assert.deepEqual(f.hits,['/best.m3u8','/highest.m3u8','/audio.m3u8','/video-init.mp4','/audio-init.mp4','/video-segment.m4s','/audio-segment.m4s']);
});
test('a failed or canceled split mux produces no download or preview fallback',async()=>{
  for(const cancel of [false,true]){
    const f=splitFixture();
    const controller=new AbortController();
    const muxSplit=async()=>{
      if(cancel){controller.abort();return Uint8Array.of(1);}
      throw new Error('No supported mux output.');
    };
    await assert.rejects(hls.withSave(main,root+'/watch',{request:f.request,muxSplit,signal:controller.signal},()=>assert.fail('must not save'),{}),
      cancel?{name:'AbortError'}:/No supported mux output/);
    assert.equal(f.hits.filter(v=>v==='/best.m3u8').length,1);
    assert.ok(!f.hits.includes('/preview.m3u8'));
  }
});
test('a mux callback is not invoked for an in-band stream and original bytes stay intact',async()=>{
  const f=fixture();
  const result=await hls.assemble(main,root+'/watch',{request:f.request,muxSplit:async()=>assert.fail('must not remux in-band media')});
  assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()),Buffer.concat([init,sample]));
});

function fakeStageFolder() {
  const files=new Map([['control.keep',{blob:new Blob(['unrelated'])}]]);
  const deleted=[];
  const folder={
    async removeEntry(name){
      deleted.push(name);
      if(!files.delete(name))throw new DOMException('missing','NotFoundError');
    },
    async getFileHandle(name){
      if(!files.has(name))files.set(name,{blob:new Blob()});
      const entry=files.get(name);
      return {
        async getFile(){return entry.blob;},
        async createWritable(){
          let chunks=[];
          return {
            async write(bytes){chunks.push(bytes.slice());},
            async close(){entry.blob=new Blob(chunks);chunks=[];},
            async abort(){chunks=[];}
          };
        }
      };
    }
  };
  return {
    files,deleted,
    navigator:{
      locks:{request:async(_name,_options,handle)=>handle({})},
      storage:{getDirectory:async()=>({getDirectoryHandle:async()=>folder})}
    }
  };
}

test('disk split staging gives the mux only exact proven ranges and keeps final bytes alive through the save receipt',async()=>{
  const {navigator,files,deleted}=fakeStageFolder();
  const {request,hits}=splitFixture();
  const expected=Uint8Array.of(0,0,0,12,102,116,121,112,1,2,3,4);
  const actual=await hls.withSave(main,root+'/watch',{request,
    async stagedMux(stage){
      const all=new Uint8Array(await (await stage.input.getFile()).arrayBuffer());
      assert.equal(all.length,stage.total);
      assert.deepEqual(stage.tracks.map(({kind})=>kind),['video','audio']);
      for(const track of stage.tracks){
        const {name,position,length}=track.manifest;
        assert.equal(name,track.kind+'.m3u8');
        const manifest=new TextDecoder().decode(all.subarray(position,position+length));
        assert.match(manifest,/^#EXTM3U/);
        assert.doesNotMatch(manifest,/https:/);
        for(const {name,position,length,bytes} of track.resources){
          assert.equal(bytes,undefined);
          assert.ok(manifest.includes(name));
          assert.equal(all.subarray(position,position+length).length,length);
        }
      }
      const out=await stage.output.createWritable();
      await out.write(expected);await out.close();
      return expected.length;
    }},async result=>{
      assert.ok(files.has('pending-split-output.mp4'));
      assert.deepEqual(new Uint8Array(await result.blob.arrayBuffer()),expected);
      return result.quality;
    },navigator);
  assert.deepEqual(actual,{width:1280,height:720,fps:120});
  assert.equal(hits.filter(p=>p==='/best.m3u8').length,1);
  assert.ok(!hits.includes('/preview.m3u8'));
  assert.deepEqual([...files.keys()],['control.keep']);
  assert.ok(!deleted.includes('control.keep'));
});

test('split disk cancellation or an incomplete worker result removes only owned staging, never saving or falling back',async()=>{
  for(const cancel of [false,true]){
    const {navigator,files}=fakeStageFolder();
    const controller=new AbortController();
    const {request,hits}=splitFixture();
    await assert.rejects(hls.withSave(main,root+'/watch',{request,signal:controller.signal,
      async stagedMux(){
        if(cancel)controller.abort();
        return 9; // empty output file cannot attest to this size
      },
      muxSplit:async()=>assert.fail('must not fall back')
    },()=>assert.fail('must not save'),navigator),cancel?{name:'AbortError'}:/temporary stream copy was incomplete/);
    assert.deepEqual([...files.keys()],['control.keep']);
    assert.ok(!hits.includes('/preview.m3u8'));
  }
});

test('staged split tracks overlap at most one request per track and keep each track ordered',async()=>{
 const {navigator}=fakeStageFolder();
 const video=media.replace('init.mp4','video-init.mp4').replace('segment.m4s','video-segment.m4s').replace('#EXT-X-ENDLIST','#EXTINF:1,\nvideo-next.m4s\n#EXT-X-ENDLIST');
 const audio=media.replace('init.mp4','audio-init.mp4').replace('segment.m4s','audio-segment.m4s').replace('#EXT-X-ENDLIST','#EXTINF:1,\naudio-next.m4s\n#EXT-X-ENDLIST');
 const f=splitFixture({'/highest.m3u8':video,'/audio.m3u8':audio,'/video-next.m4s':fragment(6),'/audio-next.m4s':fragment(2)});
 const active=new Set(), batches=[];
 let peak=0;
 const request=async(url,options)=>{
  const name=new URL(url).pathname;
  if(!/(audio|video)-(segment|next)/.test(name))return f.request(url,options);
  const role=name.slice(1).split('-')[0];
  assert.ok(!active.has(role));
  active.add(role);
  batches.push(name);
  peak=Math.max(peak,active.size);
  await new Promise(resolve=>setTimeout(resolve,10));
  active.delete(role);
  return f.request(url,options);
 };
 await hls.withSave(main,root+'/watch',{request,async stagedMux(stage){
   const sink=await stage.output.createWritable();
   await sink.write(new Uint8Array([1]));await sink.close();return 1;
 }},()=>{},navigator);
 assert.equal(peak,2);
 assert.deepEqual(batches,['/video-segment.m4s','/audio-segment.m4s','/video-next.m4s','/audio-next.m4s']);
});
test('a malformed paired fragment aborts its still-pending sibling and saves nothing',async()=>{
 const {navigator,files}=fakeStageFolder();
 const f=splitFixture({'/video-segment.m4s':sample.subarray(0,10)});
 let siblingAbort=false;
 const request=(url,options)=>{
  if(!url.endsWith('/audio-segment.m4s'))return f.request(url,options);
  return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>{
   siblingAbort=true;
   reject(new DOMException('Aborted','AbortError'));
  },{once:true}));
 };
 await assert.rejects(hls.withSave(main,root+'/watch',{request,async stagedMux(){assert.fail('must not mux');}},()=>assert.fail('must not save'),navigator),/fragment is incomplete|outside the supported/);
 assert.ok(siblingAbort);
 assert.deepEqual([...files.keys()],['control.keep']);
});

test('one clear complete MP4 can be saved from ordered byte ranges with no changes',async()=>{
  const second=fragment(2,'more original bytes');
  const full=Buffer.concat([init,sample,second]);
  const playlist=['#EXTM3U','#EXT-X-VERSION:7','#EXT-X-TARGETDURATION:1',
    '#EXT-X-MAP:URI="archive.mp4",BYTERANGE="'+init.length+'@0"',
    '#EXTINF:1,','#EXT-X-BYTERANGE:'+sample.length+'@'+init.length,'archive.mp4',
    '#EXTINF:1,','#EXT-X-BYTERANGE:'+second.length,'archive.mp4','#EXT-X-ENDLIST'].join('\n');
  const ranges=['bytes=0-'+(init.length-1),'bytes='+init.length+'-'+(init.length+sample.length-1),
    'bytes='+(init.length+sample.length)+'-'+(full.length-1)];
  async function run(text=playlist, tamper){
    const hits=[];
    const request=async(url, opts)=>{
      const pathname=new URL(url).pathname;
      assert.equal(opts.credentials,'omit');
      assert.equal(opts.redirect,'error');
      const range=opts.headers?.Range;
      hits.push([pathname,range]);
      if(pathname==='/best.m3u8')return new Response(text,{headers:{'Content-Length':Buffer.byteLength(text)}});
      assert.equal(pathname,'/archive.mp4');
      assert.equal(range,ranges[hits.length-2]);
      const [,from,to]=/^bytes=(\d+)-(\d+)$/.exec(range).map(Number);
      const body=full.subarray(from,to+1);
      let status=206;
      const headers={'Content-Length':body.length,'Content-Range':'bytes '+from+'-'+to+'/'+full.length,ETag:'"same-source"'};
      if(tamper)status=tamper(hits.length-2,headers)||206;
      return new Response(body,{status,headers});
    };
    return {hits,result:hls.assemble(main,root+'/watch',{request})};
  }
  const accepted=await run();
  assert.deepEqual(Buffer.from(await (await accepted.result).blob.arrayBuffer()),full);
  assert.deepEqual(accepted.hits,[['/best.m3u8',undefined],...ranges.map(range=>['/archive.mp4',range])]);
  for(const bad of [playlist.replace('@0"','@1"'),playlist.replace('@'+init.length,'@'+(init.length+1)),
    playlist.replace('BYTERANGE:'+second.length,'BYTERANGE:'+(second.length-1)+'@'+(init.length+sample.length-1)),
    playlist.replace(/archive\.mp4(?=\n#EXT-X-ENDLIST)/,'other.mp4'),
    playlist.replace('#EXTINF:1,','#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:1,')]){
    const attempt=await run(bad);
    await assert.rejects(attempt.result);
    assert.equal(attempt.hits.length,1);
  }
  for(const mutate of [
    (i,h)=>i===1&&(h.ETag='"new-source"',0),
    (i,h)=>i===0&&(h.ETag='W/"weak"',0),
    (i,h)=>i===0&&(delete h.ETag,0),
    (i,h)=>i===0&&(h['Content-Range']=h['Content-Range'].replace(/\/\d+$/,'/'+(full.length+1)),0),
    (i,h)=>i===0&&(h['Content-Range']='bytes 1-88/'+full.length,0),
    i=>i===1 ? 200 : 0,
  ]){
    const attempt=await run(playlist,mutate);
    await assert.rejects(attempt.result);
    assert.ok(attempt.hits.length<=3);
  }
});

test('an origin returning the complete range source in one response saves only a verified movie',async()=>{
  const last=fragment(2,'end');
  const full=Buffer.concat([init,sample,last]);
  const playlist=['#EXTM3U','#EXT-X-VERSION:7','#EXT-X-TARGETDURATION:1',
    '#EXT-X-MAP:URI="complete.mp4",BYTERANGE="'+init.length+'@0"',
    '#EXTINF:1,','#EXT-X-BYTERANGE:'+sample.length+'@'+init.length,'complete.mp4',
    '#EXTINF:1,','#EXT-X-BYTERANGE:'+last.length,'complete.mp4','#EXT-X-ENDLIST'].join('\n');
  async function run(bytes=full, headers={}){
    const hits=[], progress=[];
    const request=async(url,opts)=>{
      hits.push([new URL(url).pathname,opts.headers?.Range]);
      assert.equal(opts.credentials,'omit');
      assert.equal(opts.redirect,'error');
      if(hits.length===1)return new Response(playlist,{headers:{'Content-Length':Buffer.byteLength(playlist)}});
      assert.equal(hits.length,2);
      const stream=new ReadableStream({start(controller){
        for(let i=0;i<bytes.length;i+=17)controller.enqueue(bytes.subarray(i,i+17));
        controller.close();
      }});
      return new Response(stream,{headers:{'Content-Length':full.length,...headers}});
    };
    return {hits,progress,result:hls.assemble(main,root+'/watch',{request,progress:(done,total)=>progress.push([done,total])})};
  }
  const pass=await run();
  assert.deepEqual(Buffer.from(await (await pass.result).blob.arrayBuffer()),full);
  assert.deepEqual(pass.hits,[['/best.m3u8',undefined],['/complete.mp4','bytes=0-'+(init.length-1)]]);
  assert.deepEqual(pass.progress,[[1,2],[2,2]]);
  for(const [bytes,headers] of [
    [full.subarray(0,-1),{}], [Buffer.concat([full,Buffer.of(1)]),{}],
    [Buffer.concat([init,sample,fragment(4,'end')]),{}],
    [full,{'Content-Length':full.length+1}], [full,{'Content-Range':'bytes 0-5/'+full.length}],
    [full,{'Content-Encoding':'gzip'}], [full,{'Content-Type':'multipart/byteranges; boundary=bad'}],
  ]){
    const bad=await run(bytes,headers);
    await assert.rejects(bad.result);
    assert.equal(bad.hits.length,2);
  }
});

test('missing optional frame rate does not erase a uniquely highest-resolution stream',async()=>{
  const attr='CODECS="avc1.640014,mp4a.40.2"';
  const candidate='#EXT-X-STREAM-INF:BANDWIDTH=650000,RESOLUTION=320x180,'+attr+'\nchosen.m3u8';
  const lower='#EXT-X-STREAM-INF:BANDWIDTH=950000,RESOLUTION=160x90,FRAME-RATE=120,'+attr+'\nunrequested.m3u8';
  const source=(...v)=>['#EXTM3U','#EXT-X-VERSION:7',...v].join('\n');
  const fixtureFor=(payload)=>fixture({'/best.m3u8':payload,'/chosen.m3u8':media});
  for(const payload of [source(candidate),source(lower,candidate),source(candidate,lower.replace('FRAME-RATE=120,',''))]){
    const {request,hits}=fixtureFor(payload);
    const accepted=await hls.assemble(main,root+'/watch',{request});
    assert.deepEqual(accepted.quality,{width:320,height:180,fps:null});
    assert.deepEqual(Buffer.from(await accepted.blob.arrayBuffer()),Buffer.concat([init,sample]));
    assert.deepEqual(hits,['/best.m3u8','/chosen.m3u8','/init.mp4','/segment.m4s']);
  }
  const documented=candidate.replace(attr,'FRAME-RATE=60,'+attr).replace('chosen.m3u8','other.m3u8');
  const uncertain=fixtureFor(source(candidate,documented));
  await assert.rejects(hls.assemble(main,root+'/watch',{request:uncertain.request}),/no reported frame rate/i);
  assert.deepEqual(uncertain.hits,['/best.m3u8']);
  const invalid=fixtureFor(source(candidate.replace(attr,'FRAME-RATE=0,'+attr)));
  await assert.rejects(hls.assemble(main,root+'/watch',{request:invalid.request}),/outside the supported clear MP4/);
  assert.deepEqual(invalid.hits,['/best.m3u8']);
});

test('selects valid average over peak-only bitrate spikes when comparable settings tie',async()=>{
  const profile='CODECS="avc1.640014,mp4a.40.2"';
  const rendition=(file,peak,avg,options={})=>'#EXT-X-STREAM-INF:BANDWIDTH='+peak+
    (avg===null?'':',AVERAGE-BANDWIDTH='+avg)+',RESOLUTION='+String(options.size||'320x180')+
    ',FRAME-RATE='+String(options.fps||60)+','+(options.profile||profile)+'\n'+file+'.m3u8';
  const poor=rendition('spike',8900000,600000);
  const strong=rendition('steady',6000000,5650000);
  const largest=rendition('bigger',5000000,4500000,{size:'640x360',fps:30});
  const faster=rendition('fast',2800000,1200000,{fps:120});
  for(const [rows,expected] of [
    [[poor,strong],'steady'],[[strong,poor],'steady'],
    [[poor,rendition('steady',6000000,null)],'spike'],
    [[poor,rendition('steady',6000000,6000001)],'spike'],
    [[poor,rendition('steady',6000000,'oops')],'spike'],
    [[poor,rendition('steady',6000000,5650000,{profile:'CODECS="avc1.42001e,mp4a.40.2"'})],'spike'],
    [[poor,largest,strong],'bigger'],[[strong,faster,poor],'fast'],
  ]){
    const list=['#EXTM3U','#EXT-X-VERSION:7',...rows].join('\n');
    const f=fixture({'/best.m3u8':list,['/'+expected+'.m3u8']:media});
    const result=await hls.assemble(main,root+'/watch',{request:f.request});
    assert.deepEqual(f.hits,['/best.m3u8','/'+expected+'.m3u8','/init.mp4','/segment.m4s']);
    assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()),Buffer.concat([init,sample]));
  }
});

test('in-band AV1 with no manifest codecs is verified from the clear initialization',async()=>{
  const avc=type=>box(type,Buffer.alloc(78),box(type==='av01'?'av1C':'avcC',Buffer.from([0x81,0,0,0])));
  const audio=type=>box(type,Buffer.alloc(28),box('esds',Buffer.alloc(4)));
  const params=(role,sampleEntry)=>box('trak',box('mdia',box('hdlr',Buffer.alloc(8),Buffer.from(role)),
    box('minf',box('stbl',box('stsd',Buffer.from('0000000000000001','hex'),sampleEntry)))));
  const makeInit=(video='av01',sound='mp4a')=>Buffer.concat([box('ftyp',Buffer.from('isomtest')),
    box('moov',params('vide',avc(video)),params('soun',audio(sound)))]);
  const header='#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-STREAM-INF:BANDWIDTH=240000,RESOLUTION=320x180';
  const inputs=[header+'\nselected.m3u8',header+',CODECS="av01.0.00M.08,mp4a.40.2"\nselected.m3u8'];
  for(const playlist of inputs){
    const start=makeInit();
    const {request,hits}=fixture({'/best.m3u8':playlist,'/selected.m3u8':media,'/init.mp4':start});
    const result=await hls.assemble(main,root+'/watch',{request});
    assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()),Buffer.concat([start,sample]));
    assert.deepEqual(hits,['/best.m3u8','/selected.m3u8','/init.mp4','/segment.m4s']);
    for(const invalid of [makeInit('fake'),makeInit('av01','Opus'),makeInit('encv'),init]){
      const refused=fixture({'/best.m3u8':playlist,'/selected.m3u8':media,'/init.mp4':invalid});
      await assert.rejects(hls.assemble(main,root+'/watch',{request:refused.request}));
      assert.deepEqual(refused.hits,['/best.m3u8','/selected.m3u8','/init.mp4']);
    }
  }
  const mismatch=fixture({'/best.m3u8':inputs[1],'/selected.m3u8':media,'/init.mp4':makeInit('avc1')});
  await assert.rejects(hls.assemble(main,root+'/watch',{request:mismatch.request}),/track format/i);
  assert.deepEqual(mismatch.hits,['/best.m3u8','/selected.m3u8','/init.mp4']);
});

test('a declared clear in-band HEVC track must match its actual sample entry',async()=>{
  const sound=box('mp4a',Buffer.alloc(28),box('esds',Buffer.alloc(4)));
  const track=(role,entry)=>box('trak',box('mdia',box('hdlr',Buffer.alloc(8),Buffer.from(role)),
    box('minf',box('stbl',box('stsd',Buffer.from('0000000000000001','hex'),entry)))));
  function start(type,version=1){
    const config=Buffer.alloc(23);config[0]=version;
    return Buffer.concat([box('ftyp',Buffer.from('isomtest')),box('moov',
      track('vide',box(type,Buffer.alloc(78),box('hvcC',config))),track('soun',sound))]);
  }
  const top=(type)=>'#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-STREAM-INF:BANDWIDTH=380000,RESOLUTION=320x180,CODECS="'+type+'.1.6.L60.90,mp4a.40.2"\nselected.m3u8';
  for(const video of ['hvc1','hev1']){
    const bytes=start(video);
    const options=fixture({'/best.m3u8':top(video),'/selected.m3u8':media,'/init.mp4':bytes});
    const accepted=await hls.assemble(main,root+'/watch',{request:options.request});
    assert.deepEqual(Buffer.from(await accepted.blob.arrayBuffer()),Buffer.concat([bytes,sample]));
    for(const invalid of [start(video==='hvc1'?'hev1':'hvc1'),start(video,0),start('encv')]){
      const refused=fixture({'/best.m3u8':top(video),'/selected.m3u8':media,'/init.mp4':invalid});
      await assert.rejects(hls.assemble(main,root+'/watch',{request:refused.request}));
      assert.deepEqual(refused.hits,['/best.m3u8','/selected.m3u8','/init.mp4']);
    }
  }
});

test('accept bounded grouped constraints emitted by older FFmpeg HEVC masters',async()=>{
  const info=Buffer.alloc(23);info[0]=1;
  const params=(role,sampleEntry)=>box('trak',box('mdia',box('hdlr',Buffer.alloc(8),Buffer.from(role)),
    box('minf',box('stbl',box('stsd',Buffer.from('0000000000000001','hex'),sampleEntry)))));
  const start=Buffer.concat([box('ftyp',Buffer.from('isomtest')),box('moov',
    params('vide',box('hvc1',Buffer.alloc(78),box('hvcC',info))),
    params('soun',box('mp4a',Buffer.alloc(28),box('esds',Buffer.alloc(4)))))]);
  const top=(token)=>'#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-STREAM-INF:BANDWIDTH=391600,RESOLUTION=320x180,CODECS="'+token+',mp4a.40.2"\nselected.m3u8';
  for(const codec of ['hvc1.1.4.L60.B01','hvc1.1.4.L60.B0.1']){
    const accepted=fixture({'/best.m3u8':top(codec),'/selected.m3u8':media,'/init.mp4':start});
    const result=await hls.assemble(main,root+'/watch',{request:accepted.request});
    assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()),Buffer.concat([start,sample]));
  }
  for(const codec of ['hvc1.1.4.L60.0123456789AB.C','hvc1.1.4.L60.BQ1']){
    const refused=fixture({'/best.m3u8':top(codec)});
    await assert.rejects(hls.assemble(main,root+'/watch',{request:refused.request}));
    assert.deepEqual(refused.hits,['/best.m3u8']);
  }
});


test('HEVC HDR needs matching container color metadata with no rendition downgrade',async()=>{
  const hvc=Buffer.alloc(23);hvc[0]=1;
  const sound=box('mp4a',Buffer.alloc(28),box('esds',Buffer.alloc(4)));
  const track=(role,entry)=>box('trak',box('mdia',box('hdlr',Buffer.alloc(8),Buffer.from(role)),
    box('minf',box('stbl',box('stsd',Buffer.from('0000000000000001','hex'),entry)))));
  function start(transfer,primary=9){
    const colr=Buffer.from('6e636c7800090010000900','hex');
    colr.writeUInt16BE(primary,4);colr.writeUInt16BE(transfer,6);
    return Buffer.concat([box('ftyp',Buffer.from('isomtest')),box('moov',
      track('vide',box('hvc1',Buffer.alloc(78),box('hvcC',hvc),box('colr',colr))),track('soun',sound))]);
  }
  const codec='CODECS="hvc1.2.4.L60.90,mp4a.40.2"';
  const top=(range,protect='NONE')=>'#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-STREAM-INF:BANDWIDTH=380000,RESOLUTION=320x180,FRAME-RATE=24,VIDEO-RANGE='+range+',HDCP-LEVEL='+protect+','+codec+'\nselected.m3u8';
  for(const [range,transfer] of [['PQ',16],['HLG',18]]){
    const bytes=start(transfer);
    const options=fixture({'/best.m3u8':top(range),'/selected.m3u8':media,'/init.mp4':bytes});
    const accepted=await hls.assemble(main,root+'/watch',{request:options.request});
    assert.deepEqual(accepted.quality,{width:320,height:180,fps:24,videoRange:range});
    assert.deepEqual(Buffer.from(await accepted.blob.arrayBuffer()),Buffer.concat([bytes,sample]));
    for(const invalid of [start(1),start(transfer,1),start(transfer===16?18:16)]){
      const refused=fixture({'/best.m3u8':top(range),'/selected.m3u8':media,'/init.mp4':invalid});
      await assert.rejects(hls.assemble(main,root+'/watch',{request:refused.request}),/color metadata/i);
      assert.deepEqual(refused.hits,['/best.m3u8','/selected.m3u8','/init.mp4']);
    }
  }
  const protectedMaster=fixture({'/best.m3u8':top('PQ','TYPE-1')});
  await assert.rejects(hls.assemble(main,root+'/watch',{request:protectedMaster.request}));
  assert.deepEqual(protectedMaster.hits,['/best.m3u8']);
  const tie=fixture({'/best.m3u8':top('PQ')+'\n'+top('SDR').split('\n').slice(2).join('\n').replace('selected.m3u8','other.m3u8')});
  await assert.rejects(hls.assemble(main,root+'/watch',{request:tie.request}),/color range|video ranges/i);
  assert.deepEqual(tie.hits,['/best.m3u8']);
});

test('DASH acquisition binds reviewed resources to the open origin and never downloads a decoy',async()=>{
  const address=root+'/dash.mpd', d=(init,media)=>({init,media:[media],scale:1000,timeline:[[0,1000,0]]});
  const plan={width:1280,height:720,fps:120,video:d('v-init.mp4','v-seg.m4s'),audio:d('a-init.mp4','a-seg.m4s')};
  const source='<MPD validFixture="owned"/>';
  const assets={
    '/dash.mpd':source,
    '/v-init.mp4':Buffer.concat([box('ftyp',Buffer.from('isomtest')),box('moov',kind('vide'))]),
    '/a-init.mp4':Buffer.concat([box('ftyp',Buffer.from('isomtest')),box('moov',kind('soun'))]),
    '/v-seg.m4s':sample,
    '/a-seg.m4s':sample,
  };
  const fakeMux=async({tracks})=>{
    assert.deepEqual(tracks.map(t=>[t.kind,...t.resources.map(x=>x.name)]),
      [['video','init-video.m4s','chunk-video-00001.m4s'],['audio','init-audio.m4s','chunk-audio-00001.m4s']]);
    return Uint8Array.of(1,2,3);
  };
  const allowed=fixture(assets);
  const result=await hls.assemble(address,root+'/watch',{format:'DASH',request:allowed.request,muxSplit:fakeMux,
    planDash:async input=>{assert.equal(Buffer.from(input).toString(),source);return plan;}});
  assert.deepEqual(result.quality,{width:1280,height:720,fps:120});
  assert.deepEqual(allowed.hits,['/dash.mpd','/v-init.mp4','/a-init.mp4','/v-seg.m4s','/a-seg.m4s']);
  for(const invalid of [
    {...plan,audio:d('https://other.test/a-init.mp4','a-seg.m4s')},
    {...plan,audio:d('../a-init.mp4','a-seg.m4s')},
    {...plan,audio:d('v-init.mp4','a-seg.m4s')},
    {...plan,audio:{...plan.audio,timeline:[[0,1000,1]]}},
    {...plan,audio:{...plan.audio,timeline:[[1,1000,0]]}},
  ]){
    const denied=fixture(assets);
    await assert.rejects(hls.assemble(address,root+'/watch',{format:'DASH',request:denied.request,muxSplit:fakeMux,
      planDash:async()=>invalid}));
    assert.deepEqual(denied.hits,['/dash.mpd']);
  }
});
