(function () {
  'use strict';
  if (window.__MEDIAFORGE_GX_CONTENT__) return;
  window.__MEDIAFORGE_GX_CONTENT__ = true;

  const X = globalThis.MediaForgeX;
  const Source = globalThis.MediaForgeClassifier;
  const X_SOURCE = 'mediaforge-gx/page/v1';
  const isX = /(^|\.)x\.com$|(^|\.)twitter\.com$/i.test(location.hostname);
  const pageProvider = (() => { const h=location.hostname.toLowerCase().replace(/^www\./,''); if(h==='youtube.com'||h.endsWith('.youtube.com')||h==='youtu.be')return 'youtube'; if(h==='spotify.com'||h.endsWith('.spotify.com'))return 'spotify'; if(h==='soundcloud.com'||h.endsWith('.soundcloud.com'))return 'soundcloud'; if(h==='bandcamp.com'||h.endsWith('.bandcamp.com'))return 'bandcamp'; if(isX)return 'x'; return 'web'; })();
  const xByTweet = new Map();
  const contentDefaults = {
    hoverTools: true,
    xButtons: true,
    integratePicviewer: true,
    preferPicviewerBar: true,
    saveAs: false,
    folder: 'MediaForge GX',
    gifFps: 20,
    gifMaxWidth: 0,
    gifQuality: 'maximum'
  };
  const settings = { ...contentDefaults };
  const changedBeforeSettings = new Set();
  let readingInitialSettings = true;
  let contentSettingsReady;
  let currentRecord = null;
  let currentTarget = null;
  let keyboardVideo = null;
  let hoverTimer = 0;
  let hoverGeneration = 0;
  let hideTimer = 0;
  let picviewerSlot = null, picviewerRecord = null;
  let scanQueued = false;
  let fullXScanNeeded = isX;
  const dirtyXArticles = new Set();
  const dirtyXTweetIds = new Set();
  let mediaRevision = 1;
  let snapshotRevision = 0;
  let snapshotRecords = [];
  let snapshotPromise = null;
  let snapshotURL='', scanningURL='';
  const openRoots = [document];
  const knownRoots = new WeakSet([document]);
  let shadowRootsDirty = true;
  const resourceRecordCache = new Map();
  let stylesheetCache = [];
  let stylesheetCacheDirty = true;
  let toastTimer = 0;
  const pendingGifJobs = new Map();

  function cooperativeYield(priority = 'background') {
    if (globalThis.scheduler?.yield) return globalThis.scheduler.yield();
    return new Promise((resolve) => {
      if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: priority === 'background' ? 48 : 16 });
      else setTimeout(resolve, 0);
    });
  }

  function postBackgroundTask(task) {
    if (globalThis.scheduler?.postTask) {
      return globalThis.scheduler.postTask(task, { priority: 'background' });
    }
    return new Promise((resolve, reject) => {
      const run = () => Promise.resolve().then(task).then(resolve, reject);
      if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 120 });
      else setTimeout(run, 0);
    });
  }

  function send(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
          else resolve(response || { ok: false, error: 'No response.' });
        });
      } catch (error) {
        resolve({ ok: false, error: String(error?.message || error) });
      }
    });
  }

  const contentSettingKeys = Object.keys(contentDefaults);
  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const key of contentSettingKeys) {
      if (!Object.hasOwn(changes,key)) continue;
      if (readingInitialSettings) changedBeforeSettings.add(key);
      const value=changes[key].newValue;
      settings[key]=value===undefined?contentDefaults[key]:value;
    }
    if (changes.integratePicviewer || changes.preferPicviewerBar || changes.hoverTools) updateHoverSettings();
    if (isX && changes.xButtons) queueScan(null, true);
  });

  // Generic pages need these preferences for media actions, not scanning.
  // Read once on first use so untouched frames do not perform storage I/O.
  // X needs them immediately for its own inline buttons.
  async function initializeContentSettings() {
    try {
      const saved=await Promise.resolve().then(()=>chrome.storage?.local?.get(contentDefaults));
      if (saved) for (const key of contentSettingKeys) {
        if (!changedBeforeSettings.has(key)&&Object.hasOwn(saved,key)) settings[key]=saved[key];
      }
    } catch (_) {
      // A disconnected or restricted extension frame keeps local defaults.
    } finally {
      readingInitialSettings=false;
      changedBeforeSettings.clear();
      updateHoverSettings();
      queueScan();
    }
  }
  function loadContentSettings() {
    return contentSettingsReady ??= initializeContentSettings();
  }
  if (isX) void loadContentSettings();

  function dedupeRecords(records) {
    const map = new Map();
    for (const rec of records || []) {
      if (!rec?.url) continue;
      const key = `${rec.type || 'media'}|${rec.url}`;
      if (!map.has(key)) map.set(key, rec);
    }
    return [...map.values()];
  }

  function ingestX(items) {
    if(!X)return;
    let changed = false;
    for (const rec of items || []) {
      if (!rec?.tweetId || !rec?.url) continue;
      let bucket = xByTweet.get(rec.tweetId);
      if (!bucket) xByTweet.set(rec.tweetId, (bucket = new Map()));
      const key = rec.key || rec.mediaId || rec.url;
      const old = bucket.get(key);
      const merged = X.mergeRecord(old,rec);
      if (!old || X.mediaFingerprint(old) !== X.mediaFingerprint(merged)) {
        bucket.set(key, merged);
        dirtyXTweetIds.add(rec.tweetId);
        changed = true;
      }
    }
    if (changed) {mediaRevision++;queueScan();}
  }

  if (isX) {
    window.addEventListener('message', (event) => {
      if (event.source !== window || event.origin !== location.origin) return;
      const data = event.data;
      if (!data || data.source !== X_SOURCE || data.type !== 'media' || !Array.isArray(data.items)) return;
      ingestX(data.items);
    });
  }

  function parseStatusHref(raw) {
    if (!raw) return null;
    try {
      const u = new URL(raw, location.href);
      if (u.protocol !== 'https:' || u.port || u.username || u.password ||
          !/^(?:www\.|mobile\.)?(?:x\.com|twitter\.com)$/i.test(u.hostname)) return null;
      const m = u.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d{5,25})(?:\/(?:video|photo)\/\d+)?\/?$/i);
      return m ? { handle: m[1], tweetId: m[2] } : null;
    } catch (_) {
      return null;
    }
  }

  function articleIdentity(article) {
    if (!article) return null;
    const links = [...article.querySelectorAll('a[href*="/status/"]')].filter(a=>a.closest('article')===article);
    for (const a of links) {
      if (a.querySelector('time')) {
        const p = parseStatusHref(a.getAttribute('href'));
        if (p) {
          const author=a.closest('[data-testid="User-Name"]');
          const nestedLink=a.parentElement?.closest('[role="link"]');
          return {...p,mountedAuthor:Boolean(author && article.contains(author) &&
            (!nestedLink || !article.contains(nestedLink)))};
        }
      }
    }
    for (const a of links) {
      const p = parseStatusHref(a.getAttribute('href'));
      if (p) return p;
    }
    return article===document.querySelector('main article,[role="main"] article')?parseStatusHref(location.href):null;
  }

  function xMediaForArticle(article) {
    if(!X)return [];
    const id = articleIdentity(article);
    if (!id) return [];
    const bucket = xByTweet.get(id.tweetId);
    const records = [...(bucket?.values()||[])].map(r=>({...r,
      handle:r.xAuthorAmbiguous||r.xForeignPostId?'x':r.xAuthor||id.handle,
      ...(window.top===window && id.mountedAuthor && !r.xAuthorAmbiguous && !r.xForeignPostId &&
           r.xAuthor?.toLowerCase()===id.handle.toLowerCase() ?
          {xObservedPost:{id:id.tweetId,author:id.handle}} : {})
    }));
    // Only a direct rendition actually shown by a video in this same post.
    // A blob/MSE player or a poster alone is not a downloadable video URL.
    for(const video of article.querySelectorAll('video')){
      if(video.closest('article')!==article)continue;
      const result = xDomVideo(video,id,records);
      if (!result) continue;
      if (result.index >= 0) records[result.index] = result.clip;
      else records.push(result.clip);
    }
    return records;
  }

  function xDomVideo(video,id,known){
    const poster = video.poster || '';
    const active = directMediaUrl(video.currentSrc || video.src);
    const inputs = [{url:active,...decodedVideoDimensions(video,active)},
      ...Array.from(video.querySelectorAll('source[src]'),el=>({url:el.src,content_type:el.type}))];
    const all = inputs.map(X.normalizeVideoVariant).filter(Boolean);
    const asset = X.xVideoAsset(active) || (!active || active.startsWith('blob:') ? X.xVideoAsset(poster) : null);
    // A bigger file in the same player need not be the same attachment.
    // Without a stable asset ID, use the active URL or one unambiguous group.
    const candidates = asset ? all.filter(v=>X.xVideoAsset(v.url)===asset) :
      !active && all.length && all.every(v=>(X.xVideoAsset(v.url)||v.url)===(X.xVideoAsset(all[0].url)||all[0].url)) ? all : all.filter(v=>v.url===active);
    const best = X.chooseBestVariant(candidates);
    if (!best) return null;
    const observedAsset = X.xVideoAsset(best.url);
    const hits = known.flatMap((record,index)=>record.url===best.url ||
      (observedAsset && X.xVideoAsset(record.url)===observedAsset) ? [index] : []);
    if (hits.length > 1) return null;
    if (hits.length) {
      const index = hits[0], record = known[index];
      return {index,clip:X.mergeRecord(record,{...record,variants:candidates})};
    }
    return {index:-1,clip:{type:/\/tweet_video\//u.test(best.url)?'gif':'video',url:best.url,ext:'mp4',
      tweetId:id.tweetId,mediaId:observedAsset||best.url,handle:id.handle,thumb:poster,source:'x-dom',
      width:best.width,height:best.height,variants:candidates}};
  }

  function xRecordForVideo(records,video,article){
    const clips=records.filter(X.gifConvertible);
    if(!video)return clips.length===1?clips[0]:null;
    const url=video.currentSrc||video.src;
    const asset=X.xVideoAsset(url)||X.xVideoAsset(video.poster);
    return clips.find(r=>r.url===url||r.variants?.some(v=>v.url===url))||
      clips.find(r=>asset&&(X.xVideoAsset(r.url)===asset||X.xVideoAsset(r.thumb)===asset))||
      (clips.length===1&&[...article.querySelectorAll('video')].filter(v=>v.closest('article')===article).length<=1?clips[0]:null);
  }

  function lightContext(el) {
    if (!el?.getAttribute) return '';
    const ancestor = el.closest?.('[aria-label],[data-testid],[role],a[href]');
    const parts = [
      el.getAttribute('alt'), el.getAttribute('title'), el.getAttribute('aria-label'),
      el.id, typeof el.className === 'string' ? el.className : '',
      ancestor?.getAttribute?.('aria-label'), ancestor?.getAttribute?.('data-testid'),
      ancestor?.getAttribute?.('role'), ancestor?.getAttribute?.('href')
    ].filter(Boolean);
    return parts.join(' ').replace(/\s+/g,' ').slice(0,360);
  }

  function decorateProviderRecord(input) {
    if (!input) return input;
    const rec = { ...input, provider: input.provider || pageProvider };
    const adaptiveKind = Source?.discoverySourceKind(rec,location.href);
    if(adaptiveKind==='commons-file-page')return {...rec,nonDownloadable:true,streamingPage:true,original:false};
    if(adaptiveKind==='commons-revision')return {...rec,original:false,commonsRevision:true};
    if(adaptiveKind==='nasa-derivative')return {...rec,original:false,nasaDerivative:true};
    if (adaptiveKind) return { ...rec, adaptiveKind, nonDownloadable: true, streamingPage: true };
    if ((rec.provider === 'youtube' && rec.type === 'video') || (['spotify','soundcloud','bandcamp'].includes(rec.provider) && rec.type === 'audio')) {
      let host = '';
      try { host = new URL(rec.url, location.href).hostname.toLowerCase(); } catch (_) {}
      const streamish = /^blob:/i.test(rec.url || '') || rec.url === location.href ||
        (rec.provider === 'youtube' && (host.endsWith('googlevideo.com') || host.endsWith('youtube.com'))) ||
        (rec.provider === 'spotify' && (host.endsWith('scdn.co') || host.endsWith('spotify.com') || host.endsWith('spotifycdn.com'))) ||
        (rec.provider === 'soundcloud' && (host.endsWith('sndcdn.com') || host.endsWith('soundcloud.com'))) ||
        (rec.provider === 'bandcamp' && host.endsWith('bandcamp.com'));
      if (streamish || rec.streamingPage) {
        rec.streamingPage = true;
        rec.nonDownloadable = true;
      }
    }
    return rec;
  }

  function pageMeta(name) {
    return document.querySelector(`meta[property="${name}"],meta[name="${name}"]`)?.content || '';
  }

  function tiktokCurrentPost() {
    const post=Source?.tiktokPost?.(location.href);
    if(!post)return null;
    const cards=window.top===window?[...document.querySelectorAll('[id^="media-card-"]')].slice(0,20):[];
    const postCards=cards.filter(node=>{
      const links=node.querySelectorAll('a[href]');
      if(links.length>32)return false; // An unreviewed tail can conceal another post.
      let matches=false;
      for(const link of links){
        const linked=Source.tiktokPost(link.href);
        if(!linked)continue;
        if(linked.url!==post.url)return false;
        matches=true;
      }
      return matches;
    });
    const title=pageMeta('og:title') || document.title;
    const thumb=directMediaUrl(pageMeta('og:image')) || '';
    const base={title,thumb,provider:'tiktok',pageUrl:post.url,hostname:location.hostname,visible:true,
      contentPriority:1300,viewportDistance:0,original:false};
    const declared=new Map();
    // A playable feed URL is not a download permission. Use only visible,
    // explicit download links belonging to the selected card, unchanged.
    for(const card of postCards)for(const a of [...card.querySelectorAll('a[download][href]')].slice(0,32)){
      if(!a.getClientRects().length || getComputedStyle(a).visibility!=='visible' || a.closest('[hidden],[aria-hidden="true"]'))continue;
      const file=Source.tiktokDownloadFile(post,a.href);
      if(file && !declared.has(file.url)){
        declared.set(file.url,{...base,...file,source:'provider:tiktok-download',filename:fileNameFromUrl(file.url)});
      }
    }
    return [...declared.values(),{...base,...post,source:'provider:tiktok',streamingPage:true,nonDownloadable:true}];
  }
  function providerPageRecord() {
    if(Source?.commonsFilePage(location.href)){
      // File pages identify the uploaded original separately from the player
      // transcodes. Never derive an original by rewriting a preview URL.
      const original=document.querySelector('.fullMedia a.internal[href]');
      const full=Source?.commonsOriginal(location.href,original?.href);
      if(full){
        const preview=document.querySelector('#file video,#file img');
        const thumb=directMediaUrl(preview?.poster||preview?.currentSrc||preview?.src);
        return {...full,title:full.filename,thumb:Source?.commonsPreview(thumb)?thumb:'',
          contentPriority:1350,visible:true,viewportDistance:0};
      }
    }

    if(Source?.nasaDetailId(location.href)&&window.top===window){
      // NASA's rendered download menu discloses the original. Read that
      // confirmed URL rather than querying an API or changing a preview URL.
      const links=[...document.querySelectorAll('a[href*="~orig."]')].slice(0,24);
      const full=Source.nasaOriginal(location.href,links.map(a=>a.href));
      if(full){
        const candidates=[pageMeta('og:image'),...links.flatMap(a=>
          Array.from(a.parentElement?.querySelectorAll('a[href]')||[],link=>link.href)).slice(0,24)];
        return {...full,title:document.title||full.filename,
          thumb:candidates.find(url=>Source.nasaPreview(url,location.href))||'',
          contentPriority:1350,visible:true,viewportDistance:0};
      }
    }

    if (pageProvider === 'youtube' && (/^\/(?:watch|shorts|live|embed)\b/i.test(location.pathname) || location.hostname==='youtu.be')) {
      const video = document.querySelector('video');
      const thumb = directMediaUrl(video?.poster || pageMeta('og:image') || pageMeta('twitter:image')) || '';
      return decorateProviderRecord({
        type: 'video', url: location.href, thumb, title: pageMeta('og:title') || document.title,
        width: video?.videoWidth || 0, height: video?.videoHeight || 0, source: 'provider:youtube',
        streamingPage: true, nonDownloadable: true, filename: '', pageUrl: location.href, hostname: location.hostname
      });
    }
    if (pageProvider === 'spotify' && /\/(?:track|episode|show|album|playlist)\//i.test(location.pathname)) {
      const thumb = directMediaUrl(pageMeta('og:image') || pageMeta('twitter:image')) || '';
      return decorateProviderRecord({
        type: 'audio', url: location.href, thumb, title: pageMeta('og:title') || document.title,
        source: 'provider:spotify', streamingPage: true, nonDownloadable: true,
        filename: '', pageUrl: location.href, hostname: location.hostname
      });
    }
    if (pageProvider === 'soundcloud' || pageProvider === 'bandcamp') {
      const thumb = directMediaUrl(pageMeta('og:image') || pageMeta('twitter:image')) || '';
      return decorateProviderRecord({
        type: 'audio', url: location.href, thumb, title: pageMeta('og:title') || document.title,
        source: `provider:${pageProvider}`, streamingPage: true, nonDownloadable: true,
        filename: '', pageUrl: location.href, hostname: location.hostname
      });
    }
    return null;
  }

  function bindVerifiedOriginal(input, provider){
    if(provider?.provider==='nasa-library'&&input.url===provider.url)
      return {...input,...provider,sources:[...new Set([...(input.sources||[]),input.source,provider.source].filter(Boolean))]};
    const url=provider?.provider==='wikimedia-commons'?provider.url:null;
    if(url&&(input.url===url||input.url.startsWith(url+'?')||input.url.startsWith(url+'#'))&&
        Source?.commonsOriginal(location.href,input.url)?.url===url){
      return {...input,...provider,sources:[...new Set([...(input.sources||[]),input.source,provider.source].filter(Boolean))]};
    }
    return input;
  }

  function jsonLdUrl(value, base) {
    if (typeof value !== 'string') return null;
    const url = value.trim();
    if (!url || url.startsWith('#')) return null;
    try { return directMediaUrl(new URL(url, base).href); } catch (_) { return null; }
  }

  function jsonLdValues(value) {
    return Array.isArray(value) ? value.slice(0, 16) : [value];
  }

  // A single declared format can identify opaque media endpoints. Conflicting
  // formats are not tied to individual URLs; keep the existing URL/type result.
  const structuredMimeFormats = new Map([
    ['audio/aac', ['audio', 'aac']], ['audio/flac', ['audio', 'flac']],
    ['audio/x-flac', ['audio', 'flac']], ['audio/mp4', ['audio', 'm4a']],
    ['audio/mpeg', ['audio', 'mp3']], ['audio/ogg', ['audio', 'ogg']],
    ['audio/wav', ['audio', 'wav']], ['audio/webm', ['audio', 'webm']],
    ['image/avif', ['photo', 'avif']], ['image/gif', ['gif', 'gif']],
    ['image/jpeg', ['photo', 'jpg']], ['image/png', ['photo', 'png']],
    ['image/svg+xml', ['svg', 'svg']], ['image/webp', ['photo', 'webp']],
    ['video/mp4', ['video', 'mp4']], ['video/webm', ['video', 'webm']]
  ]);

  function jsonLdFormat(value) {
    const mimes = new Set(jsonLdValues(value).map(item => typeof item === 'string'
      ? item.split(';', 1)[0].trim().toLowerCase() : '').filter(Boolean));
    if (mimes.size !== 1) return null;
    const [mime] = mimes;
    const known = structuredMimeFormats.get(mime);
    if (known) return { mime, type: known[0], ext: known[1] };
    const adaptive = Source?.adaptiveSourceKind?.({ mime });
    if (adaptive === 'HLS') return { mime, type: 'video', ext: 'm3u8' };
    if (adaptive === 'DASH') return { mime, type: 'video', ext: 'mpd' };
    return null;
  }

  function jsonLdMediaRecords() {
    const out = [];
    let scripts = 0;
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      if (++scripts > 32) break;
      let root;
      try { root = JSON.parse(script.textContent || 'null'); } catch (_) { continue; }
      const base = script.baseURI || location.href;
      const stack = [root]; let seen = 0;
      while (stack.length && seen++ < 768) {
        const obj = stack.pop();
        if (!obj || typeof obj !== 'object') continue;
        if (Array.isArray(obj)) { for (const item of obj) stack.push(item); continue; }
        for (const value of Object.values(obj)) if (value && typeof value === 'object') stack.push(value);
        if (obj.contentUrl == null && obj.contentURL == null && obj.image == null && obj.thumbnailUrl == null) continue;
        const rawType = Array.isArray(obj['@type']) ? obj['@type'].join(' ') : String(obj['@type'] || '');
        const lowerType = rawType.toLowerCase();
        const title = String(obj.name || obj.headline || document.title || '');
        const mediaUrls = new Set();
        for (const value of [...jsonLdValues(obj.contentUrl), ...jsonLdValues(obj.contentURL)]) {
          const url = jsonLdUrl(value, base);
          if (url) mediaUrls.add(url);
        }
        let thumb = null;
        for (const value of jsonLdValues(obj.thumbnailUrl)) {
          thumb = jsonLdUrl(value, base);
          if (thumb) break;
        }
        if (!thumb) {
          for (const value of jsonLdValues(obj.image)) {
            thumb = jsonLdUrl(value, base) || jsonLdUrl(value?.url, base) || jsonLdUrl(value?.contentUrl, base);
            if (thumb) break;
          }
        }
        const declaredFormat = mediaUrls.size ? jsonLdFormat(obj.encodingFormat) : null;
        for (const contentUrl of mediaUrls) {
          let fallback = 'photo';
          if (/video|movie|clip/.test(lowerType)) fallback = 'video';
          else if (/audio|music|podcast|episode|track/.test(lowerType)) fallback = 'audio';
          const explicitExt = X?.fileExt?.(contentUrl, 'unknown-extension');
          const hint = (!explicitExt || explicitExt === 'unknown-extension') ? declaredFormat : null;
          const type = mediaKindFromUrl(contentUrl, hint?.type || fallback);
          const ext = hint?.ext || X?.fileExt?.(contentUrl, type === 'audio' ? 'mp3' : type === 'video' ? 'mp4' : 'jpg') || 'bin';
          out.push(decorateProviderRecord({ type, url: contentUrl, thumb: thumb || (type === 'photo' ? contentUrl : ''), title, source: 'jsonld', ext, ...(hint ? { mime: hint.mime } : {}), pageUrl: location.href, hostname: location.hostname }));
        }
        if (thumb) out.push(decorateProviderRecord({ type: mediaKindFromUrl(thumb,'photo'), url: thumb, thumb, title: `${title} artwork`, source: 'jsonld-thumbnail', ext: X?.fileExt?.(thumb,'jpg') || 'jpg', pageUrl: location.href, hostname: location.hostname }));
      }
    }
    return out;
  }

  // Keep URLs intact (commas are legal in signed URLs and data URIs).
  // Compare descriptors only inside the browser-selected, same-crop group.
  function parseSrcset(raw, base) {
    const items = [];
    const tokens = /[^,\t\n\f\r ][^\t\n\f\r ]*|,/g;
    const input = String(raw || '');
    let token;
    while ((token = tokens.exec(input)) !== null) {
      let url = token[0];
      if (url === ',') continue;
      let descriptor = '';
      if (url.endsWith(',')) {
        url = url.replace(/,+$/, '');
      } else {
        const end = input.indexOf(',', tokens.lastIndex);
        descriptor = input.slice(tokens.lastIndex, end < 0 ? input.length : end).trim();
        tokens.lastIndex = end < 0 ? input.length : end + 1;
      }
      const m = descriptor.match(/^(?:([1-9]\d*)w|((?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)x)$/);
      if (descriptor && !m) continue;
      try { url = new URL(url, base).href; } catch (_) { continue; }
      if (!directMediaUrl(url)) continue;
      const width = m?.[1] ? Number(m[1]) : 0;
      const density = m?.[2] ? Number(m[2]) : (width ? 0 : 1);
      if (!Number.isFinite(width) || !Number.isFinite(density) || (!width && density <= 0)) continue;
      items.push({ url, width, density });
    }
    return items;
  }

  function bestSrcset(img, link = null) {
    if (!img?.getAttribute) return null;
    const base = img.baseURI || location.href;
    const current = directMediaUrl(img.currentSrc);
    const imageItems = parseSrcset(img.getAttribute('srcset'), base);
    let items = imageItems;
    let linkIsRendition = Boolean(link && (link===directMediaUrl(img.src) || imageItems.some(item=>item.url===link)));
    const picture = img.parentElement?.localName === 'picture' ? img.parentElement : null;
    // Ranking can be uncertain even when the link is a known rendition.
    const fallback = () => linkIsRendition ? {url:current,width:0,linkIsRendition} : null;
    if (picture) {
      // An art-directed source can be a different image. Never borrow a
      // larger URL from another crop or from an inactive format branch.
      let matchingSources = 0;
      for (const source of picture.children) {
        if (source === img) break;
        if (source.localName !== 'source') continue;
        const media = source.getAttribute('media');
        const activeMedia=!media||matchMedia(media).matches;
        if(!activeMedia&&!link)continue;
        const group = parseSrcset(source.getAttribute('srcset'), base);
        if(link&&group.some(item=>item.url===link))linkIsRendition=true;
        if (!activeMedia || !group.some(item => item.url === current)) continue;
        matchingSources++;
        items = group;
      }
      if (!current || matchingSources > 1) return fallback();
      if (!matchingSources && items.length && current !== directMediaUrl(img.src) && !items.some(item => item.url === current)) return fallback();
    }
    if (!items.length) return fallback();
    const widths = items[0].width > 0;
    if (items.some((item) => (item.width > 0) !== widths)) return fallback();
    const active = items.find((item) => item.url === current) ||
      (!widths && current === directMediaUrl(img.src) ? { url: current, width: 0, density: 1 } : null);
    const best=items.reduce((ranked,item)=>!ranked||(widths?item.width>ranked.width:item.density>ranked.density)?item:ranked,active);
    return best?{...best,linkIsRendition}:fallback();
  }

  const MEDIA_EXT_RE = /\.(?:avif|bmp|gif|ico|jpe?g|jxl|png|svg|webp|apng|mp4|m4v|mov|webm|mkv|mp3|m4a|aac|ogg|oga|opus|wav|flac)(?:$|[?#])/i;
  const IMAGE_EXT_RE = /\.(?:avif|bmp|gif|ico|jpe?g|jxl|png|svg|webp|apng)(?:$|[?#])/i;
  const VIDEO_EXT_RE = /\.(?:mp4|m4v|mov|webm|mkv)(?:$|[?#])/i;
  const AUDIO_EXT_RE = /\.(?:mp3|m4a|aac|ogg|oga|opus|wav|flac)(?:$|[?#])/i;

  function mediaMetaRecord(meta) {
    const key = (meta.getAttribute('property') || meta.getAttribute('name') || '').trim().toLowerCase();
    // Open Graph structured properties also carry dimensions, alt text and
    // MIME types. These are not URLs, even if URL() can resolve the string.
    const field = /(?:^|:)(image|video|audio)(?::(?:url|secure_url|src))?$|^twitter:player(?::stream)?$/.exec(key);
    if (!field) return null;
    const url = directMediaUrl(meta.content);
    if (!url) return null;
    const fallback = field[1] === 'image' ? 'photo' : (field[1] || 'video');
    const streamingPage = fallback !== 'photo' && !looksLikeMedia(url);
    return { type: mediaKindFromUrl(url, fallback), url,
      ext: X?.fileExt?.(url, fallback === 'video' ? 'mp4' : fallback === 'audio' ? 'mp3' : 'jpg') || 'bin',
      title: document.title, thumb: fallback === 'photo' ? url : '', source: 'metadata',
      nonDownloadable: streamingPage, streamingPage };
  }

  function mediaKindFromUrl(url, fallback = 'photo') {
    const u = String(url || '');
    if (/^data:image\/svg\+xml/i.test(u) || /\.svg(?:$|[?#])/i.test(u)) return 'svg';
    if (/^data:image\/gif/i.test(u) || /\.(?:gif|apng)(?:$|[?#])/i.test(u)) return 'gif';
    if (/^data:video\//i.test(u) || VIDEO_EXT_RE.test(u)) return 'video';
    if (/^data:audio\//i.test(u) || AUDIO_EXT_RE.test(u)) return 'audio';
    return fallback;
  }

  function linkedOriginal(el) {
    const a = el?.closest?.('a[href]');
    if (!a) return null;
    const href = a.href;
    if(Source?.commonsFilePage(href))return null;
    if (IMAGE_EXT_RE.test(href) || /^data:image\//i.test(href)) return href;
    return null;
  }

  function extractCssUrls(value) {
    const out = [];
    const re = /url\(\s*(['"]?)(.*?)\1\s*\)/ig;
    let m;
    while ((m = re.exec(String(value || '')))) if (m[2]) out.push(m[2]);
    return out;
  }

  function backgroundUrl(el) {
    if (!(el instanceof Element)) return null;
    const urls = extractCssUrls(getComputedStyle(el).backgroundImage || '');
    return urls[0] || null;
  }

  function mediaUrlFromBase(raw, base) {
    if (!raw) return null;
    try {
      const u = new URL(raw, base);
      return /^(https?:|data:|blob:)$/.test(u.protocol) ? u.href : null;
    } catch (_) {
      return null;
    }
  }

  // Retain a unary wrapper: URL arrays also use this as a map callback.
  function directMediaUrl(raw) {
    return mediaUrlFromBase(raw, location.href);
  }

  function cssMediaUrl(raw, base = document.baseURI) {
    // Filter/SVG fragment references point into the document, not to a file.
    if (!raw?.trim() || raw.trimStart().startsWith('#')) return null;
    return mediaUrlFromBase(raw, base);
  }

  function fileNameFromUrl(raw) {
    try {
      const u = new URL(raw, location.href);
      if (u.protocol === 'data:' || u.protocol === 'blob:') return '';
      return decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
    } catch (_) { return ''; }
  }

  function lazyOriginalCandidate(img, onlyOriginal = false) {
    if (!img?.getAttribute) return null;
    const names = [
      'data-original', 'data-original-src', 'data-orig-src', 'data-full', 'data-full-src',
      'data-fullsize', 'data-full-size', 'data-highres', 'data-hires', 'data-large',
      'data-large-src', 'data-zoom', 'data-zoom-image', 'data-lazy-src', 'data-src',
      'data-image', 'data-url', 'data-download-src'
    ];
    const scored = [];
    for (const name of names) {
      if (onlyOriginal !== /original|orig|full|high|hires|download/i.test(name)) continue;
      const raw = img.getAttribute(name);
      if (!raw) continue;
      let url;
      try { url = directMediaUrl(new URL(raw, img.baseURI || location.href).href); } catch (_) {}
      if (!url||Source?.commonsFilePage(url)) continue;
      let score = 10;
      if (/original|orig|full|high|hires|zoom|large/i.test(name)) score += 100;
      if (IMAGE_EXT_RE.test(url) || /^data:image\//i.test(url)) score += 20;
      scored.push({ url, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored[0]?.url || null;
  }

  function imageCandidate(img) {
    const declaredOriginal=lazyOriginalCandidate(img,true);
    const link=directMediaUrl(linkedOriginal(img));
    const responsive=declaredOriginal?null:bestSrcset(img,link);
    // A hyperlink to a URL already in srcset is a delivery rendition, not
    // independent evidence of a full-size original or a different crop.
    const original=declaredOriginal||(responsive?.linkIsRendition?null:link);
    let url = original || responsive?.url || lazyOriginalCandidate(img) || img.currentSrc || img.src;
    if (!url) return { url: null, original: false, declaredWidth: 0 };
    try {
      const u = new URL(url, location.href);
      if (X && /pbs\.twimg\.com$/i.test(u.hostname) && /\/media\//i.test(u.pathname)) url = X.originalPhotoUrl(url) || url;
    } catch (_) {}
    const linkIsPreview=link&&link!==url&&(responsive?.linkIsRendition||
      (declaredOriginal&&link===directMediaUrl(img.currentSrc||img.src)));
    return {url:directMediaUrl(url),original:Boolean(original),
      declaredWidth:responsive&&responsive.url===url?responsive.width:0,linkedPreview:linkIsPreview?link:''};
  }

  function viewportMetrics(el) {
    let rect;
    try { rect = el?.getBoundingClientRect?.(); } catch (_) { rect = null; }
    if (!rect) return { visible: false, viewportDistance: Number.MAX_SAFE_INTEGER, renderedWidth: 0, renderedHeight: 0 };
    const vw = Math.max(1, window.innerWidth || document.documentElement?.clientWidth || 1);
    const vh = Math.max(1, window.innerHeight || document.documentElement?.clientHeight || 1);
    const visible = rect.width > 1 && rect.height > 1 && rect.bottom >= 0 && rect.right >= 0 && rect.top <= vh && rect.left <= vw;
    const cx = Math.max(0, Math.max(rect.left - vw, -rect.right));
    const cy = Math.max(0, Math.max(rect.top - vh, -rect.bottom));
    return {
      visible,
      viewportDistance: visible ? 0 : Math.round(Math.hypot(cx, cy)),
      renderedWidth: Math.round(Math.max(0, rect.width || 0)),
      renderedHeight: Math.round(Math.max(0, rect.height || 0))
    };
  }

  function semanticHintsForElement(el, url = '') {
    const raw = String(url || '');
    const article = el?.closest?.('article') || null;
    const inMain = Boolean(el?.closest?.('main,[role="main"]'));
    const inSidebar = Boolean(el?.closest?.('aside,[data-testid="sidebarColumn"],[aria-label*="sidebar" i]'));
    const inNav = Boolean(el?.closest?.('nav,[role="navigation"],[data-testid="AppTabBar_Home_Link"]'));
    const testNode = el?.closest?.('[data-testid]');
    const testId = String(testNode?.getAttribute?.('data-testid') || '');
    const xAvatar = isX && (
      /pbs\.twimg\.com\/profile_images\//i.test(raw) ||
      /UserAvatar|Tweet-User-Avatar/i.test(testId) ||
      Boolean(el?.closest?.('[data-testid*="UserAvatar"],[data-testid="Tweet-User-Avatar"]'))
    );
    const xChromeAsset = isX && (
      /(?:^|\.)abs\.twimg\.com$/i.test((() => { try { return new URL(raw).hostname; } catch (_) { return ''; } })()) ||
      /(?:^|\.)ton\.twimg\.com$/i.test((() => { try { return new URL(raw).hostname; } catch (_) { return ''; } })()) ||
      /\/twitter-assets\/|\/sports-product\/|\/brand_assets?\//i.test(raw)
    );
    const xPostMedia = isX && Boolean(article) && !xAvatar && !xChromeAsset && (
      /pbs\.twimg\.com\/media\//i.test(raw) ||
      /video\.twimg\.com\//i.test(raw) ||
      /tweetPhoto|videoPlayer|videoComponent/i.test(testId) ||
      Boolean(el?.closest?.('[data-testid="tweetPhoto"],[data-testid="videoPlayer"],[data-testid="videoComponent"]'))
    );
    const promoted = isX && Boolean(article?.querySelector?.('[data-testid*="promoted" i],[data-testid="placementTracking"]'));
    const region = xPostMedia ? 'x-post' : article ? 'article' : inSidebar ? 'sidebar' : inNav ? 'nav' : inMain ? 'main' : 'page';
    const view = viewportMetrics(el);
    let contentPriority = 0;
    if (xPostMedia) contentPriority = 1200;
    else if (article && !xAvatar) contentPriority = 780;
    else if (inMain && !inSidebar && !inNav) contentPriority = 520;
    if (view.visible) contentPriority += 180;
    if (xAvatar || xChromeAsset || inSidebar || inNav) contentPriority -= 700;
    if (promoted) contentPriority -= 260;
    return {
      ...view,
      semanticRegion: region,
      inArticle: Boolean(article),
      xPostMedia,
      xAvatar,
      xSiteChrome: xChromeAsset || inSidebar || inNav,
      promoted,
      contentPriority
    };
  }

  function imageRecord(img, position = 0, source = 'img', observePreview) {
    const { url, original, declaredWidth, linkedPreview } = imageCandidate(img);
    if (!url) return null;
    observePreview?.(url,linkedPreview);
    const isDisplayed = url === directMediaUrl(img?.currentSrc);
    const width = declaredWidth || (isDisplayed ? Number(img?.naturalWidth) || 0 : 0);
    const height = isDisplayed && !declaredWidth ? Number(img?.naturalHeight) || 0 : 0;
    const hints = semanticHintsForElement(img, url);
    return decorateProviderRecord({
      type: mediaKindFromUrl(url, 'photo'),
      url,
      ext: X?.fileExt?.(url, mediaKindFromUrl(url, 'photo') === 'svg' ? 'svg' : 'jpg') || 'jpg',
      handle: location.hostname,
      title: img?.alt || img?.title || document.title,
      alt: img?.alt || '',
      context: lightContext(img),
      thumb: directMediaUrl(img?.currentSrc || img?.src) || url,
      width,
      height,
      renderedWidth: hints.renderedWidth,
      renderedHeight: hints.renderedHeight,
      position,
      source,
      filename: fileNameFromUrl(url),
      pageUrl: location.href,
      hostname: location.hostname,
      original,
      ...hints
    });
  }

  // A MIME declaration belongs to its exact direct child URL. When the
  // parent has src, or two child declarations disagree, it is not evidence.
  // Unknown containers stay .bin; discovering audio does not probe its bytes.
  function declaredAudioFormats(audio) {
    const formats=new Map();
    if(audio.hasAttribute('src'))return formats;
    const sources=audio.querySelectorAll(':scope > source[src]');
    if(sources.length>64)return formats;
    for(const source of sources){
      const url=directMediaUrl(source.src);
      if(!url)continue;
      const mime=source.type.split(';',1)[0].trim().toLowerCase();
      const declared=structuredMimeFormats.get(mime);
      const format=declared?.[0]==='audio'?{ext:declared[1],mime}:null;
      if(!formats.has(url))formats.set(url,format);
      else if(formats.get(url)?.mime!==format?.mime)formats.set(url,null);
    }
    return formats;
  }

  function audioFormat(url,audio,formats) {
    const ext=X?.fileExt?.(url,'bin')||'bin';
    if(ext!=='bin')return {ext};
    return (formats||declaredAudioFormats(audio)).get(url)||{ext:'bin'};
  }

  // Intrinsic dimensions describe the decoded source, not every <source>
  // inside the player. A different rendition stays unknown until measured.
  function decodedVideoDimensions(video, url) {
    if (!video || !url || url !== directMediaUrl(video.currentSrc)) return { width: 0, height: 0 };
    return { width: video.videoWidth || 0, height: video.videoHeight || 0 };
  }

  function declaredCaptions(video, add, limit = 64, source = 'video-text-track') {
    // Only explicit WebVTT sidecars directly attached to this player.
    // Never enable a text track or fetch its URL during discovery.
    const tracks=video.querySelectorAll(':scope > track[src]');
    for(let i=0;i<Math.min(tracks.length,limit);i++){
      const track=tracks[i];
      const kind=track.getAttribute('kind')?.toLowerCase()??'subtitles';
      if(kind!=='captions'&&kind!=='subtitles')continue;
      let url;
      try{url=new URL(track.src);}catch{continue;}
      if(!/^https?:$/u.test(url.protocol)||url.username||url.password||!/\.vtt$/iu.test(url.pathname))continue;
      const language=track.getAttribute('srclang')||'';
      const detail=[track.getAttribute('label')?.trim().slice(0,96),
        /^[a-zA-Z0-9-]{1,35}$/u.test(language)?language:''].filter(Boolean).join(' · ');
      add({type:'subtitle',ext:'vtt',mime:'text/vtt',url:url.href,
        title:(kind==='captions'?'Captions':'Subtitles')+(detail?' · '+detail:''),
        source},source);
    }
  }

  async function collectEmbeddedCaptions(add,yieldCurrent) {
    const frames=document.getElementsByTagName('iframe');
    const limit=Math.min(frames.length,32);
    const candidates=Array.from({length:limit},(_,index)=>frames[index]);
    let inspected=0;
    for(const frame of candidates){
      if(!frame?.isConnected||!frame.hasAttribute('srcdoc'))continue;
      // The parent can only read documents that the browser already exposes
      // as same-origin. Do not enter opaque sandboxed or remote frames.
      const child=frame.contentDocument;
      if(child?.URL!=='about:srcdoc')continue;
      const provisional=[];
      const videos=child.getElementsByTagName('video');
      const count=Math.min(videos.length,24);
      for(let j=0;j<count&&inspected<96;j++,inspected++){
        if(!videos[j])break;
        declaredCaptions(videos[j],record=>provisional.push(record),16,'embedded-video-text-track');
        if((inspected+1)%12===0)await yieldCurrent();
      }
      if(frame.isConnected&&frame.contentDocument===child){
        for(const record of provisional)add(record,record.source);
      }
      if(inspected>=96)break;
    }
  }

  function recordFromElement(el) {
    if (Source?.tiktokPost?.(location.href)) return null;
    if (!(el instanceof Element)) return null;
    const article = el.closest('article');
    if (isX && article) {
      const records = xMediaForArticle(article);
      if (records.length) {
        if (el.closest('video,[data-testid="videoPlayer"],[data-testid="videoComponent"]')) {
          const video = el.closest('video') || el.closest('[data-testid="videoPlayer"],[data-testid="videoComponent"]')?.querySelector('video');
          const rec = xRecordForVideo(records,video,article);
          const dimensions = decodedVideoDimensions(video, rec?.url);
          if(rec)return { ...rec, width: rec.width || dimensions.width, height: rec.height || dimensions.height, source: 'x-api', pageUrl: location.href, hostname: location.hostname, ...semanticHintsForElement(video || el, rec.url), xPostMedia: true, contentPriority: 1400 };
        }
        if (!el.closest('video,[data-testid="videoPlayer"],[data-testid="videoComponent"]') && (el instanceof HTMLImageElement || el.closest('img'))) {
          const img = el instanceof HTMLImageElement ? el : el.closest('img');
          const displayed = directMediaUrl(img?.currentSrc);
          const original = X?.originalPhotoUrl?.(displayed || img?.src);
          // Bind the toolbar to this first-party photo, not to the first
          // photo in the article or an avatar with a matching filename.
          const key = original && X.mediaKey(original);
          const rec = key && records.find(r => r.type === 'photo' &&
            X.originalPhotoUrl(r.url) && X.mediaKey(r.url) === key);
          if (rec) {
            const exact = rec.url === displayed;
            return { ...rec, width: rec.width || (exact ? img.naturalWidth : 0),
              height: rec.height || (exact ? img.naturalHeight : 0), source: 'x-api',
              pageUrl: location.href, hostname: location.hostname,
              ...semanticHintsForElement(img, rec.url), xPostMedia: true, contentPriority: 1400 };
          }
        }
      }
    }

    if (el instanceof HTMLVideoElement || el instanceof HTMLSourceElement) {
      const video = el instanceof HTMLVideoElement ? el : el.closest('video');
      const url = directMediaUrl(el.currentSrc || el.src || el.getAttribute('src'));
      if (!url) return null;
      return decorateProviderRecord({ type: mediaKindFromUrl(url, 'video'), url, ext: X?.fileExt?.(url, 'mp4') || 'mp4', handle: location.hostname, title: document.title, context: lightContext(video||el), thumb: video?.poster || '', ...decodedVideoDimensions(video, url), source: 'video', filename: fileNameFromUrl(url), pageUrl: location.href, hostname: location.hostname });
    }

    if (el instanceof HTMLAudioElement) {
      const url = directMediaUrl(el.currentSrc || el.src || el.getAttribute('src'));
      if (!url) return null;
      return decorateProviderRecord({ type: 'audio', url, ...audioFormat(url,el), handle: location.hostname, title: document.title, context: lightContext(el), source: 'audio', filename: fileNameFromUrl(url), pageUrl: location.href, hostname: location.hostname });
    }

    const img = el instanceof HTMLImageElement ? el : el.closest('img');
    if (img) return imageRecord(img, 0, 'img');

    const bg = backgroundUrl(el);
    if (bg) {
      const url = directMediaUrl(bg);
      if (url) return { type: mediaKindFromUrl(url, 'photo'), url, ext: X?.fileExt?.(url, 'jpg') || 'jpg', handle: location.hostname, title: document.title, thumb: url, source: 'background', filename: fileNameFromUrl(url), pageUrl: location.href, hostname: location.hostname };
    }
    return null;
  }

  function registerShadowRoot(root) {
    if (!root || knownRoots.has(root)) return false;
    knownRoots.add(root);
    openRoots.push(root);
    return true;
  }

  async function discoverShadowRoots(start, yieldCurrent) {
    if (!start) return;
    const queue = [start];
    let inspected = 0;
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const root = queue[cursor];
      let walker;
      try { walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT); } catch (_) { walker = null; }
      if (!walker) continue;
      let el = walker.currentNode === root ? walker.nextNode() : walker.currentNode;
      while (el) {
        const shadow = el.shadowRoot;
        if (shadow) {
          // Existing open roots can acquire new nested roots between scans.
          registerShadowRoot(shadow);
          queue.push(shadow);
        }
        if (++inspected % 320 === 0) await yieldCurrent();
        el = walker.nextNode();
      }
    }
  }


  function collectRoots() {
    for (let i = openRoots.length - 1; i > 0; i--) {
      const host = openRoots[i]?.host;
      if (host && !host.isConnected) {
        knownRoots.delete(openRoots[i]);
        openRoots.splice(i, 1);
      }
    }
    return openRoots;
  }

  function looksLikeMedia(raw) {
    const s = String(raw || '');
    return MEDIA_EXT_RE.test(s) || /(?:mp3-preview|audio-preview|videoplayback)/i.test(s) || /^data:(?:image|video|audio)\//i.test(s) || /^blob:/i.test(s);
  }

  function resourceEntryToObservation(entry) {
    const raw = entry?.name;
    const initiator = String(entry?.initiatorType || '').toLowerCase();
    const mediaInitiator = initiator==='img'||initiator==='image'||initiator==='video'||initiator==='audio';
    // Native Resource Timing entries already carry browser-serialized absolute
    // HTTP(S) URLs. Skip ordinary stylesheet/script/fetch noise without a
    // second URL parse; keep normalization for all viable media candidates.
    if (!mediaInitiator && entry?.entryType==='resource' && typeof raw==='string' &&
        /^https?:\/\//.test(raw) && !looksLikeMedia(raw)) return null;
    const url = directMediaUrl(raw);
    if (!url || (!mediaInitiator && !looksLikeMedia(url))) return null;
    const fallback = initiator === 'video' ? 'video' : initiator === 'audio' ? 'audio' : 'photo';
    return {
      type: mediaKindFromUrl(url, fallback),
      url,
      initiator: initiator || 'resource',
      title: document.title,
      // The browser may decompress HTTP content encoding before saving.
      // A transfer can include framing, compression, an error, or only part
      // of a file. Only a browser-observed complete response provides a size.
      sizeBytes: entry?.responseStatus===200 ? Number(entry.decodedBodySize)||0 : 0
    };
  }

  function recordFromResource({type,url,initiator,title,sizeBytes}) {
    const fallback = initiator === 'video' ? 'video' : initiator === 'audio' ? 'audio' : 'photo';
    return {
      type,url,
      ext:X?.fileExt?.(url, fallback === 'video' ? 'mp4' : fallback === 'audio' ? 'mp3' : 'jpg') || 'bin',
      title,
      thumb:fallback === 'photo' ? url : '',
      sizeBytes,
      source:`network:${initiator}`
    };
  }

  function rememberResourceEntry(entry) {
    // Keep observations for removed tiles and old buffering windows, but
    // do not allocate display fields until a full scan consumes them.
    const rec = resourceEntryToObservation(entry);
    if (!rec?.url) return false;
    const key=rec.type+'|'+rec.url;
    const before=resourceRecordCache.get(key);
    if (before && ((!rec.sizeBytes && before.sizeBytes) ||
        (before.sizeBytes===rec.sizeBytes && before.initiator===rec.initiator && before.title===rec.title))) return false;
    resourceRecordCache.set(key,rec);
    return true;
  }

  function primeResourceObserver() {
    try {
      for (const entry of performance.getEntriesByType('resource')) rememberResourceEntry(entry);
      if (typeof PerformanceObserver === 'function') {
        const po = new PerformanceObserver((list) => {
          let changed = false;
          for (const entry of list.getEntries()) {
            if (rememberResourceEntry(entry)) changed = true;
          }
          if (changed) mediaRevision++;
        });
        po.observe({ type: 'resource', buffered: true });
      }
    } catch (_) {}
  }
  primeResourceObserver();

  async function stylesheetMedia() {
    if (!stylesheetCacheDirty) return stylesheetCache;
    const found = [];
    let seen = 0;
    const sheets = [...(document.styleSheets || [])];
    const visitedSheets = new Set();
    for (const sheet of sheets) {
      if (!sheet || visitedSheets.has(sheet)) continue;
      visitedSheets.add(sheet);
      let rules;
      try { rules = sheet.cssRules; } catch (_) { continue; }
      const base = sheet.href || document.baseURI;
      const stack = [...(rules || [])];
      while (stack.length) {
        const rule = stack.pop();
        if (rule?.type === CSSRule.IMPORT_RULE) {
          if (rule.styleSheet) sheets.push(rule.styleSheet);
          if (++seen % 220 === 0) await cooperativeYield();
          continue;
        }
        if (rule?.cssRules) stack.push(...rule.cssRules);
        const cssText = rule?.cssText || '';
        if (!/@font-face/i.test(cssText)) {
          for (const raw of extractCssUrls(cssText)) {
            const url = cssMediaUrl(raw, base);
            if (url) found.push({ type: mediaKindFromUrl(url, 'photo'), url, ext: X?.fileExt?.(url, 'jpg') || 'jpg', title: document.title, thumb: url, source: 'stylesheet' });
          }
        }
        if (++seen % 220 === 0) await cooperativeYield();
      }
    }
    stylesheetCache = found;
    stylesheetCacheDirty = false;
    return found;
  }

  function collectPriorityMedia() {
    const tiktok=tiktokCurrentPost(); if(tiktok)return tiktok;
    const map = new Map();
    let position = 0;
    const providerRec = providerPageRecord();
    const add = (input, source, boost = 0) => {
      if (!input?.url) return;
      const rec = decorateProviderRecord(bindVerifiedOriginal(input,providerRec));
      rec.position = Number(rec.position) || ++position;
      rec.source = rec.source || source || 'priority';
      rec.sources = rec.sources || [rec.source];
      rec.filename = rec.filename || fileNameFromUrl(rec.url);
      rec.pageUrl = rec.pageUrl || location.href;
      rec.hostname = rec.hostname || location.hostname;
      rec.contentPriority = Math.max(Number(rec.contentPriority) || 0, boost || 0);
      const key = `${rec.type || 'media'}|${rec.url}`;
      const old = map.get(key);
      if (!old) { map.set(key, rec); return; }
      map.set(key, {
        ...old,
        ...rec,
        thumb: Source?.preferThumbnail(rec.url,old.thumb,rec.thumb) || old.thumb || rec.thumb || '',
        width: Math.max(Number(old.width) || 0, Number(rec.width) || 0) || 0,
        height: Math.max(Number(old.height) || 0, Number(rec.height) || 0) || 0,
        contentPriority: Math.max(Number(old.contentPriority) || 0, Number(rec.contentPriority) || 0),
        viewportDistance: Math.min(Number(old.viewportDistance) || Number.MAX_SAFE_INTEGER, Number(rec.viewportDistance) || Number.MAX_SAFE_INTEGER),
        visible: Boolean(old.visible || rec.visible),
        xPostMedia: Boolean(old.xPostMedia || rec.xPostMedia),
        sources: [...new Set([...(old.sources || []), ...(rec.sources || []), old.source, rec.source].filter(Boolean))]
      });
    };

    // Provider-page records are semantic and cheap to produce, so surface them
    // before the broad DOM/network/style sweep.
    if (providerRec) add({ ...providerRec, contentPriority: 1100, visible: true, viewportDistance: 0 }, providerRec.source, 1100);

    if (isX) {
      // X is heavily virtualized. Scan only currently mounted tweet articles in
      // the instant lane, then let the lossless deep lane add everything else.
      const articles = document.querySelectorAll('article');
      for (const article of articles) {
        const apiRecords = xMediaForArticle(article);
        for (const rec of apiRecords) {
          const target = article.querySelector(rec.type === 'photo' ? 'img' : 'video') || article;
          add({ ...rec, source: 'x-api-fast', ...semanticHintsForElement(target, rec.url), xPostMedia: true, contentPriority: 1500 }, 'x-api-fast', 1500);
        }
        for (const img of article.querySelectorAll('img')) {
          const rec = imageRecord(img, ++position, 'x-fast-dom');
          if (rec) add(rec, 'x-fast-dom', rec.xPostMedia ? 1300 : rec.inArticle && !rec.xAvatar ? 700 : 0);
        }
        for (const video of article.querySelectorAll('video')) {
          const url = directMediaUrl(video.currentSrc || video.src);
          const hints = semanticHintsForElement(video, url || video.poster || '');
          if (url) add({ type: mediaKindFromUrl(url, 'video'), url, ext: X?.fileExt?.(url, 'mp4') || 'mp4', title: document.title, thumb: directMediaUrl(video.poster) || '', ...decodedVideoDimensions(video, url), source: 'x-fast-video', context: lightContext(video), filename: fileNameFromUrl(url), ...hints, xPostMedia: true, contentPriority: 1250 }, 'x-fast-video', 1250);
          const poster = directMediaUrl(video.poster);
          if (poster) add({ type: mediaKindFromUrl(poster, 'photo'), url: poster, ext: X?.fileExt?.(poster, 'jpg') || 'jpg', title: `${document.title} poster`, thumb: poster, source: 'x-fast-poster', ...semanticHintsForElement(video, poster), xPostMedia: true, contentPriority: 1180 }, 'x-fast-poster', 1180);
        }
      }
      // API records can arrive before their article is mounted. Keep them in the
      // instant lane too; the deep lane later reconciles dimensions/context.
      for (const bucket of xByTweet.values()) for (const rec of bucket.values()) add({ ...rec, source: 'x-api-fast', pageUrl: location.href, hostname: location.hostname, xPostMedia: true, contentPriority: 1450 }, 'x-api-fast', 1450);
    } else {
      const selector = 'main img,main video,main audio,article img,article video,article audio,[role="main"] img,[role="main"] video,[role="main"] audio';
      let nodes = [];
      try { nodes = document.querySelectorAll(selector); } catch (_) {}
      for (const node of nodes) {
        const tag = String(node.localName || '').toLowerCase();
        if (tag === 'img') {
          const rec = imageRecord(node, ++position, 'priority-img');
          if (rec) add(rec, 'priority-img', Math.max(500, Number(rec.contentPriority) || 0));
        } else if (tag === 'video') {
          const url = directMediaUrl(node.currentSrc || node.src);
          const hints = semanticHintsForElement(node, url || node.poster || '');
          if (url) add({ type: mediaKindFromUrl(url, 'video'), url, ext: X?.fileExt?.(url, 'mp4') || 'mp4', title: document.title, thumb: directMediaUrl(node.poster) || '', ...decodedVideoDimensions(node, url), source: 'priority-video', context: lightContext(node), filename: fileNameFromUrl(url), ...hints, contentPriority: Math.max(850, Number(hints.contentPriority) || 0) }, 'priority-video', 850);
          declaredCaptions(node,add);
        } else if (tag === 'audio') {
          const url = directMediaUrl(node.currentSrc || node.src);
          if (url) add({ type: 'audio', url, ...audioFormat(url,node), title: document.title, source: 'priority-audio', context: lightContext(node), filename: fileNameFromUrl(url), ...semanticHintsForElement(node, url), contentPriority: 850 }, 'priority-audio', 850);
        }
      }
    }

    return [...map.values()].sort((a, b) =>
      (Number(b.contentPriority) || 0) - (Number(a.contentPriority) || 0) ||
      (Number(a.viewportDistance) || 0) - (Number(b.viewportDistance) || 0) ||
      (Number(a.position) || 0) - (Number(b.position) || 0)
    );
  }

  async function collectPageMediaYielding(deep, yieldCurrent) {
    const tiktok=tiktokCurrentPost(); if(tiktok)return tiktok;
    if (shadowRootsDirty) {
      await discoverShadowRoots(document,yieldCurrent);
      shadowRootsDirty = false;
    }
    const map = new Map();
    let position = 0;
    const bestImages=new Set(), linkedPreviews=new Set();
    const observePreview=(url,preview)=>{
      bestImages.add(url);
      if(preview)linkedPreviews.add(preview);
    };
    const providerRec = providerPageRecord();
    const add = (input, source) => {
      if (!input?.url) return;
      const rec = decorateProviderRecord(bindVerifiedOriginal(input,providerRec));
      rec.position = Number(rec.position) || ++position;
      if (!rec.source) rec.source = source || 'page';
      if (!rec.sources) rec.sources = [rec.source];
      if (!rec.filename) rec.filename = fileNameFromUrl(rec.url);
      if (!rec.pageUrl) rec.pageUrl = location.href;
      if (!rec.hostname) rec.hostname = location.hostname;
      const key = `${rec.type || 'media'}|${rec.url}`;
      const old = map.get(key);
      if (!old) { map.set(key, rec); return; }
      const sources = new Set([...(old.sources || []), ...(rec.sources || []), old.source, rec.source].filter(Boolean));
      map.set(key, {
        ...old, ...rec,
        width: Math.max(Number(old.width) || 0, Number(rec.width) || 0) || 0,
        height: Math.max(Number(old.height) || 0, Number(rec.height) || 0) || 0,
        position: Math.min(Number(old.position) || rec.position, Number(rec.position) || old.position),
        thumb: Source?.preferThumbnail(rec.url,old.thumb,rec.thumb) || old.thumb || rec.thumb || '',
        title: old.title || rec.title || '',
        sources: [...sources],
        source: old.source || rec.source
      });
    };

    const selector = deep
      ? 'img,video,audio,a[href],link[href][as],link[href][type],object[data],embed[src],svg image,[style*="url(" i],[style*="image-set(" i]'
      : 'img,video,audio,svg image';
    let inspected = 0;
    for (const root of collectRoots()) {
      let nodes;
      try { nodes = root.querySelectorAll?.(selector) || []; } catch (_) { nodes = []; }
      for (const node of nodes) {
        // The viewer is an overlay, never another source page.
        if (viewer?.contains(node)) continue;
        const tag = String(node.localName || '').toLowerCase();
        if (tag === 'img') {
          add(imageRecord(node, ++position, 'img', observePreview), 'img');
        } else if (tag === 'video') {
          const urls = [node.currentSrc, node.src, ...[...node.querySelectorAll('source[src]')].map((n) => n.src)].map(directMediaUrl).filter(Boolean);
          for (const url of urls) add({ type: mediaKindFromUrl(url, 'video'), url, ext: X?.fileExt?.(url, 'mp4') || 'mp4', title: document.title, thumb: node.poster || '', ...decodedVideoDimensions(node, url), source: 'video', context: lightContext(node) }, 'video');
          declaredCaptions(node,add);
          if (node.poster) {
            const poster = directMediaUrl(node.poster);
            if (poster) add({ type: mediaKindFromUrl(poster, 'photo'), url: poster, ext: X?.fileExt?.(poster, 'jpg') || 'jpg', title: `${document.title} poster`, thumb: poster, source: 'video-poster' }, 'video-poster');
          }
        } else if (tag === 'audio') {
          const urls = [node.currentSrc, node.src, ...[...node.querySelectorAll('source[src]')].map((n) => n.src)].map(directMediaUrl).filter(Boolean);
          const formats=declaredAudioFormats(node);
          for (const url of urls) add({ type: 'audio', url, ...audioFormat(url,node,formats), title: document.title, source: 'audio', context: lightContext(node) }, 'audio');
        } else if (tag === 'a' && deep) {
          const url = directMediaUrl(node.href);
          if (url && looksLikeMedia(url)) add({ type: mediaKindFromUrl(url, IMAGE_EXT_RE.test(url) ? 'photo' : 'media'), url, ext: X?.fileExt?.(url, 'bin') || 'bin', title: node.textContent?.trim() || node.title || document.title, thumb: IMAGE_EXT_RE.test(url) ? url : '', source: 'link' }, 'link');
        } else if (tag === 'link' && deep) {
          const url = directMediaUrl(node.href || node.getAttribute('href'));
          const hint = `${node.getAttribute('as') || ''} ${node.getAttribute('type') || ''}`.toLowerCase();
          if (url && (looksLikeMedia(url) || /image|video|audio/.test(hint))) {
            const fallback = /video/.test(hint) ? 'video' : /audio/.test(hint) ? 'audio' : 'photo';
            add({ type: mediaKindFromUrl(url,fallback), url, ext: X?.fileExt?.(url,fallback==='video'?'mp4':fallback==='audio'?'mp3':'jpg') || 'bin', title: document.title, thumb: fallback==='photo'?url:'', source:'resource-hint', context:lightContext(node) }, 'resource-hint');
          }
        } else if ((tag === 'object' || tag === 'embed') && deep) {
          const url = directMediaUrl(tag === 'object' ? node.data || node.getAttribute('data') : node.src || node.getAttribute('src'));
          if (url && looksLikeMedia(url)) {
            const fallback = /audio/i.test(node.type || '') ? 'audio' : /video/i.test(node.type || '') ? 'video' : 'photo';
            add({ type:mediaKindFromUrl(url,fallback), url, ext:X?.fileExt?.(url,fallback==='video'?'mp4':fallback==='audio'?'mp3':'bin')||'bin', title:document.title, thumb:fallback==='photo'?url:'', source:tag, context:lightContext(node) }, tag);
          }
        } else if (tag === 'image') {
          const url = directMediaUrl(node.href?.baseVal || node.getAttribute('href'));
          if (url) add({ type: mediaKindFromUrl(url, 'photo'), url, ext: X?.fileExt?.(url, 'png') || 'png', title: document.title, thumb: url, source: 'svg-image' }, 'svg-image');
        }
        const inlineStyle = deep ? node.getAttribute?.('style') : '';
        if (inlineStyle && /(?:url|image-set)\(/i.test(inlineStyle)) {
          // CSSOM canonicalizes valid string-form image-set candidates into
          // url() without fetching them or guessing device scale or originals.
          const value = /image-set\(/i.test(inlineStyle) ? node.style?.cssText : inlineStyle;
          for (const raw of extractCssUrls(value)) {
            const url = cssMediaUrl(raw);
            if (url) add({ type: mediaKindFromUrl(url, 'photo'), url, ext: X?.fileExt?.(url, 'jpg') || 'jpg', title: node.getAttribute?.('aria-label') || node.getAttribute?.('title') || document.title, thumb: url, source: 'inline-css' }, 'inline-css');
          }
        }
        if (++inspected % 180 === 0) await yieldCurrent();
      }
    }

    let metaCount = 0;
    for (const meta of document.querySelectorAll('meta[property],meta[name]')) {
      const record = mediaMetaRecord(meta);
      if (!record) continue;
      add(record, 'metadata');
      if (++metaCount % 80 === 0) await yieldCurrent();
    }

    if (providerRec) add(providerRec, providerRec.source);
    for (const rec of jsonLdMediaRecords()) add(rec, rec.source || 'jsonld');

    if (deep) {
      await collectEmbeddedCaptions(add,yieldCurrent);
      const stylesheetRecords=await stylesheetMedia();
      // Freeze the resource input for this snapshot. New observations mark the
      // next revision; a constantly loading page cannot extend this loop.
      const networkRecords=Array.from(resourceRecordCache.values());
      for(const [records,source] of [[stylesheetRecords,'stylesheet'],[networkRecords,'network']]){
        let count=0,started=performance.now();
        for(let index=0;index<records.length;index++){
          add(source==='network'?recordFromResource(records[index]):records[index],source);
          count++;
          if(index+1<records.length&&(count>=96||(count%12===0&&performance.now()-started>=5))){
            await yieldCurrent();
            count=0;started=performance.now();
          }
        }
      }
    }
    if (isX) {
      for (const bucket of xByTweet.values()) for (const rec of bucket.values()) add({ ...rec, source: 'x-api', pageUrl: location.href, hostname: location.hostname }, 'x-api');
      for (const article of document.querySelectorAll('article')) {
        for (const rec of xMediaForArticle(article)) add({ ...rec, pageUrl: location.href, hostname: location.hostname }, rec.source || 'x-api');
      }
    }
    for(const rec of map.values()){
      if(!['photo','svg','gif'].includes(rec.type))continue;
      // A partial rendition remains manually selectable, but not when the
      // same URL is also the best observed image somewhere else on the page.
      rec.responsivePreview=linkedPreviews.has(rec.url)&&!bestImages.has(rec.url)&&!rec.original;
    }
    return [...map.values()].sort((a, b) => (a.position || 0) - (b.position || 0));
  }

  function changedMediaRoute(){
    return Object.assign(new Error('The page changed before the media scan finished.'),{code:'MFGX_PAGE_CHANGED'});
  }
  async function pageMediaSnapshot(force = false) {
    const url=location.href;
    if (!force && snapshotURL===url && snapshotRevision === mediaRevision && snapshotRecords.length) return snapshotRecords;
    if (snapshotPromise) {
      if(scanningURL!==url)throw changedMediaRoute();
      return snapshotPromise;
    }
    const targetRevision = mediaRevision;
    scanningURL=url;
    // Run the complete deep snapshot as a low-priority scheduled task when
    // Chromium exposes Prioritized Task Scheduling. Every scheduler.yield()
    // inside the scan then inherits background priority, keeping page input and
    // rendering ahead of MediaForge without dropping any discovery source.
    const navigationTarget=globalThis.navigation;
    let observedRouteChange=false;
    const onRouteChange=()=>{if(url!==location.href)observedRouteChange=true;};
    navigationTarget?.addEventListener?.('currententrychange',onRouteChange);
    const assertCurrent=()=>{if(observedRouteChange||url!==location.href)throw changedMediaRoute();};
    const yieldCurrent=async()=>{await cooperativeYield();assertCurrent();};
    snapshotPromise = postBackgroundTask(() => {assertCurrent();return collectPageMediaYielding(true,yieldCurrent);}).then((result) => {
      assertCurrent();
      snapshotRecords = result;
      snapshotRevision = targetRevision;
      snapshotURL=url;
      return result;
    }).finally(() => {
      navigationTarget?.removeEventListener?.('currententrychange',onRouteChange);
      snapshotPromise=null;scanningURL='';
    });
    return snapshotPromise;
  }

  function iconSvg(kind) {
    const paths = {
      view: '<path d="M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6S2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.6"/>',
      download: '<path d="M12 3v11m0 0 4-4m-4 4-4-4"/><path d="M5 19h14"/>',
      save: '<path d="M12 3v10m0 0 3.5-3.5M12 13 8.5 9.5"/><path d="M4 17v3h16v-3"/>',
      panel: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M15 4v16"/>',
      copy: '<rect x="8" y="8" width="11" height="11" rx="2"/><path d="M5 16H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
      close: '<path d="m6 6 12 12M18 6 6 18"/>',
      rotate: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
      fit: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
      one: '<path d="M8 7h3v10M8 17h6"/><path d="M17 8v8"/>',
      prev: '<path d="m15 5-7 7 7 7"/>',
      next: '<path d="m9 5 7 7-7 7"/>',
      flip: '<path d="M12 3v18"/><path d="m9 7-5 5 5 5M15 7l5 5-5 5"/>'
    };
    return `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[kind] || paths.download}</svg>`;
  }

  let bar = null;
  function ensureBar() {
    if (bar) return bar;
    bar = document.createElement('div');
    bar.id = 'mfgx-hoverbar';
    bar.setAttribute('role', 'toolbar');
    const defs = [
      ['view', 'View / zoom'],
      ['download', 'Download best/original'],
      ['save', 'Save as…'],
      ['gif', 'Save as GIF'],
      ['copy', 'Copy media URL'],
      ['panel', 'Open MediaForge GX panel']
    ];
    for (const [name, title] of defs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.action = name;
      btn.title = title;
      btn.setAttribute('aria-label', title);
      btn.innerHTML = name === 'gif' ? '<span class="mfgx-gif-label">GIF</span>' : iconSvg(name);
      bar.appendChild(btn);
    }
    document.documentElement.appendChild(bar);
    bar.addEventListener('pointerenter', () => clearTimeout(hideTimer));
    bar.addEventListener('pointerleave', () => scheduleHide(260));
    bar.addEventListener('click', onToolbarClick, true);
    return bar;
  }

  function updateHoverSettings() {
    if (!settings.integratePicviewer) detachPicviewer();
    if (!settings.hoverTools) bar?.classList.remove('mfgx-visible');
    if (currentTarget?.isConnected && currentRecord) placeBar(currentTarget, currentRecord);
  }

  function placeBar(target, rec) {
    const pvBar = augmentPicviewer(rec);
    const style = pvBar && settings.preferPicviewerBar && getComputedStyle(pvBar);
    const pvVisible = style && style.display !== 'none' && style.visibility === 'visible' && Number(style.opacity || 1) > 0.02;
    if (!settings.hoverTools || !target || !rec || pvVisible) {
      bar?.classList.remove('mfgx-visible');
      return;
    }
    const b = ensureBar();
    const r = target.getBoundingClientRect();
    if (r.width < 48 || r.height < 48) return;
    b.querySelector('[data-action="gif"]').hidden = !X?.gifConvertible?.(rec);
    for (const [action, label] of [['download', 'Download media'], ['save', 'Save as']]) {
      const button = b.querySelector('[data-action="' + action + '"]');
      const blocked = Source?.directMediaIssue(rec);
      button.disabled = Boolean(blocked);
      button.title = blocked || label;
    }
    b.classList.add('mfgx-visible');
    const width = b.offsetWidth || 270;
    const left = Math.max(8, Math.min(innerWidth - width - 8, r.left + 10));
    const top = Math.max(8, Math.min(innerHeight - 44, r.top + 10));
    b.style.left = `${left}px`;
    b.style.top = `${top}px`;
  }

  function scheduleHide(ms = 360) {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => bar?.classList.remove('mfgx-visible'), ms);
  }

  async function onToolbarClick(event) {
    const btn = event.target.closest('button[data-action]');
    if (!btn || btn.disabled || !currentRecord) return;
    event.preventDefault();
    event.stopPropagation();
    const action = btn.dataset.action;
    if (action === 'view') openViewer(currentRecord);
    if (action === 'download') await downloadRecord(currentRecord, false, btn);
    if (action === 'save') await downloadRecord(currentRecord, true, btn);
    if (action === 'gif') await convertGif(currentRecord, btn);
    if (action === 'copy') {
      await navigator.clipboard.writeText(currentRecord.url).catch(() => {});
      toast('Media URL copied', 'ok');
    }
    if (action === 'panel') await send({ type: 'mfgx:openPanel' });
  }

  async function downloadRecord(rec, saveAs, button) {
    button?.classList.add('mfgx-busy');
    const r = await send({ type: 'mfgx:download', record: rec, saveAs });
    button?.classList.remove('mfgx-busy');
    if (r?.ok) {
      button?.classList.add('mfgx-done');
      setTimeout(() => button?.classList.remove('mfgx-done'), 900);
      toast(saveAs ? 'Save dialog opened' : 'Download started', 'ok');
    } else toast(r?.error || 'Download failed', 'error');
    return r;
  }

  async function convertGif(rec, button) {
    await loadContentSettings();
    const sourceRequestId=crypto.randomUUID?.()||[...crypto.getRandomValues(new Uint8Array(18))].map(x=>x.toString(16).padStart(2,'0')).join('');
    if(pendingGifJobs.size>=128)pendingGifJobs.delete(pendingGifJobs.keys().next().value);
    const pending={queued:false,outcome:null};
    pendingGifJobs.set(sourceRequestId,pending);
    button?.classList.add('mfgx-busy');
    const r = await send({ type: 'mfgx:convertGif', sourceRequestId, record: rec, options: { fps: settings.gifFps, maxWidth: settings.gifMaxWidth, quality: settings.gifQuality } });
    button?.classList.remove('mfgx-busy');
    if (r?.ok) {
      pending.queued=true;
      if(pending.outcome)showSourceGifOutcome(sourceRequestId,pending.outcome);
      else toast('GIF conversion queued in the background','ok',r.sourceRecoveryAvailable===true?r:null);
    } else {
      pendingGifJobs.delete(sourceRequestId);
      toast(r?.error || 'GIF conversion failed to start', 'error');
    }
    return r;
  }
  function showSourceGifOutcome(sourceRequestId,report){
    if(!report.retryable)pendingGifJobs.delete(sourceRequestId);
    if(report.cancelled){toast('GIF export canceled. Nothing was saved.','info');return;}
    if(report.ok){toast('GIF saved','ok');return;}
    toast(report.error||'GIF export failed','error',report.retryable?report:null);
  }

  function releaseKeyboardToolbar() {
    if(!keyboardVideo)return;
    keyboardVideo=null;
    hoverGeneration++;
    clearTimeout(hoverTimer);
    clearTimeout(hideTimer);
    currentTarget=currentRecord=null;
    detachPicviewer();
    bar?.classList.remove('mfgx-visible');
  }

  document.addEventListener('focusin',event=>{
    const target=event.target;
    if(bar?.contains(target)){clearTimeout(hideTimer);return;}
    releaseKeyboardToolbar();
    if(!(target instanceof HTMLVideoElement)||!target.matches(':focus-visible')||viewer?.contains(target))return;
    // A video the page already made focusable can reveal the same toolbar.
    // Do not change the page's tab stops, move focus, or capture keys.
    keyboardVideo=target;
    const generation=++hoverGeneration;
    clearTimeout(hoverTimer);
    clearTimeout(hideTimer);
    currentTarget=currentRecord=null;
    detachPicviewer();
    bar?.classList.remove('mfgx-visible');
    const reveal=()=>{
      if(hoverGeneration!==generation||keyboardVideo!==target||document.activeElement!==target||!target.isConnected)return;
      const record=recordFromElement(target);
      if(!record)return;
      currentTarget=target;currentRecord=record;
      placeBar(target,record);
    };
    if(readingInitialSettings)void loadContentSettings().then(reveal,()=>{});
    else reveal();
  },true);
  document.addEventListener('focusout',event=>{
    if(!keyboardVideo||event.relatedTarget!==null)return;
    queueMicrotask(()=>{
      if(document.activeElement!==keyboardVideo&&!bar?.contains(document.activeElement))releaseKeyboardToolbar();
    });
  },true);

  document.addEventListener('pointerover', (event) => {
    const t = event.target instanceof Element ? event.target : null;
    if (!t) return;
    const ownUi=t.closest('#mfgx-hoverbar,.mfgx-viewer,#mfgx-toast');
    if(!ownUi)releaseKeyboardToolbar();
    clearTimeout(hoverTimer);
    const generation = ++hoverGeneration;
    if(ownUi)return;
    if (t.closest('#pv-float-bar-container')) {
      // The upstream toolbar may appear after our bounded hover callback.
      if (currentTarget?.isConnected && currentRecord) placeBar(currentTarget, currentRecord);
      return;
    }
    const directTarget = t.closest('img,video,audio');
    if (directTarget && directTarget !== currentTarget) {
      // A click must not use the preceding thumbnail during the hover delay.
      currentTarget = currentRecord = null;
      detachPicviewer();
      bar?.classList.remove('mfgx-visible');
    }
    hoverTimer = setTimeout(async () => {
      const rec = recordFromElement(t);
      if (!rec || !t.isConnected) {
        currentTarget = currentRecord = null;
        detachPicviewer();
        return;
      }
      if (readingInitialSettings) await loadContentSettings();
      if (generation !== hoverGeneration || !t.isConnected) return;
      currentRecord = rec;
      currentTarget = t instanceof HTMLSourceElement ? t.parentElement : (t.closest('img,video') || t);
      placeBar(currentTarget, rec);
    }, 55);
  }, true);

  document.addEventListener('pointerout', (event) => {
    if(keyboardVideo)return;
    if (event.relatedTarget === null) {
      hoverGeneration++;
      clearTimeout(hoverTimer);
    }
    if (event.target === currentTarget || event.target?.closest?.('img,video') === currentTarget) scheduleHide(520);
  }, true);

  // ---- Picviewer CE+ coexistence bridge ---------------------------------
  function detachPicviewer() {
    picviewerSlot?.remove();
    picviewerSlot = picviewerRecord = null;
  }

  function augmentPicviewer(record) {
    const pv = settings.integratePicviewer && document.getElementById('pv-float-bar-container');
    if (!pv || !record || !currentTarget?.isConnected) { detachPicviewer(); return null; }
    if (picviewerSlot?.parentElement !== pv) detachPicviewer();
    if (!picviewerSlot) {
      const slot = document.createElement('span');
      slot.className = 'mfgx-pvce-slot';
      const dl = document.createElement('button');
      dl.type = 'button'; dl.className = 'mfgx-pvce-btn'; dl.setAttribute('aria-label','MediaForge: download selected media'); dl.textContent = 'GX↓';
      const gif = document.createElement('button');
      gif.type = 'button'; gif.className = 'mfgx-pvce-btn mfgx-pvce-gif'; gif.title = 'MediaForge GX: save as real GIF'; gif.textContent = 'GIF';
      const act = (button, action) => button.addEventListener('click', e => {
        e.preventDefault(); e.stopPropagation();
        if (!settings.integratePicviewer || !currentTarget?.isConnected || !picviewerRecord ||
            button.disabled || button.hidden || picviewerSlot !== slot) return;
        void action(picviewerRecord);
      }, true);
      act(dl,r=>downloadRecord(r,false,dl));
      act(gif,r=>convertGif(r,gif));
      slot.append(dl, gif);
      pv.appendChild(slot);
      picviewerSlot = slot;
    }
    picviewerRecord = record;
    const download = picviewerSlot.firstElementChild;
    const issue = Source?.directMediaIssue(record);
    download.disabled = Boolean(issue);
    download.title = issue || 'MediaForge GX: best/original download' + (record.filename ? ' · '+record.filename : '');
    picviewerSlot.lastElementChild.hidden = !X?.gifConvertible?.(record);
    return pv;
  }

  // ---- X inline action buttons ------------------------------------------
  function findActionBar(article) {
    const anchor = article.querySelector('[data-testid="like"],[data-testid="unlike"],[data-testid="reply"],[data-testid="retweet"],[data-testid="unretweet"]');
    return anchor?.closest('[role="group"]') || null;
  }

  function decorateXArticle(article) {
    if (!isX) return;
    const existing = article.querySelector(':scope .mfgx-x-slot');
    if (!settings.xButtons) {
      existing?.remove();
      return;
    }
    const records = xMediaForArticle(article);
    const selectClip = records => records.find(r=>r.type==='gif'&&X.gifConvertible(r))||records.find(X.gifConvertible);
    if(existing){
      existing.hidden=!records.length;
      existing.querySelector('.mfgx-x-gif').hidden=!selectClip(records);
      existing.querySelector('button:not(.mfgx-x-gif)').title=records.length>1?`Download ${records.length} media files in best/original quality`:'Download in best/original quality';
      return;
    }
    if (!records.length) return;
    const actionBar = findActionBar(article);
    if (!actionBar) return;

    const slot = document.createElement('div');
    slot.className = 'mfgx-x-slot';
    const dl = document.createElement('button');
    dl.type = 'button'; dl.className = 'mfgx-x-btn'; dl.title = records.length > 1 ? `Download ${records.length} media files in best/original quality` : 'Download in best/original quality';
    dl.innerHTML = iconSvg('download');
    dl.addEventListener('click', async (e) => {
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      dl.classList.add('mfgx-busy');
      const r = await send({ type: 'mfgx:downloadBatch', records:xMediaForArticle(article) });
      dl.classList.remove('mfgx-busy');
      if (r?.started) { dl.classList.add('mfgx-done'); setTimeout(() => dl.classList.remove('mfgx-done'), 1100); toast(`${r.started} download${r.started === 1 ? '' : 's'} started`, 'ok'); }
      else toast(r?.error || 'Download failed', 'error');
    }, true);
    slot.appendChild(dl);

    const gif = document.createElement('button');
    gif.type = 'button'; gif.className = 'mfgx-x-btn mfgx-x-gif'; gif.title = 'Save the video or animation in this post as a GIF'; gif.textContent = 'GIF';
    gif.hidden=!selectClip(records);
    gif.addEventListener('click', (e) => {
      e.preventDefault();e.stopPropagation();e.stopImmediatePropagation();
      const pick=selectClip(xMediaForArticle(article));
      if(pick)convertGif(pick,gif);else toast('No direct video is available for this post yet.', 'error');
    }, true);
    slot.appendChild(gif);
    actionBar.appendChild(slot);
  }

  function markXDirty(node) {
    if (!isX || !(node instanceof Element)) return;
    if (node.matches?.('article')) dirtyXArticles.add(node);
    const parent = node.closest?.('article');
    if (parent) dirtyXArticles.add(parent);
    for (const article of node.querySelectorAll?.('article') || []) dirtyXArticles.add(article);
  }

  function scanX() {
    if (!isX) return;
    if (fullXScanNeeded || dirtyXTweetIds.size) {
      for (const article of document.querySelectorAll('article')) {
        if(fullXScanNeeded||dirtyXTweetIds.has(articleIdentity(article)?.tweetId))dirtyXArticles.add(article);
      }
      fullXScanNeeded = false;dirtyXTweetIds.clear();
    }
    for (const article of dirtyXArticles) {
      dirtyXArticles.delete(article);
      if (!article.isConnected) continue;
      try { decorateXArticle(article); } catch (_) {}
    }
  }

  function queueScan(node = null, full = false) {
    if (full) fullXScanNeeded = true;
    if (node) markXDirty(node);
    if (scanQueued || !isX || readingInitialSettings) return;
    scanQueued = true;
    requestAnimationFrame(() => { scanQueued = false; scanX(); });
  }

  const observer = new MutationObserver((mutations) => {
    const elements = new Set();
    let pageChanged = false, overflow = false;
    // A delivery can report both a newly inserted root and every nested
    // addition. Visit each covered subtree once, with a bounded full fallback.
    function added(element) {
      if (overflow) return;
      if (elements.size >= 2048) {
        overflow = true;
        elements.clear();
      } else elements.add(element);
    }
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes || []) {
        pageChanged = true;
        if (node instanceof Element) {
          added(node);
          shadowRootsDirty = true;
        }
      }
      if (mutation.type === 'attributes' && mutation.target.matches('video,video source')) {
        added(mutation.target);
        pageChanged = true;
      }
      if ((mutation.removedNodes?.length || 0) > 0) pageChanged = true;
    }
    if (overflow) {
      stylesheetCacheDirty = true;
      queueScan(null, true);
    } else {
      for (const element of elements) {
        let parent = element.parentElement;
        let covered = false;
        for (let depth = 0; parent && depth < 16; depth++, parent = parent.parentElement) {
          if (elements.has(parent)) { covered = true; break; }
        }
        if (covered) continue;
        if (!stylesheetCacheDirty && (element.matches('style,link[rel~="stylesheet"]') ||
            element.querySelector('style,link[rel~="stylesheet"]'))) stylesheetCacheDirty = true;
        queueScan(element);
      }
    }
    if (pageChanged) mediaRevision++;
  });
  function startObserver() {
    // No generic-page MutationObserver and no eager deep scan: those are the
    // biggest avoidable background costs on SPA-heavy sites. Generic media is
    // scanned only when the panel requests it. X still needs a tiny targeted
    // observer to keep its inline action buttons current.
    if (isX) {
      observer.observe(document.documentElement, { childList: true, subtree: true,attributes:true,attributeFilter:['src','poster'] });
      document.addEventListener('loadedmetadata',e=>{if(e.target instanceof HTMLVideoElement)queueScan(e.target);},true);
      queueScan(null, true);
    }
  }
  if (document.documentElement) startObserver();
  else document.addEventListener('DOMContentLoaded', startObserver, { once: true });

  // ---- Viewer ------------------------------------------------------------
  let viewer = null, viewerSession = null;
  function openViewer(initial) {
    if (!initial?.url) return;
    if (!viewer) viewer = createViewer();
    const session = { returnFocus: viewerSession ? viewerSession.returnFocus : document.activeElement };
    viewerSession = session;
    viewer.hidden = false;
    viewer.dataset.open = '1';
    document.documentElement.classList.add('mfgx-viewing');
    const status = viewer.querySelector('.mfgx-viewer-status');
    status.textContent = 'Finding gallery items…';
    viewer.__render = renderViewer;
    renderViewer([initial], 0);
    viewer.querySelector('[data-vaction="close"]').focus({preventScroll:true});

    // Use the same cooperative discovery engine as the sidebar. Do not
    // redraw the selected media when the rest of the gallery arrives.
    pageMediaSnapshot(true).then(records => {
      if (viewerSession !== session) return;
      // Loading an off-page selection in the viewer can itself appear in
      // Resource Timing. Do not move that item into the middle of its gallery.
      const matched = records.findIndex(record => record.url === initial.url && !String(record.source).startsWith('network:'));
      const gallery = matched < 0 ? [initial, ...records.filter(record => record.url !== initial.url)] : records.slice();
      const selected = Math.max(0, matched);
      gallery[selected] = initial;
      updateViewerGallery(gallery, selected);
      status.textContent = '';
    }, () => {
      if (viewerSession === session) status.textContent = 'Gallery unavailable. Selected media stays open.';
    });

    function renderViewer(list, idx) {
      const index = Math.max(0, Math.min(list.length - 1, idx));
      const rec = list[index] || initial;
      updateViewerGallery(list, index);
      viewer.__record = rec;
      const stage = viewer.querySelector('.mfgx-viewer-stage');
      stage.querySelector('video')?.pause();
      stage.replaceChildren();
      let media;
      if (rec.type === 'video' || rec.type === 'gif') {
        media = document.createElement('video');
        media.src = rec.url; media.controls = true; media.loop = rec.type === 'gif'; media.autoplay = true; media.playsInline = true;
      } else {
        media = document.createElement('img'); media.src = rec.url; media.alt = rec.title || 'Media';
      }
      media.className = 'mfgx-viewer-media';
      media.dataset.scale = '1'; media.dataset.rotate = '0'; media.dataset.flip = '1';
      stage.appendChild(media);
      viewer.querySelector('.mfgx-viewer-title').textContent = `${rec.type?.toUpperCase?.() || 'MEDIA'} · ${X?.qualityLabel?.(rec) || ''}`;
      viewer.querySelector('[data-vaction="gif"]').hidden = !X?.gifConvertible?.(rec);
    }
  }

  function updateViewerGallery(list, index) {
    viewer.__list = list;
    viewer.__index = index;
    viewer.querySelector('.mfgx-viewer-count').textContent = `${index + 1} / ${list.length}`;
    viewer.querySelector('[data-vaction="prev"]').setAttribute('aria-disabled', String(index <= 0));
    viewer.querySelector('[data-vaction="next"]').setAttribute('aria-disabled', String(index >= list.length - 1));
  }

  function createViewer() {
    const root = document.createElement('div');
    root.className = 'mfgx-viewer';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'MediaForge media viewer');
    root.hidden = true;
    const chromeBar = document.createElement('div'); chromeBar.className = 'mfgx-viewer-chrome';
    const title = document.createElement('div'); title.className = 'mfgx-viewer-title';
    const count = document.createElement('div'); count.className = 'mfgx-viewer-count';
    const status = document.createElement('div'); status.className = 'mfgx-viewer-status';
    status.setAttribute('role', 'status');
    const info = document.createElement('div'); info.className = 'mfgx-viewer-info';
    info.append(title, status);
    const tools = document.createElement('div'); tools.className = 'mfgx-viewer-tools';
    const defs = [['prev','Previous'],['next','Next'],['fit','Fit'],['one','1:1'],['rotate','Rotate'],['flip','Flip'],['download','Download'],['gif','GIF'],['close','Close']];
    for (const [name, label] of defs) {
      const b = document.createElement('button'); b.type = 'button'; b.dataset.vaction = name; b.title = label; b.setAttribute('aria-label', label);
      b.innerHTML = name === 'gif' ? '<span class="mfgx-gif-label">GIF</span>' : iconSvg(name);
      tools.appendChild(b);
    }
    chromeBar.append(info, count, tools);
    const stage = document.createElement('div'); stage.className = 'mfgx-viewer-stage';
    root.append(chromeBar, stage);
    document.documentElement.appendChild(root);

    root.addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-vaction]');
      if (!b || b.getAttribute('aria-disabled') === 'true') return;
      const action = b.dataset.vaction;
      const media = root.querySelector('.mfgx-viewer-media');
      const rec = root.__record;
      if (action === 'close') closeViewer();
      else if (action === 'prev' || action === 'next') root.__render(root.__list, root.__index + (action === 'next' ? 1 : -1));
      else if (action === 'download') downloadRecord(rec, false, b);
      else if (action === 'gif') convertGif(rec, b);
      else if (media) {
        if (action === 'fit') { media.dataset.scale = '1'; media.style.maxWidth = '100%'; media.style.maxHeight = '100%'; }
        if (action === 'one') { media.dataset.scale = '1'; media.style.maxWidth = 'none'; media.style.maxHeight = 'none'; }
        if (action === 'rotate') media.dataset.rotate = String((Number(media.dataset.rotate) + 90) % 360);
        if (action === 'flip') media.dataset.flip = String(Number(media.dataset.flip) * -1);
        applyTransform(media);
      }
    }, true);

    stage.addEventListener('wheel', (e) => {
      const media = root.querySelector('.mfgx-viewer-media');
      if (!media) return;
      e.preventDefault();
      media.dataset.scale = String(Math.min(8, Math.max(0.1, Number(media.dataset.scale || 1) * (e.deltaY < 0 ? 1.12 : 0.89))));
      media.style.maxWidth = 'none'; media.style.maxHeight = 'none';
      applyTransform(media);
    }, { passive: false });
    root.addEventListener('dblclick', (e) => { if (e.target === root || e.target === stage) closeViewer(); });
    return root;
  }

  function applyTransform(media) {
    const scale = Number(media.dataset.scale || 1), rotate = Number(media.dataset.rotate || 0), flip = Number(media.dataset.flip || 1);
    media.style.transform = `scale(${scale * flip},${scale}) rotate(${rotate}deg)`;
  }

  function closeViewer() {
    if (!viewerSession) return;
    const {returnFocus} = viewerSession;
    viewerSession = null;
    viewer.hidden = true; viewer.dataset.open = '0';
    viewer.querySelector('video')?.pause?.();
    viewer.querySelector('.mfgx-viewer-stage').replaceChildren();
    viewer.__list = [];
    viewer.__render = viewer.__record = null;
    document.documentElement.classList.remove('mfgx-viewing');
    if (returnFocus?.isConnected) returnFocus.focus?.({preventScroll:true});
  }

  document.addEventListener('keydown', (e) => {
    if (!viewer || viewer.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); closeViewer(); return; }
    if (!viewer.contains(e.target) || e.target instanceof HTMLMediaElement || e.altKey || e.ctrlKey || e.metaKey) return;
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    const index = viewer.__index + step;
    e.preventDefault();
    if (index >= 0 && index < viewer.__list.length) viewer.__render(viewer.__list,index);
  }, true);

  // ---- Toast -------------------------------------------------------------
  function toast(message, kind = 'info', gif = null) {
    let node = document.getElementById('mfgx-toast');
    if (!node) {
      node = document.createElement('div'); node.id = 'mfgx-toast'; document.documentElement.appendChild(node);
    }
    const status=document.createElement('span');
    status.textContent=message;
    status.setAttribute('role','status');
    node.replaceChildren(status);node.dataset.kind=kind;node.classList.add('mfgx-toast-show');
    const actionable=Boolean(gif?.jobId&&Number.isInteger(gif.converterTabId));
    node.toggleAttribute('data-actionable',actionable);
    if(actionable){
      const open=document.createElement('button');
      open.type='button';open.textContent='Open GIF converter';
      open.addEventListener('click',async event=>{
        if(!event.isTrusted||open.disabled||!open.isConnected)return;
        open.disabled=true;
        const result=await send({type:'mfgx:openSourceGif',jobId:gif.jobId,converterTabId:gif.converterTabId});
        if(!open.isConnected)return;
        if(result?.ok){open.disabled=false;return;}
        toast(result?.error||'Could not reopen the GIF converter.','error');
      });
      node.append(open);
    }
    clearTimeout(toastTimer);
    toastTimer=setTimeout(()=>{
      node.replaceChildren();node.removeAttribute('data-actionable');node.classList.remove('mfgx-toast-show');
    },actionable?30000:2600);
  }

  const documentKey=Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);

  function fastFrameSnapshot() {
    return {
      page: {
        title: document.title,
        url: location.href,
        hostname: location.hostname,
        isX,
        provider: pageProvider,
        top: window.top === window
      },
      documentKey,
      records: collectPriorityMedia(),
      phase: 'priority'
    };
  }

  async function frameSnapshot(force = false) {
    // Generic pages do not keep a mutation observer running just to invalidate
    // scan caches. A panel snapshot always re-reads the live DOM instead.
    // X keeps targeted dirty-article tracking for its inline action buttons.
    const mustRefresh = force || !isX;
    if (mustRefresh) {
      stylesheetCacheDirty = true;
      shadowRootsDirty = true;
    }
    let records;
    const url=location.href;
    try {records=await pageMediaSnapshot(mustRefresh);}
    catch(error){if(error?.code==='MFGX_PAGE_CHANGED')return {ok:false,reason:'page-changed'};throw error;}
    if(url!==location.href)return {ok:false,reason:'page-changed'};
    return {
      page: {
        title: document.title,
        url,
        hostname: location.hostname,
        isX,
        provider: pageProvider,
        top: window.top === window
      },
      documentKey,
      records
    };
  }
  try {
    Object.defineProperty(globalThis, '__MFGX_FRAME_FAST_SNAPSHOT__', {
      value: fastFrameSnapshot,
      configurable: true,
      enumerable: false
    });
  } catch (_) {
    globalThis.__MFGX_FRAME_FAST_SNAPSHOT__ = fastFrameSnapshot;
  }
  try {
    Object.defineProperty(globalThis, '__MFGX_FRAME_SNAPSHOT__', {
      value: frameSnapshot,
      configurable: true,
      enumerable: false
    });
  } catch (_) {
    globalThis.__MFGX_FRAME_SNAPSHOT__ = frameSnapshot;
  }

// First-party article extraction, invoked only by the Workshop user action.
  // It never fetches a URL, interprets site rules, clones HTML or reads editors.
  function reviewedReadableArticle() {
    const excluded='script,style,template,noscript,nav,aside,footer,form,input,textarea,select,button,[contenteditable],[role~="textbox"],[role~="navigation"],[role~="complementary"],[role~="contentinfo"],[role~="form"],[hidden],[inert],[aria-hidden="true"]';
    const skipped=el=>{
      if(el.matches(excluded))return true;
      const css=getComputedStyle(el);
      return css.display==='none' || css.visibility==='hidden' || css.visibility==='collapse' || css.contentVisibility==='hidden' || css.opacity==='0';
    };
    let examined=0;
    const candidates=document.body && document.createTreeWalker(document.body,NodeFilter.SHOW_ELEMENT,{
      acceptNode:el=>++examined<=4000 && el.matches(excluded) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    const mainLandmark='main,[role~="main"]';
    let article=null, landmark=null, multipleLandmarks=false;
    for(let el=candidates?.nextNode();el;el=candidates.nextNode()){
      if(examined>4000)return {ok:false,reason:'complex'};
      const isArticle=el.localName==='article'&&!el.parentElement?.closest('article');
      const isLandmark=el.matches(mainLandmark)&&!el.parentElement?.closest(mainLandmark);
      if((!isArticle&&!isLandmark) || !el.getClientRects().length)continue;
      let blocked=false;
      for(let parent=el;parent&&parent!==document.documentElement;parent=parent.parentElement){
        if(skipped(parent)){blocked=true;break;}
      }
      if(blocked)continue;
      if(isArticle){
        if(article)return {ok:false,reason:'ambiguous'};
        article=el;
      }
      if(isLandmark){
        if(landmark)multipleLandmarks=true;else landmark=el;
      }
    }
    // A sole semantic article is still authoritative. Without one, many
    // documentation sites label the reading area with a main landmark.
    if(!article&&multipleLandmarks)return {ok:false,reason:'ambiguous-main'};
    article??=landmark;
    if(!article)return {ok:false,reason:'no-article'};
    const selector='h1,h2,h3,h4,h5,h6,p,blockquote,pre,li,dt,dd,figcaption';
    let visited=0,tooMany=false,used=0,block=null,pending='';
    const paragraphs=[];
    function flush() {
      const raw=pending.replace(/\r\n?/g,'\n');
      const clean=(block?.localName==='pre'?raw:raw.replace(/[^\S\n]+/gu,' ').replace(/ *\n */gu,'\n')).trim();
      if(clean)paragraphs.push(clean);
      pending='';
    }
    const walker=document.createTreeWalker(article,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT,{
      acceptNode:node=>{
        if(++visited>1600){tooMany=true;return NodeFilter.FILTER_ACCEPT;}
        if(node.nodeType===Node.ELEMENT_NODE && skipped(node))return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    for(let node=walker.nextNode();node;node=walker.nextNode()){
      if(tooMany)return {ok:false,reason:'complex'};
      const el=node.nodeType===Node.ELEMENT_NODE?node:node.parentElement;
      const own=el?.closest(selector);
      if(!own || !article.contains(own))continue;
      if(own!==block){flush();block=own;}
      if(node.nodeType!==Node.TEXT_NODE && el.localName!=='br')continue;
      const chunk=node.nodeType===Node.TEXT_NODE?node.nodeValue:'\n';
      used+=chunk.length;
      if(used>32768)return {ok:false,reason:'too-long'};
      pending+=node.nodeType===Node.TEXT_NODE && block.localName!=='pre'?chunk.replace(/\s+/gu,' '):chunk;
    }
    flush();
    const text=paragraphs.join('\n\n');
    if(!text)return {ok:false,reason:'no-article'};
    if(text.length>32768)return {ok:false,reason:'too-long'};
    return {ok:true,text,hostname:location.hostname,title:document.title.slice(0,160)};
  }

  // No downloaded or executable rules. An optional simple ASCII ID/class can
  // identify multiple visible anchors, but only one exact destination.
  function reviewedNextPage(selector='') {
    if(typeof selector!=='string'||(selector&&!/^(?:a)?[.#][A-Za-z_][A-Za-z0-9_-]{0,63}$/u.test(selector)))
      return {ok:false,reason:'invalid-selector'};
    const page=new URL(location.href);
    if(page.href.length>2048)return {ok:false,reason:'unsupported'};
    let inspected=0;
    let target=null;
    const walker=document.createTreeWalker(document.documentElement,NodeFilter.SHOW_ELEMENT);
    for(let node=walker.nextNode();node;node=walker.nextNode()) {
      if(++inspected>6000)return {ok:false,reason:'complex'};
      if(selector){
        if(node.localName!=='a'||!node.hasAttribute('href')||!node.matches(selector))continue;
        if(node.closest('[hidden],[inert],[aria-hidden="true"]')||!node.getClientRects().length||
           getComputedStyle(node).visibility!=='visible')continue;
        if(node.checkVisibility&&!node.checkVisibility({opacityProperty:true,visibilityProperty:true}))continue;
      }else if(!node.matches('link[rel~="next" i][href],a[rel~="next" i][href]'))continue;
      const raw=node.getAttribute('href');
      if(!raw?.trim() || raw.length>2048)return {ok:false,reason:'unsupported'};
      let next;
      try {next=new URL(raw,document.baseURI);}
      catch {return {ok:false,reason:'unsupported'};}
      if(next.origin!==page.origin || next.protocol!==page.protocol || next.username || next.password || next.href.length>2048)
        return {ok:false,reason:'unsupported'};
      if(next.pathname===page.pathname && next.search===page.search)
        return {ok:false,reason:'same-page'};
      if(target!==null && target!==next.href)return {ok:false,reason:selector?'ambiguous-selector':'ambiguous'};
      target=next.href;
    }
    return target ? {ok:true,source:page.href,target} : {ok:false,reason:selector?'selector-not-found':'no-next'};
  }

  // Explicit, bounded page-level observation. No monitoring when idle and no
  // entry attribution, URL or resource names shared with Workshop.
  const pageSampleMs=3000,pageTaskLimit=128,pageResourceLimit=128,pageShiftLimit=128,pageFrameLimit=128,longTaskFloorMs=50;
  let activePageSample=null,lastSampleRoute='',sampleRouteVersion=0;
  function isWorkshopSender(sender){
    return sender.id===chrome.runtime.id && typeof sender.url==='string' &&
      sender.url.split(/[?#]/u,1)[0]===chrome.runtime.getURL('workshop.html') &&
      window===window.top && /^https?:$/.test(location.protocol);
  }
  // Only measure one uninterrupted foreground video during the explicit
  // request. Keep the element and its source in this frame; report counters.
  // Local ephemeral equivalence key. The source itself never leaves this frame.
  const playbackScopes=new WeakMap();
  function playbackScope(video,source,stream,rate){
    const old=playbackScopes.get(video);
    const sameStream=stream===null?!old?.stream:old?.stream?.deref()===stream;
    if(old?.source===source&&sameStream&&old.rate===rate)return old.key;
    const key=Array.from(crypto.getRandomValues(new Uint8Array(12)),x=>x.toString(16).padStart(2,'0')).join('');
    playbackScopes.set(video,{source,stream:stream?new WeakRef(stream):null,rate,key});
    return key;
  }
  function beginPlaybackObservation(sampleStart,sampleEnd) {
    const events=['pause','seeking','emptied','ended','ratechange'];
    let video=null, baseline=null, source='', stream=null, rate=0, began=0, interrupted=false;
    function quality(node){
      try {
        const q=node.getVideoPlaybackQuality();
        const total=q.totalVideoFrames,dropped=q.droppedVideoFrames;
        if(Number.isSafeInteger(total)&&Number.isSafeInteger(dropped)&&dropped>=0&&total>=dropped)
          return {total,dropped};
      } catch {}
      return null;
    }
    function oneVideo(){
      const all=document.getElementsByTagName('video');
      if(all.length>12)return null;
      let only=null;
      for(const node of all){
        if(node.paused||node.ended||node.seeking||node.readyState<2)continue;
        if(only)return null;
        only=node;
      }
      return only;
    }
    function interrupt(){interrupted=true;}
    function competing(event){if(video&&event.target!==video&&event.target?.localName==='video')interrupt();}
    function visible(){
      if(video){interrupt();return;}
      const now=performance.now();
      if(document.visibilityState!=='visible'||now>sampleStart+1200)return;
      video=oneVideo();
      if(!video||(baseline=quality(video))===null)return;
      source=video.currentSrc;stream=video.srcObject;rate=video.playbackRate;began=now;
      for(const event of events)video.addEventListener(event,interrupt,{once:true});
    }
    document.addEventListener('visibilitychange',visible);
    document.addEventListener('play',competing,true);
    visible();
    return (discard)=>{
      document.removeEventListener('visibilitychange',visible);
      document.removeEventListener('play',competing,true);
      if(video)for(const event of events)video.removeEventListener(event,interrupt);
      if(discard||interrupted||!baseline||!video?.isConnected||
         document.visibilityState!=='visible'||video.currentSrc!==source||video.srcObject!==stream||video.playbackRate!==rate||oneVideo()!==video)return null;
      const end=quality(video),now=performance.now();
      const ms=Math.round(now-began);
      // A blocked page can substantially delay the finish timer. Do not
      // present those later counters as a comparable three-second sample.
      if(!end||ms<1500||now>sampleEnd+200)return null;
      const total=end.total-baseline.total,dropped=end.dropped-baseline.dropped;
      return dropped>=0&&total>0&&dropped<=total?
        {total,dropped,ms,scope:playbackScope(video,source,stream,rate)}:null;
    };
  }
  function measurePageSample(token,sendResponse,armed=true){
    if(activePageSample){sendResponse({ok:false,reason:'busy'});return false;}
    if(!armed){
      const url=location.href;
      let timer;
      const finish=reason=>{
        if(activePageSample?.token!==token)return;
        activePageSample=null;clearTimeout(timer);
        window.removeEventListener('pagehide',leave);
        globalThis.navigation?.removeEventListener?.('currententrychange',routeChanged);
        if(reason||location.href!==url)sendResponse({ok:false,reason:reason||'changed'});
        else measurePageSample(token,sendResponse,true);
      };
      const leave=()=>finish('changed');
      const routeChanged=()=>{if(location.href!==url)leave();};
      activePageSample={token,finish};
      window.addEventListener('pagehide',leave,{once:true});
      globalThis.navigation?.addEventListener?.('currententrychange',routeChanged);
      timer=setTimeout(finish,1200);
      return true;
    }
    const supported=globalThis.PerformanceObserver?.supportedEntryTypes??[];
    const start=performance.now(),url=location.href;
    if(lastSampleRoute!==url){lastSampleRoute=url;sampleRouteVersion++;}
    const comparisonScope=documentKey+'-'+sampleRouteVersion.toString(36);
    let count=0,max=0,excess=0,truncated=false,inputMax=0,taskObserver,inputObserver,resourceObserver,shiftObserver,frameObserver,timer;
    let shiftCount=0,shiftCapped=false;
    let frameCount=0,frameMax=0,frameCapped=false;
    let resourceCount=0,sizedResources=0,transfer=0,resourceCapped=false,priorResources=0,priorCapped=false;
    let playbackFinish;
    const startVisibility=document.visibilityState;
    let visibilityChanged=false;
    const observeVisibility=()=>{if(document.visibilityState!==startVisibility)visibilityChanged=true;};
    const within=entry=>entry.startTime>=start&&entry.startTime<start+pageSampleMs&&Number.isFinite(entry.duration);
    function receiveTasks(entries){
      for(const entry of entries){
        if(truncated)break;
        if(!within(entry)||entry.duration<longTaskFloorMs)continue;
        if(count===pageTaskLimit){truncated=true;break;}
        count++;max=Math.max(max,entry.duration);
        const inWindow=Math.min(entry.duration,start+pageSampleMs-entry.startTime);
        excess+=Math.max(0,inWindow-longTaskFloorMs);
      }
    }
    function receiveInput(entries){
      for(const entry of entries){
        if(!within(entry)||entry.startTime+entry.duration>start+pageSampleMs||
           !Number.isInteger(entry.interactionId)||entry.interactionId<=0||entry.duration<16)continue;
        inputMax=Math.max(inputMax,entry.duration);
      }
    }
    function receiveResources(entries){
      for(const entry of entries){
        if(resourceCapped&&priorCapped)break;
        if(!/^https?:/u.test(entry.name)||!Number.isFinite(entry.startTime)||
           !Number.isFinite(entry.duration)||!Number.isFinite(entry.responseEnd)||
           entry.responseEnd<Math.max(start,entry.startTime)||entry.responseEnd>start+pageSampleMs)continue;
        // The browser knows the full transfer size, not which bytes arrived
        // within this window. Count earlier starts separately without bytes.
        if(entry.startTime<start){
          if(priorResources===pageResourceLimit)priorCapped=true;
          else priorResources++;
          continue;
        }
        if(resourceCount===pageResourceLimit){resourceCapped=true;continue;}
        resourceCount++;
        // A zero is not proof of a cache hit. The browser may withhold the
        // size of a cross-origin transfer. Never return resource names.
        const bytes=entry.transferSize;
        if(Number.isSafeInteger(bytes)&&bytes>0&&Number.isSafeInteger(transfer+bytes)){
          sizedResources++;transfer+=bytes;
        }
      }
    }
    function receiveShifts(entries){
      for(const entry of entries){
        if(shiftCapped)break;
        // Browser-classified unexpected layout shifts, not page-lifetime CLS.
        // Do not inspect the contributing nodes or send their geometry.
        if(!within(entry)||entry.hadRecentInput!==false||!Number.isFinite(entry.value)||entry.value<=0)continue;
        if(shiftCount===pageShiftLimit){shiftCapped=true;break;}
        shiftCount++;
      }
    }
    function receiveFrames(entries){
      for(const entry of entries){
        if(frameCapped)break;
        // Keep completed rendering frames only. A LoAF entry can also
        // represent a task that never rendered. Never inspect script attribution.
        if(!within(entry)||entry.duration<longTaskFloorMs||entry.startTime+entry.duration>start+pageSampleMs||
           !Number.isFinite(entry.renderStart)||entry.renderStart<=0)continue;
        if(frameCount===pageFrameLimit){frameCapped=true;break;}
        frameCount++;
        frameMax=Math.max(frameMax,entry.duration);
      }
    }
    function observe(type,receive,options={}){
      if(!supported.includes(type))return null;
      let observer;
      try {
        observer=new PerformanceObserver(list=>receive(list.getEntries()));
        observer.observe({type,...options});
        return observer;
      }catch {observer?.disconnect();return null;}
    }
    const finish=reason=>{
      if(activePageSample?.token!==token)return;
      activePageSample=null;clearTimeout(timer);
      window.removeEventListener('pagehide',leave);
      globalThis.navigation?.removeEventListener?.('currententrychange',routeChanged);
      document.removeEventListener('visibilitychange',observeVisibility);
      observeVisibility();
      const visibility=visibilityChanged?'mixed':startVisibility==='visible'?'visible':startVisibility==='hidden'?'hidden':'unknown';
      if(!reason&&url!==location.href)reason='changed';
      if(!reason){
        if(taskObserver)receiveTasks(taskObserver.takeRecords());
        if(inputObserver)receiveInput(inputObserver.takeRecords());
        if(resourceObserver)receiveResources(resourceObserver.takeRecords());
        if(shiftObserver)receiveShifts(shiftObserver.takeRecords());
        if(frameObserver)receiveFrames(frameObserver.takeRecords());
      }
      taskObserver?.disconnect();inputObserver?.disconnect();resourceObserver?.disconnect();shiftObserver?.disconnect();frameObserver?.disconnect();
      const playback=playbackFinish?.(Boolean(reason))??null;
      sendResponse(reason?{ok:false,reason}:{ok:true,comparisonScope,visibility,playback,
        tasks:taskObserver?{count,truncated,maxMs:Math.round(max),excessMs:Math.round(excess)}:null,
        inputMs:inputObserver?Math.round(inputMax):null,
        layoutShifts:shiftObserver?{count:shiftCount,truncated:shiftCapped}:null,
        renderingFrames:frameObserver?{count:frameCount,maxMs:Math.round(frameMax),truncated:frameCapped}:null,
        resources:resourceObserver?{count:resourceCount,sized:sizedResources,transferBytes:transfer,truncated:resourceCapped,
          prior:{count:priorResources,truncated:priorCapped}}:null});
    };
    const leave=()=>finish('changed');
    const routeChanged=()=>{if(location.href!==url)finish('changed');};
    taskObserver=observe('longtask',receiveTasks);
    inputObserver=observe('event',receiveInput,{durationThreshold:16});
    resourceObserver=observe('resource',receiveResources);
    shiftObserver=observe('layout-shift',receiveShifts);
    frameObserver=observe('long-animation-frame',receiveFrames);
    if(!taskObserver&&!inputObserver&&!resourceObserver&&!shiftObserver&&!frameObserver){
      sendResponse({ok:false,reason:'unsupported'});return false;
    }
    document.addEventListener('visibilitychange',observeVisibility);
    playbackFinish=beginPlaybackObservation(start,start+pageSampleMs);
    activePageSample={token,finish};
    window.addEventListener('pagehide',leave,{once:true});
    globalThis.navigation?.addEventListener?.('currententrychange',routeChanged);
    timer=setTimeout(finish,pageSampleMs);
    return true;
  }

  // ---- side panel bridge -------------------------------------------------
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return false;
    if(message.type==='mfgx:measurePageSample'||message.type==='mfgx:cancelPageSample'){
      if(!isWorkshopSender(_sender)||typeof message.token!=='string'||!/^[-a-f0-9]{36}$/.test(message.token)){
        sendResponse({ok:false,reason:'unavailable'});return false;
      }
      if(message.type==='mfgx:measurePageSample'){
        if(message.target!==location.href){sendResponse({ok:false,reason:'changed'});return false;}
        return measurePageSample(message.token,sendResponse,message.prepare!==true);
      }
      if(activePageSample?.token===message.token)activePageSample.finish('canceled');
      sendResponse({ok:true});return false;
    }
    if (message.type==='mfgx:reviewedSearchSelection' || message.type==='mfgx:reviewedChapterSelection' || message.type==='mfgx:reviewedReadableArticle' || message.type==='mfgx:reviewedNextPage' || message.type==='mfgx:openReviewedNextPage') {
      const chapter=message.type==='mfgx:reviewedChapterSelection';
      const limit=chapter ? 32768 : 240;
      const nodes=chapter ? 1024 : 192;
      if (!isWorkshopSender(_sender)) {
        sendResponse({ok:false,reason:'unavailable'});
        return false;
      }
      if(message.type==='mfgx:reviewedNextPage' || message.type==='mfgx:openReviewedNextPage') {
        if(message.type==='mfgx:reviewedNextPage'&&message.expectedExample!==undefined&&message.expectedExample!==location.href){
          sendResponse({ok:false,reason:'changed'});return false;
        }
        let next;
        try {next=reviewedNextPage(message.selector);}
        catch {sendResponse({ok:false,reason:'unavailable'});return false;}
        if(message.type==='mfgx:reviewedNextPage'){sendResponse(next);return false;}
        // Check the current document and declaration again before navigating.
        if(next.ok!==true || next.source!==message.source || next.target!==message.target){
          sendResponse({ok:false,reason:'changed'});return false;
        }
        try {location.assign(next.target);sendResponse({ok:true});}
        catch {sendResponse({ok:false,reason:'unavailable'});}
        return false;
      }
      if(message.type==='mfgx:reviewedReadableArticle') {
        if(message.expectedDocument!==undefined&&message.expectedDocument!==location.href){
          sendResponse({ok:false,reason:'changed'});return false;
        }
        try {sendResponse(reviewedReadableArticle());}
        catch {sendResponse({ok:false,reason:'unavailable'});}
        return false;
      }
      const selection=window.getSelection();
      const editable='input,textarea,[contenteditable],[role="textbox"]';
      const insideEditor=node=>Boolean((node instanceof Element ? node : node?.parentElement)?.closest(editable));
      if (insideEditor(document.activeElement) || insideEditor(selection?.anchorNode) || insideEditor(selection?.focusNode)) {
        sendResponse({ok:false,reason:'editable'});
        return false;
      }
      if (!selection || selection.isCollapsed || selection.rangeCount!==1) {
        sendResponse({ok:false,reason:'empty'});
        return false;
      }
      const range=selection.getRangeAt(0), root=range.commonAncestorContainer;
      const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
      let length=0, inspected=0;
      for (let node=root.nodeType===Node.TEXT_NODE ? root : walker.nextNode();node;node=walker.nextNode()) {
        // Bound selection materialization before asking Chromium for its rendered
        // text; a large selected document must not create an unbounded payload.
        if (++inspected>nodes || length>limit) {
          sendResponse({ok:false,reason:'too-long'});
          return false;
        }
        if (!range.intersectsNode(node)) continue;
        if (insideEditor(node)) { sendResponse({ok:false,reason:'editable'}); return false; }
        const start=node===range.startContainer ? range.startOffset : 0;
        const end=node===range.endContainer ? range.endOffset : node.length;
        length+=Math.max(0,end-start);
      }
      const selected=length<=limit ? selection.toString() : '';
      const text=(chapter ? selected.replace(/\r\n?/gu,'\n') : selected.replace(/\s+/gu,' ')).trim();
      if (!text || text.length>limit) sendResponse({ok:false,reason:length>limit || text?'too-long':'empty'});
      else sendResponse({ok:true,text,hostname:location.hostname,...(chapter ? {title:document.title.slice(0,160)} : {})});
      return false;
    }
    if(message.type==='mfgx:sourceGifDone'){
      const pending=pendingGifJobs.get(message.sourceRequestId);
      if(pending?.queued)showSourceGifOutcome(message.sourceRequestId,message);
      else if(pending)pending.outcome=message;
      return false;
    }
    if (message.type === 'mfgx:getFastPageState') {
      try { sendResponse({ ok: true, ...fastFrameSnapshot() }); }
      catch (error) { sendResponse({ ok: false, error: String(error?.message || error) }); }
      return false;
    }
    if (message.type === 'mfgx:getPageState') {
      frameSnapshot(Boolean(message.force)).then((snap) => sendResponse({ ok: true, ...snap }), (error) => sendResponse({ ok: false, error: String(error?.message || error) }));
      return true;
    }
    if (message.type === 'mfgx:viewRecord') {
      if (message.record) openViewer(message.record);
      sendResponse({ ok: true }); return false;
    }
    if (message.type === 'mfgx:downloadLocal') {
      const rec = message.record;
      if (!rec?.url || !/^(?:blob:|data:)/i.test(rec.url)) {
        sendResponse({ ok: false, error: 'This frame does not own a local blob/data URL.' });
        return false;
      }
      try {
        const a = document.createElement('a');
        a.href = rec.url;
        a.download = rec.filename || `${rec.type || 'media'}.${rec.ext || (rec.type === 'video' ? 'mp4' : 'bin')}`;
        a.style.display = 'none';
        document.documentElement.appendChild(a);
        a.click();
        a.remove();
        sendResponse({ ok: true, local: true });
      } catch (error) {
        sendResponse({ ok: false, error: String(error?.message || error) });
      }
      return false;
    }
    if (message.type === 'mfgx:rescan') {
      mediaRevision++;
      stylesheetCacheDirty = true;
      queueScan(null, true);
      postBackgroundTask(() => pageMediaSnapshot(true)).catch(() => {});
      sendResponse({ ok: true }); return false;
    }
    return false;
  });
})();
