'use strict';

if(typeof importScripts==='function')importScripts('x-media.js','media-classifier.js','download-path.js');
const {sanitizeSegment,sanitizeFolder,downloadPath}=globalThis.MediaForgeDownloadPath || require('./download-path.js');
const observedQuality = globalThis.MediaForgeX
  || (typeof module==='object'&&module.exports?require('./x-media.js'):null);
const sourceClassifier = globalThis.MediaForgeClassifier
  || (typeof module==='object'&&module.exports?require('./media-classifier.js'):null);
const directMediaIssue=record=>sourceClassifier?.directMediaIssue(record)||'';
const originalRecord=record=>observedQuality?.bestObservedRecord(record)||record;

const DEFAULTS = Object.freeze({
  hoverTools: true,
  xButtons: true,
  integratePicviewer: true,
  preferPicviewerBar: true,
  saveAs: false,
  folder: 'MediaForge GX',
  gifFps: 20,
  gifMaxWidth: 0,
  gifQuality: 'maximum',
  autoProbeSizes: true,
  defaultSort: 'position',
  defaultLayout: 'list'
});

const META_CACHE_TTL = 20 * 60 * 1000;
const META_CACHE_MAX = 2500;
const TRANSPORT_ERROR_TTL = 15 * 1000;
const META_REQUEST_TIMEOUT = 15 * 1000;
const metaCacheTtl = (value) => !value.ok && !value.status ? TRANSPORT_ERROR_TTL : META_CACHE_TTL;
const metaCache = new Map();
const metaInflight = new Map();
const tabScanInflight = new Map();

function workerYield() {
  if (globalThis.scheduler?.yield) return globalThis.scheduler.yield();
  return new Promise((resolve) => setTimeout(resolve, 0));
}


function extFor(rec) {
  const raw = String(rec?.ext || '').replace(/^\./, '').toLowerCase();
  if (/^[a-z0-9]{2,8}$/.test(raw)) return raw;
  try {
    const u = new URL(rec?.url || '');
    if (u.protocol === 'data:') {
      const mime = String(rec?.mime || u.pathname.split(',')[0].split(';')[0] || '');
      const map = {'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','image/svg+xml':'svg','video/mp4':'mp4','video/webm':'webm','audio/mpeg':'mp3','audio/mp4':'m4a','audio/aac':'aac','audio/ogg':'ogg','audio/opus':'opus','audio/wav':'wav','audio/x-wav':'wav','audio/flac':'flac'};
      if (map[mime]) return map[mime];
    }
    const fmt = u.searchParams.get('format');
    if (fmt && /^[a-z0-9]{2,8}$/i.test(fmt)) return fmt.toLowerCase();
    const m = u.pathname.match(/\.([a-z0-9]{2,8})$/i);
    if (m) return m[1].toLowerCase();
  } catch (_) {}
  if (rec?.type === 'video' || rec?.type === 'gif') return 'mp4';
  if (rec?.type === 'audio') return 'mp3';
  if (rec?.type === 'svg') return 'svg';
  return 'bin';
}

function filenameFromUrl(raw) {
  try {
    const u = new URL(raw);
    const part = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
    if (part && /\.[a-z0-9]{2,8}$/i.test(part)) return sanitizeSegment(part, '', 120);
  } catch (_) {}
  return '';
}

function buildFilename(rec, settings, forceExt) {
  const handle = sanitizeSegment(String(rec?.handle || rec?.site || rec?.hostname || 'media').replace(/^@/, ''), 'media', 40);
  const tweetId = /^\d{5,25}$/.test(String(rec?.tweetId || '')) ? String(rec.tweetId) : '';
  const type = sanitizeSegment(rec?.type || 'media', 'media', 20);
  const index = Math.max(1, Number(rec?.index || rec?.position) || 1);
  const ext = forceExt || extFor(rec);
  const fromUrl = filenameFromUrl(rec?.url || '');
  let stem;
  if (tweetId) stem = `${handle}-${tweetId}${index > 1 ? `-${index}` : ''}`;
  else if (fromUrl) stem = fromUrl.replace(/\.[^.]+$/, '');
  else {
    const title = sanitizeSegment(rec?.title || rec?.alt || type, type, 72);
    stem = `${handle}-${title}-${index}`;
  }
  return downloadPath(settings.folder, sanitizeSegment(stem, 'media', 130) + '.' + ext);
}

function isDownloadableUrl(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'data:';
  } catch (_) {
    return false;
  }
}

const PANEL_COMMANDS = new Set(['mfgx:downloadMetOriginal','mfgx:download','mfgx:downloadBatch','mfgx:convertGif','mfgx:retryClosedGif','mfgx:openPanelGif','mfgx:queueZip','mfgx:openPanel']);
const GIF_WORKER_MESSAGES = new Set(['mfgx:gifDone','mfgx:gifSaving','mfgx:gifRememberClip']);
const GIF_LAST = 'mfgxGifLast';
const GIF_CLOSED_RETRY = 'mfgxGifClosedRetry';
const GIF_RETRY_TTL_MS = 15*60*1000;
const gifRestartClaims=new Set();
const gifTransitions = new Map();
function trustedSender(sender, message) {
  const worker = GIF_WORKER_MESSAGES.has(message?.type) || ['mfgx:gifComplete','mfgx:zipComplete'].includes(message?.type);
  if (!sender?.tab?.url) return !worker;
  try {
    const tab = new URL(sender.tab.url);
    if (tab.protocol === 'https:' || tab.protocol === 'http:') return !worker;
    const runtime=globalThis.chrome?.runtime;
    if (!runtime?.id || sender.id!==runtime.id || !sender.url) return false;
    const frame = new URL(sender.url);
    const isOwnPage = name => {
      const href = runtime.getURL(name);
      const onPage = u => u.href.split('#')[0]===href;
      return onPage(tab) && onPage(frame);
    };
    // Extension UI opened as a tab is still our panel, not a web content script.
    if (PANEL_COMMANDS.has(message?.type) && isOwnPage('sidepanel.html')) return true;
    const workerPage = (GIF_WORKER_MESSAGES.has(message?.type)||message?.type==='mfgx:gifComplete') ? 'converter.html' :
      message?.type==='mfgx:zipComplete' ? 'zipper.html' : null;
    return Boolean(workerPage && typeof message.jobId==='string' && message.jobId &&
      isOwnPage(workerPage) && tab.hash.slice(1)===encodeURIComponent(message.jobId));
  } catch (_) {
    return false;
  }
}

async function getSettings() {
  const saved = await chrome.storage.local.get(DEFAULTS);
  return { ...DEFAULTS, ...saved };
}

async function startDownload(rec, options = {}) {
  rec=originalRecord(rec);
  const blocked=directMediaIssue(rec);
  if (blocked) throw new Error(blocked);
  if (!rec || !isDownloadableUrl(rec.url)) throw new Error('No direct downloadable media URL is available.');
  if (typeof chrome.downloads?.download !== 'function') {
    throw new Error('This browser does not support MediaForge downloads. No file was saved.');
  }
  const settings = options.settings || await getSettings();
  const filename = options.filename || buildFilename(rec, settings, options.forceExt);
  const downloadId = await chrome.downloads.download({
    url: rec.url,
    filename,
    saveAs: options.saveAs ?? Boolean(settings.saveAs),
    conflictAction: 'uniquify'
  });
  if (typeof downloadId !== 'number') throw new Error('The browser did not return a download ID.');
  return { downloadId, filename };
}

async function getMetOriginal(page, request=fetch) {
  const id=sourceClassifier?.metObjectId(page);
  if(!id)throw new Error('Open a Met collection object first.');
  const signal=AbortSignal.timeout(8000);
  let response;
  try {
    response=await request('https://collectionapi.metmuseum.org/public/collection/v1/objects/'+id,{
      credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal,
    });
  }catch {
    throw new Error(signal.aborted?'The Met catalog timed out. Nothing was downloaded. Retry when ready.':
      'Could not reach the Met catalog. Nothing was downloaded. Retry from the collection page.');
  }
  if(!response.ok || !/^application\/json(?:;|$)/i.test(response.headers.get('Content-Type')||'') || !response.body){
    if(response.body)void response.body.cancel().catch(()=>{});
    const status=response.status;
    if([401,403,451].includes(status))throw new Error('The Met catalog refused access (HTTP '+status+'). Nothing was downloaded.');
    if(status===429)throw new Error('The Met catalog is limiting requests (HTTP 429). Nothing was downloaded. Try again later.');
    if(status===404)throw new Error('The Met catalog could not find this work (HTTP 404). Nothing was downloaded.');
    if(!response.ok)throw new Error('The Met catalog returned HTTP '+status+'. Nothing was downloaded.');
    throw new Error('The Met returned a non-catalog response. Nothing was downloaded. Open the collection page to check the work.');
  }
  const reader=response.body.getReader(), decoder=new TextDecoder();
  let remaining=256*1024, json='';
  try {
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      remaining-=value.byteLength;
      if(remaining<0){void reader.cancel().catch(()=>{});throw new Error('The Met response exceeded the catalog limit. Nothing was downloaded.');}
      json+=decoder.decode(value,{stream:true});
    }
  }catch(error){
    if(signal.aborted)throw new Error('The Met catalog timed out. Nothing was downloaded. Retry when ready.');
    throw error;
  }finally{reader.releaseLock();}
  let data;
  try{data=JSON.parse(json+decoder.decode());}
  catch{throw new Error('The Met returned unreadable catalog data.');}
  const record=sourceClassifier.metPublicOriginal(page,data);
  if(!record)throw new Error('The Met did not provide a verified public-domain original for this work.');
  return record;
}

async function downloadMetOriginal(tabId,page) {
  const current=async()=>{
    const tab=await chrome.tabs.get(tabId);
    if(!tab?.active || tab.url!==page || (tab.pendingUrl&&tab.pendingUrl!==page))
      throw new Error('The tab changed. Open the Met work again before downloading.');
  };
  if(!Number.isInteger(tabId)||tabId<=0)throw new Error('No active tab.');
  await current();
  const record=await getMetOriginal(page);
  const settings=await getSettings();
  await current();
  return startDownload(record,{settings});
}

async function startBatch(items, options = {}) {
  const records = Array.isArray(items) ? items : [];
  const results = [];
  const seen = new Set();
  for (const raw of records) {
    const rec=originalRecord(raw);
    if (!rec?.url || seen.has(rec.url)) continue;
    seen.add(rec.url);
    try {
      const result = await startDownload(rec, options);
      results.push({ ok: true, ...result });
    } catch (error) {
      results.push({ ok: false, url: rec.url, error: String(error?.message || error) });
    }
  }
  const started = results.filter((x) => x.ok).length;
  return { ok: started > 0 && started === results.length, started, failed: results.length - started, results };
}

const DOWNLOAD_BATCH_LAST = 'mfgxDownloadBatchLast';
const DOWNLOAD_SINGLE_LAST = 'mfgxDownloadSingleLast';
let singleDownloadGeneration=0,singleDownloadTab=null;
async function startReportedDownload(record,saveAs,tabId){
  const area=chrome.storage.session;
  const generation=++singleDownloadGeneration;
  singleDownloadTab=tabId;
  if(area)await area.remove(DOWNLOAD_SINGLE_LAST).catch(()=>{});
  const result=await startDownload(record,{saveAs});
  if(area&&generation===singleDownloadGeneration&&Number.isSafeInteger(result.downloadId)){
    // Keep only a native receipt pointer in volatile extension storage.
    // Do not retain a URL, file title, destination or automatic retry input.
    await area.set({[DOWNLOAD_SINGLE_LAST]:{
      tabId,id:result.downloadId,expectedMedia:!!sourceClassifier?.expectedMedia(originalRecord(record)),
    }}).catch(()=>{});
  }
  return result;
}
async function dismissReportedDownload(tabId){
  if(singleDownloadTab===tabId)singleDownloadGeneration++;
  const generation=singleDownloadGeneration;
  const area=chrome.storage.session;
  if(!area)return;
  const previous=(await area.get(DOWNLOAD_SINGLE_LAST))[DOWNLOAD_SINGLE_LAST];
  if(previous?.tabId===tabId&&generation===singleDownloadGeneration)await area.remove(DOWNLOAD_SINGLE_LAST);
}
const TRACK_BATCH_LIMIT = 1000;
const JOURNAL_CHUNK_SIZE = 16;
const JOURNAL_KEYS = Array.from({length: Math.ceil(TRACK_BATCH_LIMIT / JOURNAL_CHUNK_SIZE)},
  (_, i) => DOWNLOAD_BATCH_LAST + 'Chunk' + i);
let downloadReceiptQueue = Promise.resolve();
let activeBatch = false;

function serializeDownloadReceipt(run) {
  const next = downloadReceiptQueue.catch(() => {}).then(run);
  downloadReceiptQueue = next;
  return next;
}
function browserDownloadResult(previous, item) {
  const {reason:_priorReason,...row}=previous;
  if (!item || item.id !== row.id) return {...row, state:'unconfirmed'};
  if (item.state === 'complete') {
    if (item.exists === false) return {...row,state:'missing'};
    const document = sourceClassifier?.unexpectedDocument(item.mime,row);
    if (document) return {...row,state:'unexpected',reason:document==='JSON document'?'JSON_INSTEAD_OF_MEDIA':
      document==='problem document'?'PROBLEM_INSTEAD_OF_MEDIA':'HTML_INSTEAD_OF_MEDIA'};
    return {...row,state:'saved'};
  }
  if (item.state === 'interrupted') return {...row, state:'failed',
    reason:/^[A-Z_]{1,60}$/.test(item.error || '') ? item.error : 'INTERRUPTED'};
  return item.state === 'in_progress' ? {...row,state:'pending'} : {...row,state:'unconfirmed'};
}
async function lookupDownload(row) {
  try {
    const item = (await chrome.downloads.search({id:row.id}))[0];
    return browserDownloadResult(row,item);
  } catch {
    return {...row,state:'unconfirmed'};
  }
}
async function readDownloadReceipt() {
  // No durable browsing history: track only this session's most recent batch.
  const area = chrome.storage.session;
  if (!area) return null;
  return (await area.get(DOWNLOAD_BATCH_LAST))[DOWNLOAD_BATCH_LAST] || null;
}
async function reconcileDownloadItems(receipt) {
  for (let i=0;i<receipt.items.length;i+=12) {
    const outcomes=await Promise.all(receipt.items.slice(i,i+12).map(lookupDownload));
    receipt.items.splice(i,outcomes.length,...outcomes);
  }
}
async function storeFinishedReceipt(receipt) {
  const area=chrome.storage.session;
  await area.set({[DOWNLOAD_BATCH_LAST]:receipt});
  // The finished receipt is already authoritative if cleanup is interrupted.
  await area.remove(JOURNAL_KEYS).catch(()=>{});
  return receipt;
}
async function recoverQueueingReceipt(previous) {
  // Legacy queueing receipts did not preserve any acknowledgements. Keep the
  // uncertainty rather than assigning these downloads to the wrong browser rows.
  if (previous.journal !== 1) return previous;
  const {journal, settled, attempting, ...receipt}=previous;
  const keys=JOURNAL_KEYS.slice(0,Math.ceil(settled/JOURNAL_CHUNK_SIZE));
  const stored=keys.length ? await chrome.storage.session.get(keys) : {};
  const missingRows=keys.some((key,i)=>!Array.isArray(stored[key]) ||
    stored[key].length!==Math.min(JOURNAL_CHUNK_SIZE,settled-i*JOURNAL_CHUNK_SIZE));
  if (missingRows) return previous;
  receipt.items=keys.flatMap(key=>stored[key]).filter(Boolean);
  receipt.phase='tracking';
  receipt.unconfirmedStarts=attempting ? 1 : 0;
  receipt.notAttempted=receipt.planned-settled-receipt.unconfirmedStarts;
  await reconcileDownloadItems(receipt);
  return storeFinishedReceipt(receipt);
}
async function trackSelectionBatch(records, skipped, pageLocal) {
  if (!Array.isArray(records) || records.length + (Number.isSafeInteger(pageLocal) && pageLocal>0 ? pageLocal : 0) > TRACK_BATCH_LIMIT) {
    throw new Error('Choose up to 1,000 files per batch.');
  }
  if (!chrome.storage.session) throw new Error('This browser cannot track batch downloads.');
  if (activeBatch) throw new Error('A batch is still being queued. Check its result first.');
  activeBatch = true;
  const count = n => Math.max(0,Math.min(100000,Number.isInteger(n) ? n : 0));
  try {
    return await serializeDownloadReceipt(async () => {
      const unique = new Map();
      let duplicate = 0, rejected = 0;
      for (const raw of records) {
        const rec=originalRecord(raw);
        if (!rec?.url || !isDownloadableUrl(rec.url) || directMediaIssue(rec)) rejected++;
        else if (unique.has(rec.url)) duplicate++;
        else unique.set(rec.url,rec);
      }
      const receipt = {
        phase:'queueing', items:[], planned:unique.size,
        skipped:count(skipped)+rejected, pageLocal:count(pageLocal), duplicate, failedToStart:0
      };
      const area=chrome.storage.session;
      let settled=0, chunk=[];
      const writeProgress=(attempting, changed={})=>area.set({
        [DOWNLOAD_BATCH_LAST]:{...receipt,items:[],journal:1,settled,attempting}, ...changed
      });
      await writeProgress(false);
      await area.remove(JOURNAL_KEYS);
      const settings=await getSettings();
      if (unique.size) await writeProgress(true);
      for (const rec of unique.values()) {
        let row=null;
        try {
          const result=await startDownload(rec,{saveAs:false, settings});
          row={id:result.downloadId,name:result.filename.split('/').at(-1),state:'pending'};
          if(sourceClassifier?.expectedMedia(rec)&&!sourceClassifier.expectedMedia(row))row.expectedMedia=true;
        } catch { receipt.failedToStart++; }
        if (row) receipt.items.push(row);
        const key=JOURNAL_KEYS[Math.floor(settled/JOURNAL_CHUNK_SIZE)];
        chunk.push(row);
        settled++;
        // Commit this outcome and mark the next potential side effect together.
        // A stopped worker never replays a download whose ID it did not retain.
        await writeProgress(settled<unique.size,{[key]:chunk});
        if (settled%JOURNAL_CHUNK_SIZE===0) chunk=[];
      }
      receipt.phase='tracking';
      await reconcileDownloadItems(receipt);
      return storeFinishedReceipt(receipt);
    });
  } finally { activeBatch=false; }
}
async function refreshDownloadReceipt() {
  return serializeDownloadReceipt(async()=>{
    const receipt=await readDownloadReceipt();
    if(!receipt)return receipt;
    if(receipt.phase==='queueing')return recoverQueueingReceipt(receipt);
    if(receipt.phase!=='tracking')return receipt;
    await reconcileDownloadItems(receipt);
    await chrome.storage.session.set({[DOWNLOAD_BATCH_LAST]:receipt});
    return receipt;
  });
}
function changeTrackedDownload(id) {
  return serializeDownloadReceipt(async()=>{
    const receipt=await readDownloadReceipt();
    if(!receipt||receipt.phase!=='tracking')return;
    const i=receipt.items.findIndex(row=>row.id===id);
    if(i<0)return;
    const row=receipt.items[i], current=await lookupDownload(row);
    if(row.state===current.state&&row.reason===current.reason)return;
    receipt.items[i]=current;
    await chrome.storage.session.set({[DOWNLOAD_BATCH_LAST]:receipt});
  });
}
function isReceiptSender(sender) {
  const runtime = globalThis.chrome?.runtime;
  if (!runtime?.id || sender?.id!==runtime.id) return false;
  const shell=runtime.getURL('sidepanel.html');
  return sender.url===shell && (!sender.tab?.url || sender.tab.url===shell) &&
    (!Number.isInteger(sender.frameId)||sender.frameId===0);
}

function dataUrlMeta(raw) {
  let serialized;
  try {
    const url = new URL(String(raw || ''));
    if (url.protocol !== 'data:') return null;
    url.hash = ''; // Fragments identify a view, never bytes in the data body.
    serialized = url.href;
  } catch (_) { return null; }
  const m = serialized.match(/^data:([^,]*),(.*)$/s);
  if (!m) return null;
  const mime = m[1].split(';')[0] || 'text/plain';
  let sizeBytes = 0;
  if (/;base64$/i.test(m[1])) {
    let payload = m[2].replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/[\t\n\f\r ]/g, '');
    // Match Infra forgiving-base64 decoding without allocating decoded bytes:
    // https://infra.spec.whatwg.org/#forgiving-base64-decode
    if (payload.length % 4 === 0) payload = payload.replace(/={1,2}$/, '');
    if (payload.length % 4 === 1 || /[^A-Za-z0-9+/]/.test(payload)) return null;
    sizeBytes = Math.floor(payload.length * 3 / 4);
  } else {
    // Percent escapes represent individual bytes, not necessarily valid UTF-8.
    // Count each escaped octet once and UTF-8 encode only literal characters.
    sizeBytes = new TextEncoder().encode(m[2].replace(/%[0-9a-f]{2}/gi, 'x')).byteLength;
  }
  return { ok: true, sizeBytes, mime, method: 'data' };
}

function parseRemoteMeta(response, method) {
  if (!response) return null;
  const range = response.headers.get('content-range') || '';
  const rm = range.match(/^bytes (?:\d+-\d+|\*)\/(\d+)$/i);
  // Content-Length on a partial response measures the range, not the file.
  // An unknown/missing range total must remain unknown rather than become 1 B.
  const rawLength = rm?.[1] || (response.status === 206 ? null : response.headers.get('content-length'));
  const parsedLength = /^\d+$/.test(rawLength || '') ? Number(rawLength) : NaN;
  const len = Number.isSafeInteger(parsedLength) && parsedLength >= 0 ? parsedLength : null;
  return {
    ok: response.ok || response.status === 206,
    status: response.status,
    sizeBytes: len,
    mime: (response.headers.get('content-type') || '').split(';')[0] || null,
    etag: response.headers.get('etag') || null,
    modified: response.headers.get('last-modified') || null,
    method
  };
}

function trimMetaCache() {
  const now = Date.now();
  for (const [key, value] of metaCache) if (now - value.at >= metaCacheTtl(value.value)) metaCache.delete(key);
  while (metaCache.size > META_CACHE_MAX) metaCache.delete(metaCache.keys().next().value);
}

async function probeMedia(rawUrl) {
  const url = String(rawUrl || '');
  if (/^data:/i.test(url)) return dataUrlMeta(url) || { ok: false, error: 'Invalid data URL.' };
  if (!/^https?:/i.test(url)) return { ok: false, url, error: 'Metadata probing supports HTTP(S) and data URLs.' };

  const cached = metaCache.get(url);
  if (cached && Date.now() - cached.at < metaCacheTtl(cached.value)) return { ...cached.value, cached: true };
  if (metaInflight.has(url)) return metaInflight.get(url);

  const work = (async () => {
    let value = null;
    try {
      const head = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(META_REQUEST_TIMEOUT), credentials: 'include', cache: 'default', redirect: 'follow' });
      value = parseRemoteMeta(head, 'HEAD');
      if (!value?.sizeBytes || !value?.mime) {
        try {
          const range = await fetch(url, {
            method: 'GET',
            signal: AbortSignal.timeout(META_REQUEST_TIMEOUT),
            headers: { Range: 'bytes=0-0' },
            credentials: 'include',
            cache: 'default',
            redirect: 'follow'
          });
          const ranged = parseRemoteMeta(range, 'RANGE');
          try { await range.body?.cancel(); } catch (_) {}
          // A failed fallback describes an error document, not the media.
          // Preserve successful HEAD evidence rather than mixing the two.
          if (ranged?.ok || !value?.ok) {
            const previous = value?.ok ? value : {};
            value = {
              ...previous,
              ...(ranged || {}),
              sizeBytes: ranged?.sizeBytes ?? previous.sizeBytes ?? null,
              mime: ranged?.mime || previous.mime || null,
              ok: Boolean(ranged?.ok || value?.ok)
            };
          }
        } catch (_) {}
      }
    } catch (error) {
      value = { ok: false, error: String(error?.message || error) };
    }

    value = { url, ...(value || { ok: false }) };
    metaCache.set(url, { at: Date.now(), value });
    trimMetaCache();
    return value;
  })();

  metaInflight.set(url, work);
  try { return await work; }
  finally { metaInflight.delete(url); }
}

const DIMENSION_PREFIX_MAX = 32 * 1024;
const dimensionCache = new Map(), dimensionInflight = new Map();
async function probeRasterPrefix(url) {
  if(!/^https?:\/\//i.test(url))return null;
  const cached=dimensionCache.get(url);
  if(cached&&Date.now()<cached.until)return cached.value;
  if(dimensionInflight.has(url))return dimensionInflight.get(url);
  const work=(async()=>{
    let value=null, response, reader;
    try{
      response=await fetch(url,{method:'GET',signal:AbortSignal.timeout(7000),
        headers:{Range:'bytes=0-'+(DIMENSION_PREFIX_MAX-1)},credentials:'include',cache:'no-store',redirect:'follow'});
      const match=/^bytes 0-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range')||'');
      const length=Number(match?.[1])+1, total=Number(match?.[2]);
      const encoding=response.headers.get('content-encoding');
      const declaredLength=response.headers.get('content-length');
      if(response.status===206&&match&&length>=10&&length<=DIMENSION_PREFIX_MAX&&Number.isSafeInteger(total)&&total>=length&&
          (!encoding||encoding.toLowerCase()==='identity')&&(!declaredLength||Number(declaredLength)===length)&&response.body){
        reader=response.body.getReader();
        const header=new Uint8Array(length);
        let offset=0;
        while(offset<length){
          const part=await reader.read();
          if(part.done||!part.value?.length||part.value.length>length-offset)break;
          header.set(part.value,offset);
          offset+=part.value.length;
          if((value=sourceClassifier?.rasterDimensions(header.subarray(0,offset))||null))break;
        }
      }
    }catch(_){}
    finally { try{if(reader)await reader.cancel();else await response?.body?.cancel();}catch(_){} }
    dimensionCache.delete(url);
    dimensionCache.set(url,{value,until:Date.now()+(value?META_CACHE_TTL:TRANSPORT_ERROR_TTL)});
    while(dimensionCache.size>META_CACHE_MAX)dimensionCache.delete(dimensionCache.keys().next().value);
    return value;
  })();
  dimensionInflight.set(url,work);
  try{return await work;}finally{dimensionInflight.delete(url);}
}

async function probeBatch(records, concurrency = 6) {
  const items = Array.isArray(records) ? records : [];
  const unique = [];
  const seen = new Set(), requestDimensions = new Set();
  for (const item of items) {
    const url = typeof item === 'string' ? item : item?.url;
    if(url&&item?.probeDimensions===true)requestDimensions.add(url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    unique.push(url);
  }
  const out = [];
  let cursor = 0;
  async function worker() {
    let local = 0;
    while (cursor < unique.length) {
      const i = cursor++;
      const url=unique[i];
      const meta=await probeMedia(url);
      const dimensions=requestDimensions.has(url)?await probeRasterPrefix(url):null;
      out[i]=dimensions?{...meta,...dimensions}:meta;
      if (++local % 4 === 0) await workerYield();
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(10, concurrency || 6)) }, worker));
  return out;
}

function mergeRecord(oldRec, nextRec) {
  if (!oldRec) return { ...nextRec };
  const merged = { ...oldRec, ...nextRec };
  const dimensions = (record) => {
    const valid = (value) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
    const width = valid(record.width), height = valid(record.height);
    return { width, height, area: width && height ? width * height : 0 };
  };
  const oldSize = dimensions(oldRec), nextSize = dimensions(nextRec);
  // Keep aspect ratio coherent: independently taking maxima invents dimensions
  // that neither discovery lane observed. Complete pairs outrank partial data.
  const size = oldSize.area > nextSize.area ? oldSize
    : nextSize.area || nextSize.width || nextSize.height ? nextSize : oldSize;
  merged.width = size.width;
  merged.height = size.height;
  merged.sizeBytes = Number(nextRec.sizeBytes) || Number(oldRec.sizeBytes) || null;
  merged.position = Math.min(Number(oldRec.position) || Number.MAX_SAFE_INTEGER, Number(nextRec.position) || Number.MAX_SAFE_INTEGER);
  if (merged.position === Number.MAX_SAFE_INTEGER) merged.position = 0;
  merged.thumb = sourceClassifier?.preferThumbnail(nextRec.url,nextRec.thumb,oldRec.thumb) || nextRec.thumb || oldRec.thumb || '';
  merged.title = nextRec.title || oldRec.title || '';
  const sources = new Set([...(oldRec.sources || []), ...(nextRec.sources || []), oldRec.source, nextRec.source].filter(Boolean));
  merged.sources = [...sources];
  merged.source = merged.sources[0] || merged.source || 'page';
  return merged;
}

async function scanTabDeep(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const injections = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    world: 'ISOLATED',
    func: async () => typeof globalThis.__MFGX_FRAME_SNAPSHOT__ === 'function' ? await globalThis.__MFGX_FRAME_SNAPSHOT__() : null
  });

  const merged = new Map();
  let page = null;
  let frameCount = 0, documentKey = null;
  for (const item of injections || []) {
    if (!item?.result) continue;
    if(item.result.ok===false)return {ok:false,reason:item.result.reason||'page-changed'};
    frameCount++;
    if (item.frameId === 0 || !page) page = item.result.page || page;
    if(item.frameId===0)documentKey=item.result.documentKey||null;
    for (const raw of item.result.records || []) {
      if (!raw?.url) continue;
      const rec = { ...raw, frameId: item.frameId, frameUrl: item.result.page?.url || raw.frameUrl || '' };
      rec.globalPosition = (item.frameId === 0 ? 0 : (item.frameId + 1) * 1_000_000) + (Number(rec.position) || 0);
      const key = `${rec.type || 'media'}|${rec.url}`;
      merged.set(key, mergeRecord(merged.get(key), rec));
    }
  }

  return {
    ok: true,
    page: page || { title: tab.title || '', url: tab.url || '', hostname: (() => { try { return new URL(tab.url).hostname; } catch (_) { return ''; } })(), isX: false },
    tab: { id: tabId, title: tab.title || '', url: tab.url || '' },
    frameCount,
    documentKey,
    records: [...merged.values()].sort((a, b) => (a.globalPosition || 0) - (b.globalPosition || 0))
  };
}

async function scanTab(tabId, documentKey) {
  const key=tabId+':'+(typeof documentKey==='string'?documentKey.slice(0,80):'');
  const existing = tabScanInflight.get(key);
  if (existing) return existing;
  const task = scanTabDeep(tabId);
  tabScanInflight.set(key, task);
  try { return await task; }
  finally { if (tabScanInflight.get(key) === task) tabScanInflight.delete(key); }
}

async function openJob(prefix, job, page, { active = false } = {}) {
  const key = `${prefix}:${job.id}`;
  const area = chrome.storage.session || chrome.storage.local;
  await area.set({ [key]: job });
  try {
    return await chrome.tabs.create({ url: chrome.runtime.getURL(`${page}#${encodeURIComponent(job.id)}`), active });
  } catch (error) {
    // No worker tab can consume this job. Remove only this attempt's payload,
    // retaining the original failure even if storage cleanup also fails.
    try { await area.remove(key); } catch (_) {}
    throw error;
  }
}

async function queueGif(rec, sender, options = {}, sourceRequestId = '') {
  rec=originalRecord(rec);
  const blocked=directMediaIssue(rec);
  if (blocked) throw new Error(blocked);
  if (!rec || !isDownloadableUrl(rec.url) || String(rec.url).startsWith('data:')) throw new Error('GIF conversion needs a direct HTTP(S) video URL.');
  const settings = await getSettings();
  const id = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const job = {
    id,
    sourceUrl: rec.url,
    record: rec,
    filename: buildFilename(rec, settings, 'gif'),
    fps: Math.min(50, Math.max(5, Number(options.fps ?? settings.gifFps) || 20)),
    maxWidth: Math.max(0, Number(options.maxWidth ?? settings.gifMaxWidth) || 0),
    quality: String(options.quality ?? settings.gifQuality ?? 'maximum'),
    ...(options.reviewRange === true ? { reviewRange: true } : {}),
    saveAs: options.saveAs ?? Boolean(settings.saveAs),
    sourceTabId: /^https?:/i.test(sender?.tab?.url||'') ? sender.tab.id : options.sourceTabId ?? null,
    sourceFrameId: Number.isInteger(sender?.frameId)?sender.frameId:0,
    ...(/^https?:/i.test(sender?.url||'')&&
      typeof sourceRequestId==='string'&&/^[a-f0-9-]{36}$/u.test(sourceRequestId)
      ? {sourceRequestId,...(typeof sender.documentId==='string'?{sourceDocumentId:sender.documentId}:{})} : {}),
    createdAt: Date.now()
  };
  return launchGifJob(job);
}

async function launchGifJob(job) {
  const {id}=job;
  const tab = await openJob('gifJob', job, 'converter.html', { active: job.reviewRange === true });
  const area=chrome.storage.session||chrome.storage.local;
  // Register a bounded, keyed lookup so a lost worker reports an outcome without a poll.
  // The converter can start before create() resolves; serialize against fast completion.
  try{
    await gifTransition(id,async()=>{
      const key='gifJob:'+id;
      const data=await area.get(key);
      // Quick success may have already consumed the payload.
      if(data[key])await area.set({['gifWorker:'+tab.id]:id});
    });
    if(chrome.tabs.get){
      try{await chrome.tabs.get(tab.id);}catch{await closedGif(tab.id);}
    }
  }catch{
    // A converter has already opened. Never represent this as safe to queue again.
    return {ok:true,queued:true,jobId:id,converterTabId:tab.id,trackingAvailable:false};
  }
  return { ok: true, queued: true, jobId: id, converterTabId: tab.id,
    sourceRecoveryAvailable:Boolean(job.sourceDocumentId) };
}

function gifTransition(id,operation){
  const task=(gifTransitions.get(id)||Promise.resolve()).catch(()=>{}).then(operation);
  gifTransitions.set(id,task);
  return task.finally(()=>{if(gifTransitions.get(id)===task)gifTransitions.delete(id);});
}
function gifError(value){
  return String(value||'GIF conversion failed.')
    .replace(/(?:https?|blob|data):\S+/gi,'[source]')
    .replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,400);
}
function publishGif(job,result,tabId,retiredKeys=[]){
  const area=chrome.storage.session||chrome.storage.local;
  const report={jobId:job.id,status:result.status,error:result.error||'',tabId,sourceTabId:job.sourceTabId??null};
  const {sourceWidth,sourceHeight,gifWidth,gifHeight,alternate}=result.videoSize||{};
  if(result.status==='saved'&&[sourceWidth,sourceHeight,gifWidth,gifHeight].every(value=>Number.isInteger(value)&&value>0&&value<=65535)&&typeof alternate==='boolean'){
    report.videoSize={sourceWidth,sourceHeight,gifWidth,gifHeight,alternate};
  }
  const changed={[GIF_LAST]:report};
  for(const key of retiredKeys)changed[key]=null;
  if(chrome.storage.session){
    const expiresAt=job.retryExpiresAt??(Date.now()+GIF_RETRY_TTL_MS);
    const retry=result.closedRetry===true&&expiresAt>Date.now();
    changed[GIF_CLOSED_RETRY]=retry?{job,expiresAt}:null;
    if(retry)report.closedRetryUntil=expiresAt;
  }
  return area.set(changed).then(()=>{
    if(Number.isInteger(job.sourceTabId)){
      // Page UI can be gone; the saved sidebar report is the durable outcome.
      try { chrome.tabs.sendMessage(job.sourceTabId,{type:'mfgx:sourceGifDone',jobId:job.id,
        sourceRequestId:job.sourceRequestId,...(job.sourceDocumentId?{converterTabId:tabId}:{}),
        ok:result.status==='saved',cancelled:result.status==='canceled',error:report.error,retryable:result.retryable===true},
        job.sourceDocumentId?{documentId:job.sourceDocumentId}:{frameId:job.sourceFrameId||0})?.catch?.(()=>{}); } catch {}
    }
    return report;
  });
}
function openSourceGif(message,sender){
  if(sender.id!==chrome.runtime.id||!sender.documentId||!Number.isInteger(sender.tab?.id)||
     !Number.isInteger(sender.frameId))return Promise.resolve(unavailableGif());
  return openTrackedGif(message,job=>job.sourceTabId===sender.tab.id&&job.sourceFrameId===sender.frameId&&
    job.sourceDocumentId===sender.documentId);
}

function unavailableGif(){
  return {ok:false,error:'That converter is no longer available. Check the GIF report in the MediaForge sidebar.'};
}

async function openTrackedGif({jobId,converterTabId},ownsSource){
  if(!Number.isInteger(converterTabId)||converterTabId<0||
     typeof jobId!=='string'||!/^[a-f0-9-]{1,100}$/u.test(jobId))return unavailableGif();
  return gifTransition(jobId,async()=>{
    const area=chrome.storage.session||chrome.storage.local;
    const key='gifJob:'+jobId,worker='gifWorker:'+converterTabId;
    const data=await area.get(ownsSource?[key,worker]:[key,worker,GIF_LAST]);
    const job=data[key],panelReport=data[GIF_LAST];
    if(data[worker]!==jobId||!job||(ownsSource?!ownsSource(job):
      panelReport?.jobId!==jobId||panelReport.tabId!==converterTabId||panelReport.status!=='failed'))return unavailableGif();
    let tab;
    try{tab=await chrome.tabs.get(converterTabId);}catch{return unavailableGif();}
    const page=chrome.runtime.getURL('converter.html'),expected=page+'#'+encodeURIComponent(jobId);
    if(tab?.url===expected){
      try{await chrome.tabs.update(converterTabId,{active:true});return {ok:true};}catch{return unavailableGif();}
    }
    // Only an explicitly inspected, fully committed replacement web document
    // proves abandonment here. A fragment, pending URL or inaccessible tab
    // does not. Tab closure is handled by the existing onRemoved path.
    if(tab?.id!==converterTabId||tab.discarded===true||tab.status!=='complete'||tab.pendingUrl||
       typeof tab.url!=='string'||tab.url.split('#')[0]===page||!/^https?:\/\//i.test(tab.url))
      return unavailableGif();
    const closedRetry=job.stage!=='saving'&&job.retryBlocked!==true;
    const retryHint=closedRetry&&chrome.storage.session&&(job.retryExpiresAt??Infinity)>Date.now()?
      ' Choose Retry last GIF in the MediaForge sidebar.':'';
    const error=(job.stage==='saving'?'The converter was left while saving. Check Downloads before starting again.':
      job.stage==='failed'&&job.error?gifError(job.error).slice(0,310)+' The converter was left.':
      'The converter was left before a GIF was saved.')+retryHint;
    // Retire the owned job in the same storage write as its reported outcome;
    // a racing close or second click cannot emit a second terminal report.
    const report=await publishGif(job,{
      status:'failed',error,closedRetry
    },null,[key,worker]);
    await area.remove([key,worker]).catch(()=>{});
    return {ok:false,reconciled:true,report,error};
  });
}
function settleGif(message,sender){
  const id=message.jobId, tabId=sender.tab.id;
  if(!Number.isInteger(tabId))return Promise.resolve({ok:false,error:'No converter tab.'});
  return gifTransition(id,async()=>{
    const area=chrome.storage.session||chrome.storage.local;
    const key='gifJob:'+id, worker='gifWorker:'+tabId;
    const data=await area.get([key,worker]);
    const job=data[key];
    if(!job|| (data[worker]&&data[worker]!==id))return {ok:false,error:'This converter is no longer active.'};
    if(message.type==='mfgx:gifRememberClip'){
      const {start,end,duration}=message.range||{};
      if(job.reviewRange!==true||job.stage==='saving'||![start,end,duration].every(Number.isFinite)||
         start<0||end<=start||end>duration)
        return {ok:false,error:'The clip range could not be retained.'};
      await area.set({[key]:{...job,resumeRange:{start,end,duration}}});
      return {ok:true};
    }
    if(message.type==='mfgx:gifSaving'){
      await area.set({[key]:{...job,stage:'saving'}});
      return {ok:true};
    }
    const status=message.ok===true?'saved':message.cancelled===true?'canceled':'failed';
    await publishGif(job,{status,error:status==='failed'?gifError(message.error):'',videoSize:message.videoSize,retryable:status==='failed'&&message.uncertain!==true},tabId);
    if(status==='failed')await area.set({[key]:{...job,stage:message.uncertain===true?'saving':'failed',error:gifError(message.error),retryBlocked:message.accessLimited===true}});
    else await area.remove([key,worker]);
    return {ok:true};
  });
}
async function closedGif(tabId){
  const area=chrome.storage.session||chrome.storage.local;
  const worker='gifWorker:'+tabId;
  const id=(await area.get(worker))[worker];
  if(!id)return;
  return gifTransition(id,async()=>{
    const key='gifJob:'+id;
    const job=(await area.get(key))[key];
    if(job){
      const error=job.stage==='saving'?'The converter closed while saving. Check your downloads before restarting.':
        job.stage==='failed'?job.error+' The converter was closed.':
        'The conversion tab closed before a GIF was saved.';
      await publishGif(job,{status:'failed',error,closedRetry:job.stage!=='saving'&&job.retryBlocked!==true},null);
    }
    await area.remove([key,worker]);
  });
}

async function retryClosedGif(id){
  const area=chrome.storage.session;
  if(!area||typeof id!=='string'||id.length>100||gifRestartClaims.has(id))
    throw new Error('This retry is no longer available.');
  gifRestartClaims.add(id);
  try{
    const state=await area.get([GIF_LAST,GIF_CLOSED_RETRY]);
    const report=state[GIF_LAST],retry=state[GIF_CLOSED_RETRY];
    if(report?.jobId!==id||!report?.closedRetryUntil||retry?.job?.id!==id||retry.expiresAt<=Date.now())
      throw new Error('This retry expired or was replaced. Start again from the original item.');
    const settings={...retry.job};
    delete settings.stage;delete settings.error;delete settings.retryBlocked;
    // Claim the source before creating a tab. Two sidebars cannot open duplicate exports.
    await area.set({[GIF_LAST]:{jobId:id,status:'retrying'},[GIF_CLOSED_RETRY]:null});
    try{
      return await launchGifJob({...settings,id:crypto.randomUUID(),retryExpiresAt:retry.expiresAt});
    }catch(error){
      const current=(await area.get(GIF_LAST))[GIF_LAST];
      if(current?.jobId===id&&current.status==='retrying')await area.set(state);
      throw error;
    }
  }finally{gifRestartClaims.delete(id);}
}

async function queueZip(records, options = {}) {
  const settings = await getSettings();
  const sources = (Array.isArray(records) ? records : []).map(originalRecord);
  if (!sources.length) throw new Error('No downloadable HTTP(S) or data media is selected.');
  for (const rec of sources) {
    const issue = sourceClassifier.zipSourceIssue(rec);
    if (issue) throw new Error('Cannot ZIP every selected item. ' + issue);
  }
  const id = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const title = sanitizeSegment(options.pageTitle || 'page-media', 'page-media', 70);
  const filename = downloadPath(settings.folder, title + '-media.zip');
  const job = {
    id,
    records: sources.map((rec) => ({ ...rec, zipName: buildFilename(rec, { ...settings, folder: '' }) })),
    filename,
    saveAs: Boolean(options.saveAs ?? settings.saveAs),
    createdAt: Date.now()
  };
  const tab = await openJob('zipJob', job, 'zipper.html');
  return { ok: true, queued: true, jobId: id, zipperTabId: tab.id, count: sources.length };
}

async function openPanelFor(tabId) {
  if (chrome.sidePanel?.open && tabId != null) {
    await chrome.sidePanel.open({ tabId });
    return { ok: true, mode: 'sidePanel' };
  }
  await chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html'), active: true });
  return { ok: true, mode: 'tab' };
}

if (typeof chrome !== 'undefined' && chrome.runtime) {
  chrome.runtime.onInstalled.addListener(async () => {
    const current = await chrome.storage.local.get(DEFAULTS);
    const missing = {};
    for (const [key, value] of Object.entries(DEFAULTS)) if (typeof current[key] === 'undefined') missing[key] = value;
    if (Object.keys(missing).length) await chrome.storage.local.set(missing);
    try { if (chrome.sidePanel?.setPanelBehavior) await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }); } catch (_) {}
  });

  chrome.tabs.onRemoved?.addListener(tabId=>void closedGif(tabId).catch(()=>{}));
  chrome.downloads?.onChanged?.addListener(delta=>{
    if(delta?.state?.current==='complete'||delta?.state?.current==='interrupted'||delta?.exists?.current===false)
      void changeTrackedDownload(delta.id).catch(()=>{});
  });
  chrome.downloads?.onErased?.addListener(id=>void changeTrackedDownload(id).catch(()=>{}));

  chrome.action.onClicked.addListener((tab) => { openPanelFor(tab?.id).catch(() => {}); });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return false;

    if (message.type === 'mfgx:getSettings') {
      getSettings().then((settings) => sendResponse({ ok: true, settings }), (e) => sendResponse({ ok: false, error: String(e) }));
      return true;
    }

    if (message.type === 'mfgx:setSettings') {
      const patch = message.settings && typeof message.settings === 'object' ? message.settings : {};
      const allowed = {};
      for (const key of Object.keys(DEFAULTS)) if (Object.prototype.hasOwnProperty.call(patch, key)) allowed[key] = patch[key];
      chrome.storage.local.set(allowed).then(() => getSettings()).then((settings) => sendResponse({ ok: true, settings }), (e) => sendResponse({ ok: false, error: String(e) }));
      return true;
    }

    if (message.type === 'mfgx:scanTab') {
      scanTab(Number(message.tabId),message.documentKey).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e?.message || e) }));
      return true;
    }

    if (message.type === 'mfgx:probeMediaBatch') {
      probeBatch(message.records, message.concurrency).then((items) => sendResponse({ ok: true, items }), (e) => sendResponse({ ok: false, error: String(e?.message || e), items: [] }));
      return true;
    }

    if (['mfgx:trackSelectionBatch','mfgx:downloadReceipt','mfgx:dismissDownloadReceipt','mfgx:dismissSingleDownloadReceipt'].includes(message.type)) {
      if (!isReceiptSender(sender)) {
        sendResponse({ok:false,error:'The download report is available only in the MediaForge sidebar.'});
        return false;
      }
      const action=message.type==='mfgx:trackSelectionBatch'
        ? trackSelectionBatch(message.records,message.skipped,message.pageLocal)
        : message.type==='mfgx:downloadReceipt' ? refreshDownloadReceipt()
        : message.type==='mfgx:dismissSingleDownloadReceipt' ? dismissReportedDownload(message.tabId)
        : serializeDownloadReceipt(async()=>{await chrome.storage.session?.remove([DOWNLOAD_BATCH_LAST,...JOURNAL_KEYS]);return null;});
      action.then(receipt=>sendResponse({ok:true,receipt}),
        error=>sendResponse({ok:false,error:String(error?.message||error).slice(0,180)}));
      return true;
    }

    if (!trustedSender(sender,message)) {
      sendResponse({ ok: false, error: 'Untrusted sender.' });
      return false;
    }

    if(message.type==='mfgx:downloadMetOriginal'){
      if(!isReceiptSender(sender)){sendResponse({ok:false,error:'Open Access downloads must start in the sidebar.'});return false;}
      downloadMetOriginal(message.tabId,message.page).then(result=>sendResponse({ok:true,...result}),
        error=>sendResponse({ok:false,error:String(error?.message||error).slice(0,180)}));
      return true;
    }

    if (message.type === 'mfgx:download') {
      const report=Number.isSafeInteger(message.receiptTabId)&&message.receiptTabId>0&&isReceiptSender(sender);
      const action=report?startReportedDownload(message.record,message.saveAs,message.receiptTabId):
        startDownload(message.record,{saveAs:message.saveAs});
      action.then((r) => sendResponse({ ok: true, ...r }), (e) => sendResponse({ ok: false, error: String(e?.message || e) }));
      return true;
    }

    if (message.type === 'mfgx:downloadBatch') {
      startBatch(message.records, { saveAs: message.saveAs }).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e?.message || e) }));
      return true;
    }

    if (message.type === 'mfgx:convertGif') {
      queueGif(message.record, sender, message.options || {},message.sourceRequestId).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e?.message || e) }));
      return true;
    }

    if (message.type === 'mfgx:openSourceGif') {
      openSourceGif(message,sender).then(sendResponse,()=>sendResponse({ok:false,error:'Could not reopen the converter. Check the GIF report in the MediaForge sidebar.'}));
      return true;
    }

    if (message.type === 'mfgx:openPanelGif') {
      if(!isReceiptSender(sender)){sendResponse(unavailableGif());return false;}
      openTrackedGif(message,null).then(sendResponse,()=>sendResponse(unavailableGif()));
      return true;
    }

    if (message.type === 'mfgx:retryClosedGif') {
      if(!isReceiptSender(sender)){sendResponse({ok:false,error:'Retry is available only in the MediaForge sidebar.'});return false;}
      retryClosedGif(message.jobId).then(sendResponse,e=>sendResponse({ok:false,error:gifError(e?.message)}));
      return true;
    }

    if (message.type === 'mfgx:queueZip') {
      queueZip(message.records, message.options || {}).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e?.message || e) }));
      return true;
    }

    if (message.type === 'mfgx:openPanel') {
      const tabId = sender?.tab?.id ?? message.tabId;
      openPanelFor(tabId).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e?.message || e) }));
      return true;
    }

    if (GIF_WORKER_MESSAGES.has(message.type)) {
      settleGif(message,sender).then(sendResponse,e=>sendResponse({ok:false,error:gifError(e?.message)}));
      return true;
    }

    if (message.type === 'mfgx:zipComplete' && message.jobId) {
      const area=chrome.storage.session||chrome.storage.local;
      area.remove('zipJob:'+message.jobId).then(()=>sendResponse({ok:true}),()=>sendResponse({ok:false}));
      return true;
    }

    return false;
  });
}

if (typeof module === 'object' && module.exports) {
  module.exports = {
    DEFAULTS,
    sanitizeSegment,
    sanitizeFolder,
    extFor,
    filenameFromUrl,
    buildFilename,
    isDownloadableUrl,
    trustedSender,
    isReceiptSender,
    getMetOriginal,
    startDownload,
    browserDownloadResult,
    trackSelectionBatch,
    refreshDownloadReceipt,
    changeTrackedDownload,
    dataUrlMeta,
    parseRemoteMeta,
    probeMedia,
    probeRasterPrefix,
    queueGif,
    settleGif,
    closedGif,
    queueZip,
    mergeRecord
  };
}
