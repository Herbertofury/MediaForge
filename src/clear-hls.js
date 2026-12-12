'use strict';

(function init(root) {
  const MAX = 64 * 1024 * 1024;
  const DISK_MAX = 512 * 1024 * 1024;
  const SPLIT_INPUT_MAX = 15 * 1024 * 1024;
  const DISK_SPLIT_MAX = 128*1024*1024;
  const STAGE_DIRECTORY = 'mediaforge-clear-hls-v1';
  const STAGE_FILE = 'pending.mp4';
  const META = 2 * 1024 * 1024;
  const LIMIT = 384;
  const UNSUPPORTED = 'This playlist is outside the supported clear MP4 format. Nothing was saved.';
  const fail = reason => { throw new Error(reason || UNSUPPORTED); };

  function source(raw, page, format='HLS') {
    if (typeof raw !== 'string' || raw.length > 4096) fail();
    const url = new URL(raw);
    const approved = new URL(page);
    if (url.origin !== approved.origin || url.username || url.password || url.hash ||
        !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1','[::1]'].includes(url.hostname))) ||
        !(format==='HLS'?/\.m3u8$/i:format==='DASH'?/\.mpd$/i:/a^/).test(url.pathname)) fail('Only a playlist from the open pageâ€™s own origin can be saved here.');
    return url;
  }

  function child(raw, anchor) {
    if (!raw || raw.length > 1024 || /[\x00-\x20\x7f\\]/.test(raw)) fail();
    const url = new URL(raw, anchor);
    if (url.origin !== anchor.origin || url.username || url.password || url.hash) fail('The playlist points outside the original site.');
    return url;
  }

  function lines(text) {
    if (text.length > 256 * 1024 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) fail();
    const rows = text.split(/\r?\n/).filter(Boolean);
    if (rows.shift() !== '#EXTM3U' || rows.length > 3 * LIMIT + 32) fail();
    return rows;
  }

  function attrs(value) {
    const result = new Map();
    const re = /([A-Z0-9-]+)=("[^"\r\n]*"|[^",\s]+)(,|$)/gy;
    let offset = 0;
    for (let part; (part = re.exec(value));) {
      const [, key, raw, delimiter] = part;
      if (result.has(key) || (delimiter && re.lastIndex === value.length)) fail();
      result.set(key, raw.startsWith('"') ? raw.slice(1,-1) : raw);
      offset = re.lastIndex;
    }
    if (!result.size || offset !== value.length) fail();
    return result;
  }

  function master(rows, at, allowSplit = false) {
    const choices = [];
    const audioGroups = new Map();
    let current = null;
    const seen = new Set();
    for (const row of rows) {
      if (allowSplit && !current && row.startsWith('#EXT-X-MEDIA:')) {
        const a = attrs(row.slice(13));
        if ([...a.keys()].some(k => !['TYPE','GROUP-ID','NAME','DEFAULT','AUTOSELECT','URI','LANGUAGE','CHANNELS'].includes(k)) ||
            a.get('TYPE') !== 'AUDIO' || !/^[a-z0-9_.-]{1,64}$/i.test(a.get('GROUP-ID') || '') ||
            !a.get('NAME') || a.get('NAME').length > 128 || !/^(YES|NO)$/.test(a.get('DEFAULT') || 'NO') ||
            !/^(YES|NO)$/.test(a.get('AUTOSELECT') || 'NO')) fail();
        const group = a.get('GROUP-ID');
        if (!audioGroups.has(group)) {
          if (audioGroups.size >= 16) fail();
          audioGroups.set(group, []);
        }
        const entries = audioGroups.get(group);
        const url = child(a.get('URI'), at);
        if (entries.length >= 16 || entries.some(x => x.name === a.get('NAME') || x.url.href === url.href)) fail();
        entries.push({name:a.get('NAME'),url,preferred:a.get('DEFAULT') === 'YES'});
      } else if (row.startsWith('#EXT-X-STREAM-INF:') && !current) {
        const a = attrs(row.slice(18));
        const allowed = ['BANDWIDTH','AVERAGE-BANDWIDTH','CODECS','RESOLUTION','FRAME-RATE','VIDEO-RANGE','HDCP-LEVEL',...(allowSplit ? ['AUDIO'] : [])];
        if ([...a.keys()].some(k => !allowed.includes(k))) fail();
        const size = /^(\d{1,5})x(\d{1,5})$/.exec(a.get('RESOLUTION') || '');
        const fps = a.get('FRAME-RATE');
        const bandwidth = a.get('BANDWIDTH') || '';
        const average = a.get('AVERAGE-BANDWIDTH') || '';
        const declared = a.get('CODECS');
        const videoRange=a.get('VIDEO-RANGE')??null;
        const hdcp=a.get('HDCP-LEVEL')??'NONE';
        if(hdcp!=='NONE')fail('Protected streams are not supported.');
        if(videoRange!==null&&!['SDR','PQ','HLG'].includes(videoRange))fail();
        const avc=/^(?:avc[13]\.[a-f0-9]{6},mp4a\.40\.2|mp4a\.40\.2,avc[13]\.[a-f0-9]{6})$/i.test(declared||'');
        const av1Token=/^av01\.[0-2]\.(?:0\d|1\d|2[0-3])[MH]\.(?:08|10|12)$/;
        const codecs=(declared||'').split(',');
        // FFmpeg versions can group the trailing constraint bytes (e.g.
        // B01 instead of B0.1). Bound the whole field and verify hvcC below.
        const hevcToken=/^(?:hvc1|hev1)\.[ABC]?\d{1,2}\.[0-9a-f]{1,8}\.[LH][1-9]\d{0,2}(?:\.[0-9a-f]{1,12}){0,6}$/i;
        const hevc=x=>hevcToken.test(x)&&x.split('.').slice(4).join('').length<=12;
        const video=codecs.length===2&&codecs.includes('mp4a.40.2')?
          codecs.find(x=>av1Token.test(x)||hevc(x)):null;
        // The byte-copy route can verify in-band codec entries without asking
        // the H.264/AAC split-track muxer to handle another format.
        const trackProof=declared===undefined?'infer':video?.slice(0,4).toLowerCase()||null;
        const wantsHdr=videoRange==='PQ'||videoRange==='HLG';
        if(wantsHdr&&(!['hvc1','hev1','av01'].includes(trackProof)||a.has('AUDIO')))fail();
        if (!size || (fps!==undefined&&(!/^\d{1,3}(\.\d{1,3})?$/.test(fps)||+fps<1||+fps>480)) ||
            !/^[1-9]\d{0,9}$/.test(bandwidth) || (!avc&&(!trackProof||a.has('AUDIO')))) fail();
        const width = +size[1], height = +size[2];
        if (width < 1 || width > 16384 || height < 1 || height > 16384) fail();
        if (a.has('AUDIO') && !/^[a-z0-9_.-]{1,64}$/i.test(a.get('AUDIO'))) fail();
        const averageBandwidth=/^[1-9]\d{0,9}$/.test(average)&&+average<=+bandwidth?+average:null;
        const codecKey=declared===undefined?null:codecs.map(value=>value.toLowerCase()).sort().join(',');
        current = {width,height,fps:fps===undefined?null:+fps,bandwidth:+bandwidth,averageBandwidth,codecKey,trackProof,videoRange};
        if (a.has('AUDIO')) current.audioGroup = a.get('AUDIO');
      } else if (!row.startsWith('#') && current) {
        const url = child(row, at);
        if (seen.has(url.href) || choices.length >= 20) fail();
        seen.add(url.href);
        choices.push({...current,url});
        current = null;
      } else if (current || !/^#EXT-X-(?:VERSION:[1-7]|INDEPENDENT-SEGMENTS)$/.test(row)) fail();
    }
    if (current || !choices.length) fail();
    const area = Math.max(...choices.map(v=>v.width*v.height));
    const top = choices.filter(v=>v.width*v.height===area);
    // FRAME-RATE is optional. A uniquely largest variant is still a clear
    // choice, but don't invent a cadence or silently prefer an uncertain tie.
    if(top.length>1&&top.some(v=>v.fps===null))
      fail('The highest-resolution choices are tied and at least one has no reported frame rate. Nothing was saved.');
    const bestFps=Math.max(...top.map(v=>v.fps??0));
    const tied=top.filter(v=>(v.fps??0)===bestFps);
    const first=tied[0];
    if(tied.some(other=>other.videoRange!==first.videoRange))
      fail('The highest-resolution choices use different or unreported color ranges. Nothing was saved.');
    if(tied.slice(1).some(other=>other.trackProof!==first.trackProof||other.trackProof==='infer'))
      fail('The highest-resolution choices use different or unreported codecs. Nothing was saved.');
    // HLS BANDWIDTH reports the peak segment rate, not the typical rate.
    // Only compare the optional averages on equivalent declared media, and
    // never mix average and peak values in one ranking.
    const useAverage=tied.length>1&&tied.every(other=>other.averageBandwidth!==null&&
      other.width===first.width&&other.height===first.height&&other.codecKey===first.codecKey&&
      other.audioGroup===first.audioGroup);
    const choice=tied.sort((a,b)=>(useAverage?b.averageBandwidth-a.averageBandwidth:0)||b.bandwidth-a.bandwidth)[0];
    if (!choice.audioGroup) return choice;
    const entries = audioGroups.get(choice.audioGroup) || [];
    const defaults = entries.filter(x => x.preferred);
    const selected = defaults.length === 1 ? defaults[0] : defaults.length === 0 && entries.length === 1 ? entries[0] : null;
    if (!selected) fail('The highest-quality stream has no unambiguous audio track. Nothing was saved.');
    if (selected.url.href === choice.url.href) fail();
    return {...choice,audioUrl:selected.url};
  }

  // Pure planning only. The browser download path remains unchanged until the
  // split muxer passes its independent packaging and fidelity checks.
  function inspectSplitMaster(text,raw,page) {
    const at=source(raw,page);
    const choice=master(lines(text),at,true);
    if (!choice.audioUrl) fail('The highest-quality stream does not declare separate audio.');
    return {video:choice.url.href,audio:choice.audioUrl.href,width:choice.width,height:choice.height,fps:choice.fps};
  }

  function byteSpan(value, offset) {
    const parsed=/^([1-9]\d{0,8})(?:@(0|[1-9]\d{0,8}))?$/.exec(value);
    if(!parsed || (parsed[2]!==undefined && Number(parsed[2])!==offset)) fail();
    return {offset,end:offset+Number(parsed[1])};
  }

  function media(rows, at, allowByteRange=false) {
    let init, target, version, duration = false, total = 0, initRange, partRange, offset=0;
    const segments = [], durations=[], ranges=[];
    const known = new Set();
    if (rows.pop() !== '#EXT-X-ENDLIST') fail('Only finished on-demand playlists are supported.');
    for (const row of rows) {
      // Stop on unsupported declarations rather than guessing at an alternate.
      if (row.startsWith('#EXT-X-MAP:') && !init && !duration) {
        const a = attrs(row.slice(11));
        if (!a.has('URI') || [...a.keys()].some(k=>k!=='URI'&&(k!=='BYTERANGE'||!allowByteRange))) fail();
        init = child(a.get('URI'), at);
        if(a.has('BYTERANGE')){
          initRange=byteSpan(a.get('BYTERANGE'),0);
          offset=initRange.end;
          if(offset>META) fail();
        }
      } else if (row.startsWith('#EXTINF:') && init && !duration) {
        const length = /^#EXTINF:([0-9]{1,4}(?:\.[0-9]{1,9})?),[^\r\n]{0,160}$/.exec(row);
        if (!length || +length[1] <= 0 || +length[1] > 120) fail();
        duration = true;
        durations.push(length[1]);
        total += +length[1];
      } else if (duration && initRange && !partRange && row.startsWith('#EXT-X-BYTERANGE:')) {
        // The first media slice must name its offset: the initialization map
        // alone cannot establish an implicit preceding media byte range.
        const value=row.slice('#EXT-X-BYTERANGE:'.length);
        if(!ranges.length&&!value.includes('@')) fail();
        partRange=byteSpan(value,offset);
        if(partRange.end-offset>16*1024*1024 || partRange.end>DISK_MAX) fail();
      } else if (duration && !row.startsWith('#')) {
        const url = child(row, at);
        if (segments.length >= LIMIT || total > 1800) fail();
        if(initRange){
          if(!partRange || init.href!==url.href) fail();
          ranges.push(partRange);
          offset=partRange.end;
          partRange=undefined;
        } else {
          if(known.has(url.href) || init.href===url.href) fail();
          known.add(url.href);
        }
        segments.push(url);
        duration = false;
      } else if (!duration && !init && /^#EXT-X-VERSION:[6-7]$/.test(row) && !version) {
        version = true;
      } else if (!duration && !init && /^#EXT-X-TARGETDURATION:[1-9]\d{0,2}$/.test(row) && !target) {
        target = true;
      } else if (duration || init || !/^#EXT-X-(?:MEDIA-SEQUENCE:\d{1,12}|PLAYLIST-TYPE:VOD|INDEPENDENT-SEGMENTS)$/.test(row)) fail();
    }
    if (duration || !init || !segments.length || !version || !target) fail();
    return {init,segments,durations,initRange,ranges,rangeLength:offset};
  }

  const label = (buf, at) => String.fromCharCode(...buf.subarray(at,at+4));
  const metadataHasProtection = (bytes, start, end, view) => {
    const fourcc = new Set([0x70737368,0x73696e66,0x74656e63,0x656e6376,0x656e6361,0x73656e63,0x7361697a,0x7361696f]);
    for (let i=start; i+4<=end; i++) if (fourcc.has(view.getUint32(i))) return true;
    return false;
  };

  function checkPart(bytes, init, previousSequence = null, role = null, proof = null, expectedRange = null) {
    const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    function boxes(start,end,visitor) {
      for (let i=start; i<end;) {
        if (end-i<8) fail('An MP4 fragment ended before its box header.');
        const size = view.getUint32(i);
        const type = label(bytes,i+4);
        const header = size===1 ? 16 : 8;
        if (end-i<header) fail();
        const span = size===1 ? Number(view.getBigUint64(i+8)) : size;
        if (!Number.isSafeInteger(span) || span<header || span>end-i) fail('An MP4 fragment is incomplete.');
        visitor(type,i+header,i+span);
        i += span;
      }
    }
    let pending = false, done = false, sequence = previousSequence;
    const kinds = new Set();
    let trackCount=0;
    const formats=new Map(), color=new Map();
    function readTrack(start,end){
      let kind, sample, nclx;
      boxes(start,end,(type,a,b)=>{
        if(type==='hdlr'&&b-a>=12){
          if(proof&&kind!==undefined) fail();
          kind=label(bytes,a+8);
          kinds.add(kind);
        }
        if(proof&&type==='minf')boxes(a,b,(u,c,d)=>{
          if(u==='stbl')boxes(c,d,(v,e,f)=>{
            if(v!=='stsd')return;
            if(sample||f-e<8||view.getUint32(e)!==0||view.getUint32(e+4)!==1)fail();
            boxes(e+8,f,(codec,start,end)=>{
              if(sample)fail();
              const info=codec==='mp4a'?[28,'esds',4]:codec==='av01'?[78,'av1C',4]:
                (codec==='avc1'||codec==='avc3')?[78,'avcC',4]:
                (codec==='hvc1'||codec==='hev1')?[78,'hvcC',23]:null;
              if(!info||end-start<info[0])fail('The MP4 track format could not be verified. Nothing was saved.');
              let config=false;
              boxes(start+info[0],end,(name,x,y)=>{
                if(expectedRange&&name==='colr'&&codec!=='mp4a'){
                  if(nclx||y-x!==11||label(bytes,x)!=='nclx')
                    fail('The HDR color metadata could not be verified. Nothing was saved.');
                  nclx=[view.getUint16(x+4),view.getUint16(x+6),view.getUint16(x+8)];
                }
                if(name!==info[1])return;
                if(config||y-x<info[2]||(name==='hvcC'&&bytes[x]!==1))fail();
                config=true;
              });
              if(!config)fail('The MP4 track format could not be verified. Nothing was saved.');
              sample=codec;
            });
            if(!sample)fail();
          });
        });
      });
      if(proof){
        if(!kind||!sample||formats.has(kind))fail('The MP4 track format could not be verified. Nothing was saved.');
        formats.set(kind,sample);
        if(nclx)color.set(kind,nclx);
      }
    }
    boxes(0,bytes.length,(type,start,end) => {
      if (type === 'pssh') fail('Protected streams are not supported.');
      if (init) {
        if (type==='ftyp' && !pending && !done && end-start>=8) pending = true;
        else if (type==='moov' && pending && !done && end-start<=META) {
          if (metadataHasProtection(bytes,start,end,view)) fail('Protected streams are not supported.');
          boxes(start,end,(t,a,b) => {
            if (t==='trak') {
              trackCount++;
              boxes(a,b,(u,c,d) => {
                if (u==='mdia') readTrack(c,d);
              });
            }
          });
          done = true;
        } else if (!['free','skip'].includes(type)) fail();
      } else {
        if (type==='moof' && !pending && end-start>0 && end-start<=META) {
          if (metadataHasProtection(bytes,start,end,view)) fail('Protected streams are not supported.');
          // Distinct playlist URLs can still send the same valid fragment or
          // skip a fragment. Keep the movie's sequence across every resource.
          let next = null;
          boxes(start,end,(t,a,b) => {
            if (t!=='mfhd') return;
            if (next!==null || b-a!==8 || view.getUint32(a)!==0)
              fail('The MP4 fragment sequence could not be verified. Nothing was saved.');
            next = view.getUint32(a+4);
          });
          if (next===null || (sequence!==null && next!==sequence+1))
            fail('The MP4 fragment sequence is missing, repeated, or out of order. Nothing was saved.');
          sequence = next;
          pending = true;
        } else if (type==='mdat' && pending && end-start>0) {
          pending = false; done = true;
        } else if (pending || !['free','skip','styp','sidx','emsg','prft'].includes(type)) fail();
      }
    });
    const validInit = role ? trackCount===1 && kinds.size===1 && kinds.has(role) : kinds.has('vide') && kinds.has('soun');
    if (!done || (init ? !validInit : pending)) fail();
    if(init&&proof&&(trackCount!==2||formats.size!==2||formats.get('soun')!=='mp4a'||
        !(proof==='infer'?['av01','avc1','avc3','hvc1','hev1'].includes(formats.get('vide')):formats.get('vide')===proof)))
      fail('The MP4 track format does not match a supported clear stream. Nothing was saved.');
    if(init&&expectedRange){
      const [primaries,transfer,matrix]=color.get('vide')||[];
      if(primaries!==9||matrix!==9||transfer!==(expectedRange==='PQ'?16:18))
        fail('The HDR color metadata does not match the declared range. Nothing was saved.');
    }
    return sequence;
  }

  async function verifyWhole(reader, plan, write, progress, signal, proof, expectedRange) {
    const ends=[plan.initRange.end,...plan.ranges.map(span=>span.end)];
    let part=0, filled=0, sequence=null, bytes=new Uint8Array(ends[0]);
    try {
      for(;;){
        const {value,done}=await reader.read();
        signal.throwIfAborted();
        if(done)break;
        for(let offset=0;offset<value.byteLength;){
          if(!bytes)fail('The stream exceeded its declared length.');
          const n=Math.min(bytes.length-filled,value.byteLength-offset);
          bytes.set(value.subarray(offset,offset+n),filled);
          offset+=n;
          filled+=n;
          if(filled===bytes.length){
            sequence=checkPart(bytes,part===0,sequence,null,proof,expectedRange);
            await write(bytes);
            signal.throwIfAborted();
            if(part)progress(part,plan.ranges.length);
            const previous=ends[part++];
            bytes=part<ends.length ? new Uint8Array(ends[part]-previous) : null;
            filled=0;
          }
        }
      }
      if(bytes)fail('The stream ended before its declared length.');
      return {size:plan.rangeLength,segments:plan.segments.length};
    }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  }

  async function exact(url, max, signal, request, span, representation, whole, takeRetry) {
    const first=span?.offset, end=span?.end, last=end-1;
    const options={credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',signal,
      ...(span?{headers:{Range:'bytes='+first+'-'+last}}:{})};
    let response=await request(url.href,options);
    // Retry only an uncommitted whole media segment, never a manifest, an
    // initialization or a range response. Explicit back-off wins over retry.
    if(takeRetry&&!span&&[502,503,504].includes(response.status)&&
        !response.headers.has('Retry-After')&&takeRetry()){
      await response.body?.cancel().catch(()=>{});
      signal.throwIfAborted();
      await new Promise((resolve,reject)=>{
        const stop=()=>{ clearTimeout(timer); reject(signal.reason); };
        const timer=setTimeout(()=>{ signal.removeEventListener('abort',stop); resolve(); },150);
        signal.addEventListener('abort',stop,{once:true});
      });
      signal.throwIfAborted();
      response=await request(url.href,options);
    }
    const count = response.headers.get('Content-Length') || '';
    const encoding = response.headers.get('Content-Encoding') || 'identity';
    // A server may ignore Range and return the complete representation. Only
    // the initial request can use it: never combine a 200 with previous 206s.
    if(whole&&response.status===200&&response.body&&!response.headers.has('Content-Range')&&
        count===String(representation.length)&&encoding.toLowerCase()==='identity'&&
        !/^multipart\//i.test((response.headers.get('Content-Type')||'').trim()))
      return whole(response.body.getReader());
    const etag=span?response.headers.get('ETag'):null;
    const rangeMatches=span ?
      response.headers.get('Content-Range')==='bytes '+first+'-'+last+'/'+representation.length &&
        +count===end-first && /^"[!#-~]{0,128}"$/.test(etag||'') &&
        (representation.etag===null || etag===representation.etag)
      : !response.headers.has('Content-Range');
    if (response.status !== (span?206:200) || !/^[1-9]\d{0,8}$/.test(count) || +count>max ||
        encoding.toLowerCase()!=='identity' || !rangeMatches || !response.body) {
      await response.body?.cancel().catch(()=>{});
      if ([401,403,429].includes(response.status)) fail('The site refused or limited the download. Nothing was saved.');
      if(span) fail('The byte-range response was incomplete or the source changed. Nothing was saved.');
      fail('The stream response was incomplete or too large. Nothing was saved.');
    }
    if(span) representation.etag=etag;
    const reader = response.body.getReader();
    const out = new Uint8Array(+count);
    let pos = 0;
    try {
      for (;;) {
        const {value,done} = await reader.read();
        if (done) break;
        if (pos+value.byteLength>out.length) fail('The stream exceeded its declared length.');
        out.set(value,pos);
        pos += value.byteLength;
      }
      if (pos!==out.length) fail('The stream ended before its declared length.');
      return out;
    } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
  }

  function dashChoice(raw,anchor){
    const {width,height,fps,video,audio}=raw||{};
    if(![width,height].every(n=>Number.isInteger(n)&&n>=1&&n<=16384)||
      !Number.isFinite(fps)||fps<1||fps>480)fail();
    const relative=(raw)=>{
      if(typeof raw!=='string'||!/^([a-z0-9_-][a-z0-9_.-]*\/)*[a-z0-9_-][a-z0-9_.-]*\.(?:m4s|mp4)$/i.test(raw))fail();
      return child(raw,anchor);
    };
    const plans=[video,audio].map(t=>{
      if(!t||!Array.isArray(t.media)||!Array.isArray(t.timeline)||!t.media.length||t.media.length>LIMIT||
        !Number.isSafeInteger(t.scale)||t.scale<1||t.scale>1e9)fail();
      const durations=[];
      let cursor=0;
      for(const entry of t.timeline){
        if(!Array.isArray(entry)||entry.length!==3||!entry.every(Number.isSafeInteger))fail();
        const [start,delta,repeats]=entry;
        if(start!==cursor||delta<1||delta/t.scale>120||repeats<0||
          durations.length+repeats+1>t.media.length)fail();
        cursor+=delta*(repeats+1);
        if(!Number.isSafeInteger(cursor))fail();
        for(let i=0;i<=repeats;i++)durations.push((delta/t.scale).toFixed(9));
      }
      if(durations.length!==t.media.length)fail();
      return {init:relative(t.init),segments:t.media.map(relative),durations};
    });
    return {width,height,fps,plans};
  }

  async function acquireSplit(choice,load,decode,cap,progress,signal,stage) {
    if (!choice.audioUrl&&!choice.plans) fail('The highest-quality stream does not declare separate audio.');
    const pairs = [
      {kind:'video',role:'vide',url:choice.url,plan:choice.plans?.[0]},
      {kind:'audio',role:'soun',url:choice.audioUrl,plan:choice.plans?.[1]}
    ];
    const seen=new Set();
    for (const entry of pairs) {
      entry.plan??=media(decode(await load(entry.url,256*1024)),entry.url);
      for(const url of [entry.plan.init,...entry.plan.segments]){
        if(seen.has(url.href))fail('The selected tracks reuse a media resource. Nothing was saved.');
        seen.add(url.href);
      }
    }
    const total=pairs.reduce((n,v)=>n+v.plan.segments.length,0);
    if(total>LIMIT)fail();
    let size=0, done=0;
    for(const entry of pairs){
      const bytes=await load(entry.plan.init,Math.min(META,cap-size));
      checkPart(bytes,true,null,entry.role);
      size+=bytes.length;
      const name='init-'+entry.kind+'.m4s';
      entry.resources=[stage ? await stage.add(name,bytes) : {name,bytes}];
    }
    for(const entry of pairs){
      const {durations}=entry.plan;
      const target=Math.ceil(Math.max(...durations.map(Number)));
      entry.playlistRows=['#EXTM3U','#EXT-X-VERSION:7','#EXT-X-PLAYLIST-TYPE:VOD',
        '#EXT-X-TARGETDURATION:'+target,'#EXT-X-MAP:URI="'+entry.resources[0].name+'"'];
      entry.next=0;
      entry.sequence=null;
    }
    const one=16*1024*1024;
    const pending=entry=>entry.next<entry.plan.segments.length;
    while(pairs.some(pending)){
      const eligible=pairs.filter(pending);
      // Stage mode can overlap the two independently ordered tracks.
      // Never issue two requests near the aggregate cap, and never hold
      // more than one bounded response per track or change in-memory saves.
      const batch=stage&&cap-size>=2*one ? eligible : eligible.slice(0,1);
      const media=await Promise.all(batch.map(entry=>
        load.segment(entry.plan.segments[entry.next],Math.min(one,cap-size)).then(bytes=>
          ({entry,bytes,sequence:checkPart(bytes,false,entry.sequence)}))));
      signal.throwIfAborted();
      // All bytes in this round must be verified before either track commits.
      for(const {entry,bytes,sequence} of media){
        signal.throwIfAborted();
        entry.sequence=sequence;
        const i=entry.next++;
        size+=bytes.length;
        const name='chunk-'+entry.kind+'-'+String(i+1).padStart(5,'0')+'.m4s';
        entry.resources.push(stage ? await stage.add(name,bytes) : {name,bytes});
        entry.playlistRows.push('#EXTINF:'+entry.plan.durations[i]+',',name);
        progress(++done,total);
      }
    }
    for(const entry of pairs){
      entry.playlist=[...entry.playlistRows,'#EXT-X-ENDLIST',''].join('\n');
      if(stage){
        const bytes=new TextEncoder().encode(entry.playlist);
        entry.manifest=await stage.add(entry.kind+'.m3u8',bytes);
      }
    }
    signal.throwIfAborted();
    return {size,segments:total,
      quality:{width:choice.width,height:choice.height,fps:choice.fps},
      tracks:pairs.map(({kind,resources,playlist,manifest})=>stage ? {kind,resources,manifest} : {kind,resources,playlist})};
  }

  async function transfer(raw, page, write, cap, {signal, request=fetch, progress=()=>{}, muxSplit, stageSplit, planDash, format='HLS'}={}, split=false) {
    const controller = new AbortController();
    const remove = () => controller.abort();
    if (signal?.aborted) controller.abort();
    signal?.addEventListener('abort',remove,{once:true});
    let deadline = false;
    const timeout = setTimeout(()=>{deadline=true;remove();},cap===DISK_MAX?300000:120000);
    let retryAvailable=true;
    const takeRetry=()=>{
      if(!retryAvailable)return false;
      retryAvailable=false;
      return true;
    };
    const load = async(url,max,span,representation,whole,retry) => {
      controller.signal.throwIfAborted();
      const receive = new AbortController();
      const stop = () => receive.abort();
      const pieceTimeout = setTimeout(stop,30000);
      controller.signal.addEventListener('abort',stop,{once:true});
      try{return await exact(url,max,receive.signal,request,span,representation,whole&&((reader)=>{
        // Headers have arrived. The full body remains under the overall job
        // deadline and the same cancellation signal as ordinary staging.
        clearTimeout(pieceTimeout);
        return whole(reader);
      }),retry);}
      catch(error){
        if(receive.signal.aborted && !controller.signal.aborted)fail('A stream response timed out. Nothing was saved.');
        throw error;
      }finally{
        clearTimeout(pieceTimeout);
        controller.signal.removeEventListener('abort',stop);
      }
    };
    load.segment=(url,max,span,representation)=>load(url,max,span,representation,undefined,span?undefined:takeRetry);
    const decode = bytes => lines(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    try {
      const url = source(raw,page,format);
      const manifest=await load(url,256*1024);
      const top = format==='HLS'?decode(manifest):null;
      if (split) return await acquireSplit(master(top,url,true),load,decode,cap,progress,controller.signal);
      const canMux=typeof muxSplit==='function'||typeof stageSplit==='function';
      let choice;
      if(format==='DASH'){
        if(typeof planDash!=='function'||!canMux)fail();
        let parsed;
        try{parsed=await planDash(manifest);}
        catch{fail('This DASH playlist is not a supported clear, complete MP4 presentation. Nothing was saved.');}
        controller.signal.throwIfAborted();
        choice=dashChoice(parsed,url);
      }else choice=top.some(row=>row.startsWith('#EXT-X-STREAM-INF:'))?master(top,url,canMux):null;
      if (choice?.audioUrl||choice?.plans) {
        if(typeof stageSplit==='function'){
          const stage=await stageSplit(controller.signal);
          const prepared=await acquireSplit(choice,load,decode,Math.min(cap,DISK_SPLIT_MAX)-128*1024,progress,controller.signal,stage);
          controller.signal.throwIfAborted();
          const blob=await stage.finish(prepared,controller.signal);
          controller.signal.throwIfAborted();
          if(!(blob instanceof Blob)||!blob.size||blob.size>Math.min(cap,DISK_SPLIT_MAX))
            fail('The temporary stream copy was incomplete. Nothing was saved.');
          return {blob,size:blob.size,segments:prepared.segments,quality:prepared.quality};
        }
        const prepared=await acquireSplit(choice,load,decode,Math.min(SPLIT_INPUT_MAX,cap),progress,controller.signal);
        const merged=await muxSplit(prepared,controller.signal);
        controller.signal.throwIfAborted();
        if (!(merged instanceof Uint8Array) || !merged.length || merged.length > Math.min(16*1024*1024,cap))
          fail('The selected tracks did not produce a complete MP4. Nothing was saved.');
        await write(merged);
        controller.signal.throwIfAborted();
        return {size:merged.length,segments:prepared.segments,quality:prepared.quality};
      }
      const at = choice?.url || url;
      const plan = media(choice ? decode(await load(at,256*1024)) : top,at,true);
      const representation=plan.initRange ? {length:plan.rangeLength,etag:null} : null;
      if(representation&&representation.length>cap) fail('The byte-range stream exceeds the save limit. Nothing was saved.');
      const hdr=choice?.videoRange==='PQ'||choice?.videoRange==='HLG'?choice.videoRange:null;
      const whole=representation ? reader=>verifyWhole(reader,plan,write,progress,controller.signal,choice?.trackProof,hdr) : undefined;
      const init = await load(plan.init,META,plan.initRange,representation,whole);
      const quality=choice ? {width:choice.width,height:choice.height,fps:choice.fps,...(hdr?{videoRange:hdr}:{})} : null;
      if (!(init instanceof Uint8Array)) return {...init,quality};
      checkPart(init,true,null,null,choice?.trackProof,hdr);
      await write(init);
      let size = init.length, done = 0, sequence = null;
      for (const segment of plan.segments) {
        const bytes = await load.segment(segment,Math.min(16*1024*1024,cap-size),plan.ranges[done],representation);
        sequence = checkPart(bytes,false,sequence);
        await write(bytes);
        size += bytes.length;
        progress(++done,plan.segments.length);
      }
      controller.signal.throwIfAborted();
      return {size,segments:plan.segments.length,quality};
    } catch(error) {
      controller.abort(); // cancel any independently pending paired read
      if(deadline)fail('The stream exceeded the save time limit. Nothing was saved.');
      throw error;
    } finally { clearTimeout(timeout); signal?.removeEventListener('abort',remove); }
  }
  async function assemble(raw,page,options){
    const parts=[];
    const result=await transfer(raw,page,bytes=>parts.push(bytes),MAX,{...options,stageSplit:undefined});
    return {...result,blob:new Blob(parts,{type:'video/mp4'})};
  }

  async function withSave(raw,page,options,save,navigator=root.navigator){
    if(options?.memoryOnly===true){
      options?.signal?.throwIfAborted();
      return save(await assemble(raw,page,options));
    }
    const enabled=typeof navigator?.locks?.request==='function'&&typeof navigator?.storage?.getDirectory==='function';
    if(!enabled)return save(await assemble(raw,page,options));
    // Per-extension lock, not per tab: neither a second worker nor a reopened
    // sidebar can remove a prior job's active browser-backed file.
    return navigator.locks.request(STAGE_DIRECTORY,{ifAvailable:true},async lock=>{
      if(!lock)fail('Another MediaForge panel is saving a stream.');
      options?.signal?.throwIfAborted();
      let directory;
      try {
        directory=await (await navigator.storage.getDirectory()).getDirectoryHandle(STAGE_DIRECTORY,{create:true});
      } catch(error) {
        // No manifest or fragment has been requested at this point. Preserve
        // the failed storage route, but let the UI offer a separate bounded
        // memory-only job that never accesses the refused browser storage.
        if(!['SecurityError','NotAllowedError','InvalidStateError','UnknownError','NotReadableError','QuotaExceededError'].includes(error?.name))throw error;
        throw Object.assign(new Error('Temporary browser storage was unavailable. Nothing was saved.'),{code:'STREAM_STORAGE_UNAVAILABLE'});
      }
      const splitNames=['pending-split-input.bin','pending-split-fragments.bin','pending-split-output.mp4'];
      async function purge(){
        for(const name of [STAGE_FILE,...(typeof options?.stagedMux==='function'?splitNames:[])]){
          try{await directory.removeEntry(name);}
          catch(error){if(error?.name!=='NotFoundError')throw error;}
        }
      }
      // Only erase the exclusively owned staging entry, never user files.
      await purge();
      let sink,splitSink;
      const stageSplit=typeof options?.stagedMux==='function'?async signal=>{
        signal.throwIfAborted();
        const entries=[];
        for(const name of splitNames){
          signal.throwIfAborted();
          entries.push(await directory.getFileHandle(name,{create:true}));
        }
        const [input,fragments,output]=entries;
        signal.throwIfAborted();
        splitSink=await input.createWritable({keepExistingData:false});
        let position=0;
        return {
          async add(name,bytes){
            signal.throwIfAborted();
            const end=position+bytes.length;
            if(end>DISK_SPLIT_MAX)fail('The split stream exceeds the disk save limit.');
            const descriptor={name,position,length:bytes.length};
            await splitSink.write(bytes);
            signal.throwIfAborted();
            position=end;
            return descriptor;
          },
          async finish(plan){
            signal.throwIfAborted();
            await splitSink.close();
            splitSink=null;
            signal.throwIfAborted();
            if((await input.getFile()).size!==position)fail('The staged input was incomplete. Nothing was saved.');
            const size=await options.stagedMux({input,fragments,output,total:position,tracks:plan.tracks},signal);
            signal.throwIfAborted();
            const blob=await output.getFile();
            if(!Number.isSafeInteger(size)||size<1||blob.size!==size)
              fail('The temporary stream copy was incomplete. Nothing was saved.');
            return blob;
          }
        };
      }:undefined;
      try{
        const file=await directory.getFileHandle(STAGE_FILE,{create:true});
        if(typeof file.createWritable!=='function'){
          await purge();
          return await save(await assemble(raw,page,options));
        }
        sink=await file.createWritable({keepExistingData:false});
        const result=await transfer(raw,page,bytes=>sink.write(bytes),DISK_MAX,{...options,stageSplit});
        options?.signal?.throwIfAborted();
        if(result.blob){
          await sink.abort();
          sink=null;
          options?.signal?.throwIfAborted();
          return await save(result);
        }
        await sink.close();
        sink=null;
        const blob=await file.getFile();
        if(blob.size!==result.size)fail('The temporary stream copy was incomplete. Nothing was saved.');
        options?.signal?.throwIfAborted();
        return await save({...result,blob});
      }finally{
        await sink?.abort().catch(()=>{});
        await splitSink?.abort().catch(()=>{});
        await purge().catch(()=>{});
      }
    });
  }

  const prepareSplit=(raw,page,options)=>transfer(raw,page,null,SPLIT_INPUT_MAX,options,true);
  const api = Object.freeze({source,assemble,withSave,inspectSplitMaster,prepareSplit});

  if (typeof module === 'object' && module.exports) module.exports = api;
  root.MediaForgeClearHls = api;
})(globalThis);
