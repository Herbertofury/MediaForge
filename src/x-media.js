/* MediaForge GX - pure X media parsing utilities. Browser + Node compatible. */
(function (root) {
  'use strict';

  const VIDEO_HOST = 'video.twimg.com';
  const PHOTO_HOSTS = new Set(['pbs.twimg.com']);
  const MAX_WALK_NODES = 220000;
  const MAX_DEPTH = 42;

  function isObject(value) {
    return value !== null && typeof value === 'object';
  }

  function numericId(value) {
    if (typeof value === 'number' && Number.isSafeInteger(value)) value = String(value);
    if (typeof value !== 'string') return null;
    const s = value.trim();
    return /^\d{5,25}$/.test(s) ? s : null;
  }

  function safeUrl(raw, base) {
    if (typeof raw !== 'string' || !raw || raw.length > 12000) return null;
    try {
      return new URL(raw, base || 'https://x.com/');
    } catch (_) {
      return null;
    }
  }

  function dimensionsFromUrl(raw) {
    const m = String(raw || '').match(/\/(\d{2,5})x(\d{2,5})\//);
    return m ? { width: Number(m[1]) || 0, height: Number(m[2]) || 0 } : { width: 0, height: 0 };
  }

  function numericMetadata(value) {
    return typeof value === 'number' || typeof value === 'string' ? Number(value) : 0;
  }

  function videoDimension(value) {
    const n = numericMetadata(value);
    return Number.isInteger(n) && n > 0 && n <= 32768 ? n : 0;
  }

  function normalizeVideoVariant(v) {
    if (!isObject(v)) return null;
    const raw = v.url || v.src || v.playback_url;
    const u = safeUrl(raw);
    if (!u || u.protocol !== 'https:' || u.hostname.toLowerCase() !== VIDEO_HOST || u.username || u.password || u.port) return null;
    const type = String(v.content_type || v.mime_type || v.contentType || v.type || '').toLowerCase();
    const mp4 = !/\.(?:m3u8|mpd|m4s|ts)$/i.test(u.pathname) && (type.includes('video/mp4') || /\.mp4$/i.test(u.pathname));
    if (!mp4) return null;
    // Some observations carry player or attachment dimensions rather than
    // the encoded rendition's. The bounded first-party CDN path is tied to
    // this exact URL and must win over those conflicting dimensions.
    const rendition = /^\/(?:ext_tw_video|amplify_video|tweet_video)\/\d+\/(?:pu\/)?vid\/(?:[a-z0-9]+\/)?(\d{2,5})x(\d{2,5})\/[a-z0-9_.-]+$/i.exec(u.pathname);
    const encodedWidth = videoDimension(rendition?.[1]);
    const encodedHeight = videoDimension(rendition?.[2]);
    let width = encodedWidth && encodedHeight ? encodedWidth : videoDimension(v.width);
    let height = encodedWidth && encodedHeight ? encodedHeight : videoDimension(v.height);
    if (!width || !height) {
      const path = dimensionsFromUrl(u.pathname);
      width = videoDimension(path.width);
      height = videoDimension(path.height);
      if (!width || !height) width = height = 0;
    }
    const rate = numericMetadata(v.bitrate ?? v.bit_rate ?? v.tbr);
    return {
      url: u.href,
      bitrate: Number.isFinite(rate) && rate > 0 && rate <= Number.MAX_SAFE_INTEGER ? rate : 0,
      width,
      height,
      contentType: 'video/mp4'
    };
  }

  const pixelArea = v => v.width * v.height;
  const compareVariants = (a,b) => pixelArea(b) - pixelArea(a) || b.bitrate - a.bitrate;

  function normalizedVariants(variants) {
    const byUrl = new Map();
    for (const raw of Array.isArray(variants) ? variants : []) {
      const variant = normalizeVideoVariant(raw);
      if (!variant) continue;
      const previous = byUrl.get(variant.url);
      if (!previous) {
        byUrl.set(variant.url, variant);
        continue;
      }
      // Two observations of the exact file can complement each other. Never
      // borrow any quality metadata from the preview or a sibling rendition.
      const dims = pixelArea(variant) > pixelArea(previous) ? variant : previous;
      const rate = Math.max(variant.bitrate,previous.bitrate);
      if (dims === previous && rate === previous.bitrate) continue;
      byUrl.set(variant.url,rate === dims.bitrate ? dims : {...dims,bitrate:rate});
    }
    return [...byUrl.values()].sort(compareVariants);
  }

  function chooseBestVariant(variants) {
    return normalizedVariants(variants)[0] || null;
  }

  function xVideoAsset(raw) {
    const u=safeUrl(raw);
    if(!u||u.protocol!=='https:'||u.username||u.password||u.port)return null;
    const host=u.hostname.toLowerCase();
    if(host!==VIDEO_HOST&&!PHOTO_HOSTS.has(host))return null;
    const path=u.pathname;
    const m=/^\/(ext_tw_video|amplify_video|tweet_video)(_thumb)?\/(\d{5,25})(?:\/|$)/u.exec(path);
    if(m&&Boolean(m[2])===(host!==VIDEO_HOST))return m[1]+':'+m[3];
    const gif=/^\/tweet_video(_thumb)?\/([\w-]+)\.(mp4|jpe?g|png|webp)$/iu.exec(path);
    return gif&&Boolean(gif[1])===(host!==VIDEO_HOST)?'tweet_video:'+gif[2]:null;
  }

  function gifConvertible(record) {
    if(!record||record.nonDownloadable||record.streamingPage||!['video','gif'].includes(record.type))return false;
    const u=safeUrl(record.url);
    if(!u||!/^https?:$/.test(u.protocol)||u.username||u.password||/\.(?:m3u8|mpd|m4s|ts)$/i.test(u.pathname))return false;
    const mime=String(record.mime||record.contentType||'');
    return /\.(?:mp4|m4v|webm|mov|ogv|mkv|avi)$/i.test(u.pathname)||
      /^video\/(?!mp2t(?:;|$))/i.test(mime)||
      (record.type==='video'&&['video','video-source'].includes(record.source))||
      Boolean(normalizeVideoVariant({url:u.href,contentType:record.ext==='mp4'?'video/mp4':''}));
  }

  function gifSourceCandidates(primary, record) {
    const url=safeUrl(primary);
    if(!url||!/^https?:$/.test(url.protocol)||url.username||url.password)return [];
    const first=url.href,asset=xVideoAsset(first);
    if(!asset||url.hostname!==VIDEO_HOST)return [first];
    const seed={url:first,width:record?.width,height:record?.height,bitrate:record?.bitrate};
    const variants=normalizedVariants([seed,...(Array.isArray(record?.variants)?record.variants:[])])
      .filter(v=>xVideoAsset(v.url)===asset);
    // Nonstandard same-asset URLs without downloadable MP4 metadata stay usable.
    const ranked=variants.map(v=>v.url);
    return ranked.includes(first)?ranked:[first,...ranked];
  }

  // Repeated API responses can enrich a selected rendition without changing
  // its URL. Include the usable variants in the observation fingerprint.
  function bestObservedRecord(record) {
    if(!record)return record;
    if(record.type==='image'){
      const url=safeUrl(record.url);
      if(!url||url.username||url.password||url.port)return record;
      const original=originalPhotoUrl(url.href);
      return original&&original!==record.url?{...record,url:original}:record;
    }
    if(!['video','gif'].includes(record.type))return record;
    const best=gifSourceCandidates(record.url,record)[0];
    if(!best||best===record.url)return record;
    const observed=normalizedVariants(record.variants).find(v=>v.url===best);
    if(!observed)return record;
    return {...record,url:best,width:observed.width,height:observed.height,bitrate:observed.bitrate};
  }

  function mediaFingerprint(rec){
    return JSON.stringify([rec.tweetId,rec.key,rec.url,rec.type,rec.width,rec.height,rec.durationMs,rec.variants,rec.xAuthor,rec.xAuthorAmbiguous,rec.xForeignPostId]);
  }

  function photoPath(url) {
    // Legacy X photo URLs encode rendition size after the extension. Keep this
    // normalization host/path scoped so unrelated filenames retain identity.
    if (!PHOTO_HOSTS.has(url.hostname.toLowerCase()) || !url.pathname.startsWith('/media/')) return url.pathname;
    return url.pathname.replace(/(\.[a-z0-9]{2,6}):(?:small|medium|large|orig|thumb)$/i, '$1');
  }

  function originalPhotoUrl(raw) {
    const u = safeUrl(raw, 'https://pbs.twimg.com/');
    if (!u || u.protocol !== 'https:' || !PHOTO_HOSTS.has(u.hostname.toLowerCase()) ||
        u.username || u.password || u.port) return null;
    // The CDN also hosts avatars and video posters. An original photo URL
    // describes one opaque post-media leaf, not an arbitrary CDN path.
    if (!/^\/media\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9]{2,6}(?::(?:small|medium|large|orig|thumb))?)?$/i.test(u.pathname) ||
        !u.pathname.startsWith('/media/')) return null;
    u.pathname = photoPath(u);
    let fmt = u.searchParams.get('format');
    const dot = u.pathname.lastIndexOf('.');
    if (dot > u.pathname.lastIndexOf('/')) {
      fmt ||= u.pathname.slice(dot + 1);
      u.pathname = u.pathname.slice(0, dot);
    }
    u.searchParams.set('format', fmt || 'jpg');
    u.searchParams.set('name', 'orig');
    return u.href;
  }

  function fileExt(raw, fallback) {
    const u = safeUrl(raw);
    if (!u) return fallback || 'bin';
    const fmt = u.searchParams.get('format');
    if (fmt && /^[a-z0-9]{2,6}$/i.test(fmt)) return fmt.toLowerCase();
    const m = photoPath(u).match(/\.([a-z0-9]{2,6})$/i);
    return m ? m[1].toLowerCase() : (fallback || 'bin');
  }

  function mediaIdFromUrl(raw) {
    const s = String(raw || '');
    const patterns = [
      /\/(?:ext_tw_video|amplify_video|tweet_video|dm_video)\/(\d{5,25})\//,
      /\/(?:ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb)\/(\d{5,25})\//
    ];
    for (const re of patterns) {
      const m = s.match(re);
      if (m) return m[1];
    }
    return null;
  }

  function mediaKey(raw) {
    const u = safeUrl(raw, 'https://pbs.twimg.com/');
    if (!u) return null;
    const pathname = photoPath(u);
    let seg = pathname.slice(pathname.lastIndexOf('/') + 1);
    if (!seg) return null;
    seg = seg.replace(/\.[a-z0-9]{2,6}$/i, '');
    return seg || null;
  }

  function collectVariantLists(entity) {
    return [
      entity?.video_info?.variants,
      entity?.media_info?.variants,
      entity?.media_info?.video_info?.variants,
      entity?.video?.variants,
      entity?.variants
    ].filter(Array.isArray).flat();
  }

  function normalizeMediaEntity(entity, context, index) {
    if (!isObject(entity)) return null;
    const typeRaw = String(entity.type || entity?.media_info?.type || '').toLowerCase();
    const photoRaw = entity.media_url_https || entity.media_url || entity.preview_image_url || entity?.media_info?.preview_image_url || '';
    const tweetId = context?.tweetId || 'unknown';
    const sourcePostId = numericId(entity.source_status_id_str) || numericId(entity.source_status_id);
    const xForeignPostId = sourcePostId && sourcePostId !== tweetId ? sourcePostId : null;
    const xAuthor = xForeignPostId ? null : validHandle(context?.handle);
    const handle = xAuthor || 'x';

    const looksPhoto = typeRaw === 'photo' || (!!photoRaw && !collectVariantLists(entity).length && !typeRaw.includes('video') && !typeRaw.includes('gif'));
    if (looksPhoto) {
      const url = originalPhotoUrl(photoRaw);
      if (!url) return null;
      return {
        key: entity.media_key || mediaKey(photoRaw) || url,
        mediaId: String(entity.id_str || entity.id || mediaKey(photoRaw) || index),
        type: 'photo',
        url,
        variants: [],
        ext: fileExt(url, 'jpg'),
        tweetId,
        handle,
        xAuthor,
        xForeignPostId,
        index,
        thumb: photoRaw || url,
        width: Number(entity?.original_info?.width || entity?.sizes?.large?.w) || 0,
        height: Number(entity?.original_info?.height || entity?.sizes?.large?.h) || 0
      };
    }

    const variants = normalizedVariants(collectVariantLists(entity));
    if (!variants.length) return null;
    const best = variants[0];
    const animated = typeRaw === 'animated_gif' || typeRaw === 'gif';
    return {
      key: entity.media_key || mediaIdFromUrl(best.url) || best.url,
      mediaId: String(entity.id_str || entity.id || mediaIdFromUrl(best.url) || index),
      type: animated ? 'gif' : 'video',
      url: best.url,
      variants,
      ext: 'mp4',
      tweetId,
      handle,
      xAuthor,
      xForeignPostId,
      index,
      thumb: photoRaw || '',
      width: best.width || 0,
      height: best.height || 0,
      bitrate: best.bitrate || 0,
      durationMs: Number(entity?.video_info?.duration_millis || entity?.media_info?.duration_millis || entity.duration_millis) || 0
    };
  }

  function validHandle(value) {
    return typeof value === 'string' && /^[A-Za-z0-9_]{1,15}$/.test(value) ? value : null;
  }

  function handleFromNode(node) {
    return [
      node?.core?.user_results?.result?.legacy?.screen_name,
      node?.core?.user_results?.result?.core?.screen_name,
      node?.user?.screen_name,
      node?.legacy?.user?.screen_name,
      node?.author?.legacy?.screen_name
    ].map(validHandle).find(Boolean) || null;
  }

  function tweetIdFromNode(node) {
    const legacy = node?.legacy;
    return numericId(node?.rest_id) || numericId(legacy?.id_str) || numericId(node?.id_str) || numericId(node?.tweet_id) || null;
  }

  function mediaArrays(node) {
    const candidates = [
      node?.legacy?.extended_entities?.media,
      node?.legacy?.entities?.media,
      node?.extended_entities?.media,
      node?.entities?.media,
      node?.article?.article_results?.result?.media_entities,
      node?.article_results?.result?.media_entities,
      node?.note_tweet?.note_tweet_results?.result?.media?.media_entities,
      node?.note_tweet_results?.result?.media?.media_entities,
      node?.media_entities
    ];
    const out = [];
    const seen = new WeakSet();
    for (const c of candidates) {
      if (!c) continue;
      const arr = Array.isArray(c) ? c : (isObject(c) ? Object.values(c) : []);
      if (!Array.isArray(arr) || seen.has(arr)) continue;
      seen.add(arr);
      out.push(arr.filter(isObject));
    }
    return out;
  }

  function mergeRecord(existing, incoming) {
    if (!existing) return incoming;
    const earlier = validHandle(existing.xAuthor);
    const later = validHandle(incoming.xAuthor);
    const xForeignPostId = existing.xForeignPostId || incoming.xForeignPostId || null;
    const xAuthorAmbiguous = Boolean(existing.xAuthorAmbiguous || incoming.xAuthorAmbiguous ||
      (earlier && later && earlier.toLowerCase() !== later.toLowerCase()));
    const xAuthor = xAuthorAmbiguous || xForeignPostId ? null : earlier || later;
    const attribution = {xAuthor, xAuthorAmbiguous, xForeignPostId, handle:xAuthor || 'x'};
    if (existing.type === 'photo') {
      // Deduplication must still enrich a sparse record. Keep dimensions paired
      // and retain the best known original size regardless of traversal order.
      const area = (record) => Number.isFinite(record.width) && Number.isFinite(record.height)
        && record.width > 0 && record.height > 0 ? record.width * record.height : 0;
      if (incoming.type === 'photo' && area(incoming) > area(existing)) {
        return { ...existing, ...attribution, width: incoming.width, height: incoming.height };
      }
      return { ...existing, ...attribution };
    }
    const seen = record => Array.isArray(record.variants) && record.variants.length ? record.variants : [record];
    const all = [...seen(existing), ...seen(incoming)];
    const variants = normalizedVariants(all);
    const best = variants[0] || (incoming.url ? incoming : existing);
    return {
      ...existing,
      ...incoming,
      ...attribution,
      variants,
      url: best.url,
      width: best.width || 0,
      height: best.height || 0,
      bitrate: best.bitrate || 0,
      // Sparse duplicate entities must not erase previously discovered duration.
      durationMs: incoming.durationMs || existing.durationMs || 0,
      thumb: existing.thumb || incoming.thumb || '',
      type: existing.type === 'gif' || incoming.type === 'gif' ? 'gif' : 'video'
    };
  }

  function collectMedia(rootJson) {
    const byKey = new Map();
    const seenObjects = new WeakSet();
    const stack = [{ value: rootJson, depth: 0, context: null }];
    let visited = 0;

    while (stack.length && visited++ < MAX_WALK_NODES) {
      const { value, depth, context } = stack.pop();
      if (!isObject(value) || depth > MAX_DEPTH || seenObjects.has(value)) continue;
      seenObjects.add(value);

      const ownTweetId = tweetIdFromNode(value);
      const ownContext = ownTweetId
        ? { tweetId: ownTweetId, handle: handleFromNode(value) || (context?.tweetId === ownTweetId ? context.handle : null) }
        : context;
      const arrays = mediaArrays(value);
      if (arrays.length && ownContext?.tweetId) {
        let index = 1;
        for (const arr of arrays) {
          for (const entity of arr) {
            const rec = normalizeMediaEntity(entity, ownContext, index++);
            if (!rec) continue;
            const key = `${rec.tweetId}:${rec.key}`;
            byKey.set(key, mergeRecord(byKey.get(key), rec));
          }
        }
      }

      if (Array.isArray(value)) {
        for (let i = value.length - 1; i >= 0; i--) stack.push({ value: value[i], depth: depth + 1, context: ownContext });
      } else {
        for (const k of Object.keys(value)) {
          const child = value[k];
          if (isObject(child)) stack.push({ value: child, depth: depth + 1, context: ownContext });
        }
      }
    }
    return [...byKey.values()].sort((a, b) => String(a.tweetId).localeCompare(String(b.tweetId)) || (a.index || 0) - (b.index || 0));
  }

  function creatorMediaHandle(input) {
    if (typeof input!=='string' || input.length>4096) return null;
    let url;
    try { url=new URL(input); } catch { return null; }
    if (!url || url.protocol!=='https:' || url.username || url.password || url.port ||
        !/^(?:www\.|mobile\.)?(?:x\.com|twitter\.com)$/i.test(url.hostname)) return null;
    const handle=url.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/media\/?$/i)?.[1]?.toLowerCase();
    return handle && !['i','home','explore','search','notifications','messages','settings'].includes(handle) ? handle : null;
  }
  function confirmedCreatorVideo(record, owner) {
    if (!owner || !record || record.nonDownloadable || !['video','gif'].includes(record.type) ||
        record.xAuthorAmbiguous || record.xForeignPostId || !numericId(record.tweetId)) return false;
    const by=validHandle(record.xAuthor), witnessed=validHandle(record.xObservedPost?.author);
    return by?.toLowerCase()===owner && witnessed?.toLowerCase()===owner &&
      record.xObservedPost.id===record.tweetId &&
      Boolean(normalizeVideoVariant({url:record.url,content_type:Array.isArray(record.variants) ?
        record.variants.find(v=>v?.url===record.url)?.contentType : undefined}));
  }

  function qualityLabel(rec) {
    if (!rec) return 'Original';
    if (rec.type === 'photo') return rec.width && rec.height ? `${rec.width}×${rec.height}` : 'Original';
    if (rec.width && rec.height) return `${rec.width}×${rec.height}`;
    if (rec.bitrate) return `${Math.round(rec.bitrate / 1000)} kbps`;
    return 'Best available';
  }

  const api = Object.freeze({
    VIDEO_HOST,
    numericId,
    safeUrl,
    dimensionsFromUrl,
    normalizeVideoVariant,
    chooseBestVariant,
    creatorMediaHandle,
    confirmedCreatorVideo,
    originalPhotoUrl,
    fileExt,
    mediaIdFromUrl,
    mediaKey,
    normalizeMediaEntity,
    collectMedia,
    qualityLabel,
    xVideoAsset,
    gifConvertible,
    gifSourceCandidates,
    bestObservedRecord,
    mediaFingerprint,
    mergeRecord
  });

  root.MediaForgeX = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
