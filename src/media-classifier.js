'use strict';

(function initMediaClassifier(root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MediaForgeClassifier = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function factory() {
  const PROMO_RE = /(?:^|[\W_])(ad|ads|advert|advertisement|advertising|banner|campaign|commercial|deal|discount|offer|promo|promoted|promotion|sponsor|sponsored|sale|shop|store|upsell)(?:$|[\W_])/i;
  const TRACKER_RE = /(?:beacon|pixel|track(?:er|ing)|analytics|doubleclick|googlesyndication|adservice|collect|telemetry|spacer|transparent[-_ ]?pixel)/i;
  const ICON_RE = /(?:favicon|icon|glyph|sprite|logo|badge|button|caret|chevron|arrow|spinner|loader|loading|skeleton|placeholder|thumb(?:nail)?)/i;
  const EMOJI_RE = /(?:emoji|emote|sticker|reaction|twemoji|emoji-data)/i;
  const AVATAR_RE = /(?:avatar|profile[-_ ]?(?:pic|photo|image)?|userpic|pfp|headshot)/i;
  const CONTENT_RE = /(?:original|orig|full(?:size)?|highres|hires|hero|gallery|photo|image|wallpaper|artwork|poster|cover|episode|track|video|movie|media)/i;
  const STREAM_FRAGMENT_RE = /(?:\.m4s(?:$|[?#])|\.ts(?:$|[?#])|(?:[?&](?:range|sq|rn|rbuf|clen|dur)=)|\/segment(?:s)?\/|\/chunk(?:s)?\/|\/frag(?:ment)?(?:\/|\?|$))/i;
  const X_POST_MEDIA_RE = /(?:pbs\.twimg\.com\/media\/|video\.twimg\.com\/(?:ext_tw_video|amplify_video|tweet_video|dm_video))/i;
  const X_AVATAR_RE = /pbs\.twimg\.com\/(?:profile_images|profile_banners)\//i;
  const X_CHROME_RE = /(?:(?:abs|ton)\.twimg\.com\/|\/twitter-assets\/|\/sports-product\/|\/brand_assets?\/)/i;

  function safeUrl(raw) {
    try { return new URL(String(raw || '')); } catch (_) { return null; }
  }

  function tiktokPost(raw) {
    const u=safeUrl(raw);
    if (!u || u.protocol!=='https:' || u.username || u.password ||
        !['www.tiktok.com','tiktok.com','m.tiktok.com'].includes(u.hostname)) return null;
    const m=u.pathname.match(/^\/@[\w.-]{1,64}\/(video|photo)\/\d{8,24}\/?$/i);
    if (!m) return null;
    return { url:u.origin+u.pathname.replace(/\/$/,''), type:m[1].toLowerCase()==='video'?'video':'photo' };
  }

  function tiktokDownloadFile(post, raw) {
    if (!post) return null;
    const u=safeUrl(raw);
    if (!u || u.protocol!=='https:' || u.username || u.password || u.port ||
        !/(?:^|\.)(?:tiktok\.com|tiktokcdn(?:-us)?\.com)$/i.test(u.hostname)) return null;
    const ext=u.pathname.match(/\.(mp4|webm|jpe?g|png|webp|avif)$/i)?.[1]?.toLowerCase();
    if (!ext) return null;
    const type=/^(mp4|webm)$/.test(ext)?'video':'photo';
    return type===post.type?{url:u.href,type,ext}:null;
  }

  function commonsFilePage(raw){return isCommonsFilePage(safeUrl(raw));}
  function isCommonsFilePage(url){
    return Boolean(url&&['https://commons.wikimedia.org','https://en.wikipedia.org'].includes(url.origin)&&
      url.pathname.startsWith('/wiki/File:')&&!url.username&&!url.password);
  }

  function commonsPreview(raw){
    const url=safeUrl(raw);
    return Boolean((url?.origin==='https://thumb.wikimedia.org'||url?.origin==='https://upload.wikimedia.org')&&
      url.pathname.startsWith('/wikipedia/commons/thumb/')&&!url.username&&!url.password);
  }

  function commonsRevision(raw){return isCommonsRevision(safeUrl(raw));}
  function isCommonsRevision(url){
    return Boolean(url?.origin==='https://upload.wikimedia.org'&&!url.username&&!url.password&&
      /^\/wikipedia\/commons\/archive\/[\da-f]\/[\da-f]{2}\/\d{14}(?:!|%21)[^/]+$/i.test(url.pathname));
  }

  function commonsOriginal(page, link) {
    const document=safeUrl(page), bytes=safeUrl(link);
    if(!commonsFilePage(page)||
        bytes?.origin!=='https://upload.wikimedia.org'||document.username||document.password||
        bytes.username||bytes.password)return null;
    const path=/^\/wikipedia\/commons\/([\da-f])\/([\da-f]{2})\/([^/]+)$/i.exec(bytes.pathname);
    if(!path||!path[2].startsWith(path[1]))return null;
    let name,title;
    try{
      name=decodeURIComponent(path[3]);
      title=decodeURIComponent(document.pathname.slice('/wiki/File:'.length)).replace(/ /g,'_');
    }catch{return null;}
    if(name!==title||!name||/[\/\\\u0000-\u001f\u007f]/.test(name))return null;
    for(const [key,value] of bytes.searchParams){
      if(!((key==='utm_source'&&value===document.hostname)||
          (key==='utm_campaign'&&value==='index')||(key==='utm_content'&&value==='original')))return null;
    }
    const ext=/\.([A-Za-z0-9]{2,5})$/.exec(name)?.[1].toLowerCase();
    const type=/^(webm|ogv|mp4|mov|mpg|mpeg)$/.test(ext)?'video':
      /^(ogg|oga|mp3|flac|wav|opus|mid)$/.test(ext)?'audio':
      /^(avif|jpe?g|png|tiff?|webp|bmp)$/.test(ext)?'photo':
      ext==='gif'?'gif':ext==='svg'?'svg':'';
    if(!type)return null;
    bytes.search=''; bytes.hash='';
    return {type,ext,url:bytes.href,filename:name,original:true,provider:'wikimedia-commons',source:'provider:commons-original'};
  }

  function metObjectId(raw) {
    const u=safeUrl(raw);
    if (u?.origin!=='https://www.metmuseum.org' || u.username || u.password) return 0;
    return Number(/^\/art\/collection\/search\/([1-9]\d{0,8})\/?$/.exec(u.pathname)?.[1]) || 0;
  }

  function metPublicOriginal(page,data) {
    const id=metObjectId(page);
    if (!id || data?.objectID!==id || data.isPublicDomain!==true || metObjectId(data.objectURL)!==id) return null;
    const url=safeUrl(data.primaryImage);
    if (url?.origin!=='https://images.metmuseum.org' || url.username || url.password || url.search || url.hash) return null;
    const match=/^\/CRDImages\/[a-z0-9_-]+\/original\/([a-z0-9][a-z0-9_.-]*\.jpe?g)$/i.exec(url.pathname);
    if (!match) return null;
    return {type:'photo',ext:'jpg',mime:'image/jpeg',url:url.href,filename:match[1],
      title:typeof data.title==='string'?data.title.slice(0,180):match[1],
      original:true,provider:'met-open-access',source:'provider:met-open-access',pageUrl:page};
  }


  function nasaDetailId(raw){
    const url=safeUrl(raw);
    if(url?.origin!=='https://images.nasa.gov'||url.username||url.password)return '';
    return /^\/details\/([A-Za-z0-9][A-Za-z0-9_.-]{0,119})\/?$/.exec(url.pathname)?.[1]||'';
  }

  function nasaAsset(raw){return nasaAssetUrl(safeUrl(raw));}
  function nasaAssetUrl(url){
    if(url?.origin!=='https://images-assets.nasa.gov'||url.username||url.password||url.search||url.hash)return null;
    const match=/^\/(image|video|audio)\/([A-Za-z0-9][A-Za-z0-9_.-]{0,119})\/([^/]+)$/.exec(url.pathname);
    if(!match)return null;
    const [,kind,id,filename]=match;
    if(!filename.startsWith(id+'~'))return null;
    const variant=/^(orig|large|medium|small|thumb|preview)\.([A-Za-z0-9]{2,5})$/.exec(filename.slice(id.length+1));
    if(!variant)return null;
    return {kind,id,filename,variant:variant[1],ext:variant[2].toLowerCase(),url:url.href};
  }

  function nasaOriginal(page, links){
    const id=nasaDetailId(page);
    if(!id||!Array.isArray(links))return null;
    const matches=new Map();
    for(const link of links.slice(0,24)){
      const asset=nasaAsset(link);
      if(asset?.id!==id||asset.variant!=='orig')continue;
      const type=asset.kind==='image'&&/^(jpe?g|png|webp|avif|tiff?|bmp)$/.test(asset.ext)?'photo':
        asset.kind==='video'&&/^(mp4|m4v|mov|webm|ogv|mpg|mpeg)$/.test(asset.ext)?'video':
        asset.kind==='audio'&&/^(wav|mp3|m4a|flac|ogg|oga|opus)$/.test(asset.ext)?'audio':'';
      if(type)matches.set(asset.url,{type,ext:asset.ext,url:asset.url,filename:asset.filename,
        original:true,provider:'nasa-library',source:'provider:nasa-original'});
    }
    return matches.size===1?matches.values().next().value:null;
  }

  function nasaDerivative(raw,page){
    const asset=nasaAsset(raw);
    return Boolean(asset&&asset.id===nasaDetailId(page)&&asset.variant!=='orig');
  }

  function nasaPreview(raw,page){
    const asset=nasaAsset(raw);
    return Boolean(asset?.id===nasaDetailId(page)&&asset.kind==='image'&&asset.variant!=='orig'&&
      /^(jpe?g|png|webp|avif)$/.test(asset.ext));
  }

  // AVIF metadata may also carry a thumbnail, alpha image, or grid tile.
  // Follow the primary item association instead of reading the first ispe.
  function primaryAvifDimensions(bytes,view,pair){
    const type=(o)=>String.fromCharCode(bytes[o],bytes[o+1],bytes[o+2],bytes[o+3]);
    let budget=384;
    function boxAt(at,end){
      if(--budget<0||at+8>end)return null;
      const size=view.getUint32(at);
      // The prefix probe never accepts open-ended or oversized metadata.
      return size>=8&&at+size<=end?{name:type(at+4),start:at+8,end:at+size}:null;
    }
    function children(start,end){
      const result=[];
      for(let i=start;i<end;){
        const box=boxAt(i,end);
        if(!box)return null;
        result.push(box);i=box.end;
      }
      return result;
    }
    function one(boxes,name){
      const matching=boxes?.filter(box=>box.name===name);
      return matching?.length===1?matching[0]:null;
    }
    const ftyp=boxAt(0,bytes.length);
    if(!ftyp||ftyp.name!=='ftyp'||ftyp.end-ftyp.start<8||(ftyp.end-ftyp.start)%4||ftyp.end>256)return null;
    const brands=[type(ftyp.start)];
    for(let i=ftyp.start+8;i<ftyp.end;i+=4)brands.push(type(i));
    if(!brands.includes('avif')||brands.includes('avis'))return null;
    let meta;
    for(let i=ftyp.end;i<bytes.length;){
      const box=boxAt(i,bytes.length);
      if(!box)return null;
      if(box.name==='meta'){meta=box;break;}
      i=box.end;
    }
    if(!meta||meta.start+4>meta.end||view.getUint32(meta.start)!==0)return null;
    const fields=children(meta.start+4,meta.end),primary=one(fields,'pitm'),properties=one(fields,'iprp');
    if(!primary||!properties)return null;
    const primaryLength=primary.end-primary.start;
    if(primaryLength!==6&&primaryLength!==8)return null;
    const primaryVersion=view.getUint32(primary.start);
    if(primaryVersion!==(primaryLength===6?0:0x01000000))return null;
    const id=primaryLength===6?view.getUint16(primary.start+4):view.getUint32(primary.start+4);
    if(!id)return null;
    const groups=children(properties.start,properties.end),container=one(groups,'ipco'),links=one(groups,'ipma');
    if(!container||!links||links.end-links.start<8)return null;
    const items=children(container.start,container.end);
    if(!items?.length)return null;
    const version=bytes[links.start],flags=view.getUint32(links.start)&0xffffff;
    const rows=view.getUint32(links.start+4);
    if(version>1||flags>1||!rows||rows>256)return null;
    let at=links.start+8,selected,found=false;
    for(let i=0;i<rows;i++){
      const idSize=version?4:2, propertySize=flags?2:1;
      if(at+idSize+1>links.end)return null;
      const item=version?view.getUint32(at):view.getUint16(at);
      at+=idSize;
      const count=bytes[at++];
      if(at+count*propertySize>links.end)return null;
      if(item===id){
        if(found)return null;
        found=true;
        for(let j=0;j<count;j++){
          const property=flags?view.getUint16(at+j*2)&0x7fff:bytes[at+j]&0x7f;
          if(!property)continue;
          const association=items[property-1];
          if(!association||['clap','irot','imir'].includes(association.name))return null;
          if(association.name==='ispe'){
            if(selected)return null;
            selected=association;
          }
        }
      }
      at+=count*propertySize;
    }
    if(at!==links.end||!selected||selected.end-selected.start!==12||view.getUint32(selected.start)!==0)return null;
    return pair(view.getUint32(selected.start+4),view.getUint32(selected.start+8));
  }

  // Encoded raster dimensions, never a render of the full remote file.
  function rasterDimensions(bytes){
    if(!(bytes instanceof Uint8Array)||bytes.length<10)return null;
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const sig=(offset,s)=>bytes.length>=offset+s.length&&[...s].every((c,i)=>bytes[offset+i]===c.charCodeAt(0));
    const pair=(width,height)=>Number.isInteger(width)&&Number.isInteger(height)&&width>0&&height>0&&width<=1000000&&height<=1000000?{width,height}:null;
    const u24=i=>bytes[i]+bytes[i+1]*256+bytes[i+2]*65536;
    if(sig(4,'ftyp'))return primaryAvifDimensions(bytes,view,pair);
    if(bytes.length>=24&&sig(0,'\x89PNG\r\n\x1a\n')&&view.getUint32(8)===13&&sig(12,'IHDR'))return pair(view.getUint32(16),view.getUint32(20));
    if(sig(0,'GIF87a')||sig(0,'GIF89a'))return pair(view.getUint16(6,true),view.getUint16(8,true));
    if(bytes.length>=30&&sig(0,'RIFF')&&sig(8,'WEBP')){
      if(sig(12,'VP8X')&&view.getUint32(16,true)===10)return pair(1+u24(24),1+u24(27));
      if(sig(12,'VP8L')&&bytes[20]===47&&view.getUint32(16,true)>=5){
        const bits=view.getUint32(21,true);
        return pair(1+(bits&16383),1+((bits>>>14)&16383));
      }
      if(sig(12,'VP8 ')&&view.getUint32(16,true)>=10&&!(bytes[20]&1)&&sig(23,'\x9d\x01\x2a'))
        return pair(view.getUint16(26,true)&16383,view.getUint16(28,true)&16383);
      return null;
    }
    if(bytes[0]!==255||bytes[1]!==216)return null;
    for(let i=2;i+3<bytes.length;){
      if(bytes[i++]!==255)return null;
      while(bytes[i]===255)i++;
      const mark=bytes[i++];
      if(i+2>bytes.length||mark===0xda||mark===0xd9||mark===0)return null;
      if(mark===1||(mark>=0xd0&&mark<=0xd7))continue;
      const length=view.getUint16(i);
      if(length<2)return null;
      // The encoded frame size needs only the first fields of a SOF segment.
      if((mark>=0xc0&&mark<=0xcf)&&![0xc4,0xc8,0xcc].includes(mark))
        return length>=8&&i+8<=bytes.length?pair(view.getUint16(i+5),view.getUint16(i+3)):null;
      i+=length;
    }
    return null;
  }

  // A later plain link can repeat the original URL as its own thumbnail.
  // Keep a separately observed preview rather than loading the original.
  function preferThumbnail(url,first,second){
    if(first&&first!==url)return first;
    if(second&&second!==url)return second;
    return first||second||'';
  }

  function expectedMedia(record) {
    return record?.expectedMedia === true || ['photo','video','audio','gif','svg','subtitle'].includes(record?.type) ||
      /\.(?:avif|bmp|gif|jpe?g|png|svg|webp|m4a|m4v|mov|mp3|mp4|ogg|ogv|wav|webm|vtt)$/i.test(String(record?.name || record?.filename || record?.zipName || ''));
  }

  function unexpectedDocument(mime, record) {
    const kind=String(mime||'').split(';',1)[0].trim().toLowerCase();
    if(!expectedMedia(record))return null;
    if(kind==='text/html'||kind==='application/xhtml+xml')return 'web page';
    if(kind==='application/problem+json'||kind==='application/problem+xml')return 'problem document';
    if(kind==='application/json'||kind==='text/json')return 'JSON document';
    // Generic octet-stream, SVG, WebVTT and other ambiguous text/XML
    // responses are not rejected just because of their MIME labels.
    return null;
  }

  function adaptiveSourceKind(record) {return adaptiveMimeKind(record?.mime)||adaptiveUrlKind(safeUrl(record?.url));}
  function adaptiveMimeKind(raw) {
    if(!raw)return '';
    const mime = String(raw).split(';',1)[0].trim().toLowerCase();
    if (mime === 'application/dash+xml') return 'DASH';
    if (['application/vnd.apple.mpegurl','application/x-mpegurl','audio/mpegurl','audio/x-mpegurl'].includes(mime)) return 'HLS';
    if (mime === 'video/iso.segment') return 'stream segment';
    return '';
  }
  function adaptiveUrlKind(source){
    if (!source || !['http:','https:'].includes(source.protocol)) return '';
    const suffix = source.pathname.split('/').at(-1);
    let name = suffix;
    try { name = decodeURIComponent(suffix); } catch (_) {}
    if (/\.mpd$/i.test(name)) return 'DASH';
    if (/\.m3u8$/i.test(name)) return 'HLS';
    if (/\.m4s$/i.test(name)) return 'stream segment';
    return '';
  }

  // Discovery already checks these four classes in order for every record.
  // Share one parsed URL without changing host, credential, MIME or path rules.
  function discoverySourceKind(record,page){
    const url=safeUrl(record?.url);
    if(isCommonsFilePage(url))return 'commons-file-page';
    if(isCommonsRevision(url))return 'commons-revision';
    const asset=nasaAssetUrl(url);
    if(asset&&asset.id===nasaDetailId(page)&&asset.variant!=='orig')return 'nasa-derivative';
    return adaptiveMimeKind(record?.mime)||adaptiveUrlKind(url);
  }

  function directMediaIssue(record) {
    if(commonsFilePage(record?.url))return 'This is a Wikimedia file description page, not the uploaded media file.';
    const adaptive = adaptiveSourceKind(record);
    if (adaptive) return adaptive === 'stream segment'
      ? 'This is a stream segment, not a complete media file.'
      : adaptive + ' playlist detected. It is not a complete media file.';
    if (record?.nonDownloadable) return 'This player does not expose a direct downloadable file.';
    return '';
  }

  function zipSourceIssue(record) {
    const direct = directMediaIssue(record);
    if (direct) return direct;
    const url = safeUrl(record?.url);
    if (url?.protocol === 'blob:') return 'This file is only available inside the page.';
    if (!url || !['http:', 'https:', 'data:'].includes(url.protocol)) return 'No direct media URL is selected.';
    return '';
  }

  function providerForHost(hostname) {
    const host = String(hostname || '').toLowerCase().replace(/^www\./, '');
    if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be' || host.endsWith('.googlevideo.com') || host.endsWith('.ytimg.com')) return 'youtube';
    if (host === 'spotify.com' || host.endsWith('.spotify.com') || host.endsWith('.scdn.co') || host.endsWith('.spotifycdn.com')) return 'spotify';
    if (host === 'soundcloud.com' || host.endsWith('.soundcloud.com') || host.endsWith('.sndcdn.com')) return 'soundcloud';
    if (host === 'bandcamp.com' || host.endsWith('.bandcamp.com')) return 'bandcamp';
    if (host === 'x.com' || host.endsWith('.x.com') || host === 'twitter.com' || host.endsWith('.twitter.com') || host.endsWith('.twimg.com')) return 'x';
    return host ? 'web' : 'local';
  }

  function combinedText(rec) {
    return [
      rec?.filename, rec?.url, rec?.title, rec?.alt, rec?.source,
      ...(Array.isArray(rec?.sources) ? rec.sources : []), rec?.context,
      rec?.mime, rec?.ext, rec?.handle, rec?.hostname
    ].filter(Boolean).join(' ');
  }

  function classifyMediaRecord(rec, page = {}) {
    const url = safeUrl(rec?.url);
    const host = rec?.hostname || url?.hostname || page?.hostname || '';
    const provider = rec?.provider || providerForHost(host);
    const text = combinedText(rec);
    const w = Number(rec?.width) || 0;
    const h = Number(rec?.height) || 0;
    const rw = Number(rec?.renderedWidth) || 0;
    const rh = Number(rec?.renderedHeight) || 0;
    const area = w * h;
    const renderedArea = rw * rh;
    const size = Number(rec?.sizeBytes) || 0;
    const flags = new Set();
    const reasons = [];
    let score = 0;

    const add = (flag, delta, reason) => {
      flags.add(flag);
      score += delta;
      if (reason) reasons.push(reason);
    };

    if (rec?.type === 'video') add('motion', 55, 'video');
    if (rec?.type === 'audio') add('audio', 55, 'audio');
    if (rec?.type === 'gif') add('motion', 40, 'animation');
    if (rec?.original) add('original', 30, 'original-resolution candidate');
    if (/^(?:x-api|metadata|jsonld|provider:)/i.test(String(rec?.source || ''))) add('semantic-source', 18, 'semantic page metadata');
    if (CONTENT_RE.test(text)) add('content-term', 10, 'content-like naming');

    if (w >= 1280 || h >= 1280 || area >= 1_000_000) add('large', 30, 'large dimensions');
    else if (w >= 640 || h >= 640 || area >= 300_000) add('medium-large', 18, 'content-sized dimensions');
    else if (w && h && area < 4096) add('tiny', -38, 'tiny dimensions');
    else if (w && h && area < 16_384) add('small-ui', -22, 'small dimensions');

    if (renderedArea && renderedArea < 2304) add('rendered-tiny', -16, 'rendered very small');
    if (size && size < 1024) add('tiny-file', -42, 'sub-1KB file');
    else if (size && size < 8192) add('tiny-file', -18, 'very small file');

    if (TRACKER_RE.test(text)) add('tracker', -120, 'tracking/beacon naming');
    if (EMOJI_RE.test(text)) add('emoji', -75, 'emoji/emote naming');
    if (AVATAR_RE.test(text)) add('avatar', -38, 'avatar/profile naming');
    if (ICON_RE.test(text)) add('ui', -48, 'UI/icon naming');
    if (PROMO_RE.test(text)) add('promo', -35, 'promotional/advertising naming');

    if (w && h) {
      const ratio = Math.max(w / h, h / w);
      if (ratio >= 5 && PROMO_RE.test(text)) add('promo', -28, 'banner-like aspect ratio');
      if (w <= 96 && h <= 96) add('ui', -24, 'icon-sized dimensions');
      if (w <= 2 && h <= 2) add('tracker', -120, 'tracking-pixel dimensions');
      if (w >= 240 && h >= 180 && ratio < 4) add('content-shape', 16, 'content-like shape');
    }

    const rawUrl = String(rec?.url || '');
    const semanticRegion = String(rec?.semanticRegion || '');
    const explicitPriority = Number(rec?.contentPriority) || 0;
    if (explicitPriority >= 1000) add('priority-content', 45, 'priority content lane');
    else if (explicitPriority >= 500) add('priority-content', 18, 'semantic content region');

    if (provider === 'x') {
      if (rec?.xPostMedia || X_POST_MEDIA_RE.test(rawUrl)) add('x-post-media', 95, 'X post media');
      if (rec?.xAvatar || X_AVATAR_RE.test(rawUrl)) add('avatar', -92, 'X profile/avatar asset');
      if (rec?.xSiteChrome || X_CHROME_RE.test(rawUrl)) add('ui', -96, 'X site chrome / product asset');
      if (semanticRegion === 'sidebar' || semanticRegion === 'nav') add('ui', -68, `X ${semanticRegion} chrome`);
      if (rec?.promoted) add('promo', -72, 'promoted placement');
    }

    if (STREAM_FRAGMENT_RE.test(rawUrl) || (provider === 'youtube' && /googlevideo\.com/i.test(rawUrl) && /(?:[?&]range=|[?&]sq=)/i.test(rawUrl))) {
      add('stream-fragment', -95, 'adaptive-stream fragment');
    }

    if (rec?.streamingPage || rec?.nonDownloadable) add('stream-page', 12, 'streaming page media');
    if (provider === 'youtube' && rec?.type === 'video') add('provider-content', 25, 'YouTube video');
    if (provider === 'spotify' && rec?.type === 'audio') add('provider-content', 25, 'Spotify audio');
    if ((provider === 'soundcloud' || provider === 'bandcamp') && rec?.type === 'audio') add('provider-content', 22, 'audio platform media');
    if (provider === 'x' && ['photo','gif','video'].includes(rec?.type) && (rec?.xPostMedia || X_POST_MEDIA_RE.test(rawUrl) || rec?.inArticle)) add('provider-content', 28, 'X post/article media');

    let bucket = 'content';
    if (flags.has('tracker')) bucket = 'tracker';
    else if (flags.has('stream-fragment')) bucket = 'stream-fragment';
    else if (flags.has('emoji')) bucket = 'emoji';
    else if (flags.has('avatar') && score < 35) bucket = 'avatar';
    else if (flags.has('ui') && score < 30) bucket = 'ui';
    else if (flags.has('promo') && score < 45) bucket = 'promo';
    else if ((flags.has('tiny') || flags.has('rendered-tiny') || flags.has('tiny-file')) && score < 20) bucket = 'tiny';

    const likelyContent = bucket === 'content' && score >= -5;
    return {
      bucket,
      score,
      likelyContent,
      provider,
      flags: [...flags],
      reasons
    };
  }

  function quickFilterPass(rec, mode) {
    const bucket = rec?._class?.bucket || 'content';
    switch (mode) {
      case 'smart': return Boolean(rec?._class?.likelyContent)&&rec?.type!=='subtitle'&&!rec?.commonsRevision&&!rec?.nasaDerivative&&!rec?.responsivePreview;
      case 'photos': return rec?.type === 'photo' || rec?.type === 'gif' || rec?.type === 'svg';
      case 'video': return rec?.type === 'video' || rec?.type === 'gif';
      case 'audio': return rec?.type === 'audio';
      case 'promo': return bucket === 'promo';
      case 'ui': return ['ui','tiny','avatar','emoji','tracker','stream-fragment'].includes(bucket);
      default: return true;
    }
  }

  function bucketLabel(bucket) {
    const map = {
      content: 'CONTENT', promo: 'PROMO', ui: 'UI', tiny: 'TINY', avatar: 'AVATAR', emoji: 'EMOJI', tracker: 'TRACKER', 'stream-fragment': 'STREAM PART'
    };
    return map[bucket] || String(bucket || 'MEDIA').toUpperCase();
  }

  return { tiktokPost, tiktokDownloadFile, metObjectId, metPublicOriginal, commonsFilePage, commonsPreview, commonsRevision, commonsOriginal, nasaDetailId, nasaOriginal, nasaPreview, nasaDerivative, rasterDimensions, preferThumbnail, classifyMediaRecord, quickFilterPass, bucketLabel, providerForHost, adaptiveSourceKind, discoverySourceKind, directMediaIssue, zipSourceIssue, expectedMedia, unexpectedDocument };
});
