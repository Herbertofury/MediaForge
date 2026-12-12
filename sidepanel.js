'use strict';

const $ = (sel) => document.querySelector(sel);
const list = $('#mediaList');
const empty = $('#emptyState');
const titleEl = $('#pageTitle');
const metaEl = $('#pageMeta');
const countEl = $('#mediaCount');
const pill = $('#statusPill');
const metadataProgress = $('#metadataProgress');
const metadataFill = $('#metadataFill');
const metadataLabel = $('#metadataLabel');
const metadataNumbers = $('#metadataNumbers');
const Classifier = globalThis.MediaForgeClassifier || null;
const workshopLink = $('#openWorkshop');

let activeTabId = null;
let activeWindowId = null;
let activePageUrl = "";
let metDownloadPending = false;
let pageState = null;
let records = [];
let recordById = new Map();
let visibleRecords = [];
let selected = new Set();
const reviewedSelection = new Map();
let allowAutoSelection = true;
let settings = {};
let refreshTimer = 0;
let loadGeneration = 0;
let probeGeneration = 0;
let currentPageKey = '';
let layout = 'list';
let renderGeneration = 0;
let renderQueued = false;
let renderCursor = 0;
workshopLink?.addEventListener('click', () => {
  workshopLink.href = Number.isInteger(activeTabId) && activeTabId >= 0
    ? 'workshop.html?sourceTab='+activeTabId : 'workshop.html';
});
let renderSentinel = null;
const RENDER_BATCH = 72;
const NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
let tabReloadTimer = 0;
let quickMode = 'smart';
let startingDownloadBatch = false;
let manifestSaving = false;

function cooperativeYield() {
  if (globalThis.scheduler?.yield) return globalThis.scheduler.yield();
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 40 });
    else setTimeout(resolve, 0);
  });
}

function postTask(task, priority = 'background', delay = 0) {
  if (globalThis.scheduler?.postTask) return globalThis.scheduler.postTask(task, { priority, delay });
  return new Promise((resolve, reject) => {
    const run = () => Promise.resolve().then(task).then(resolve, reject);
    if (priority === 'background' && typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: Math.max(90, delay) });
    else setTimeout(run, delay);
  });
}


const MAX_THUMBNAIL_REQUESTS = 6;
const nearbyThumbnails = new Set();
const loadingThumbnails = new Map();
let thumbnailDrainPending = false;

function scheduleThumbnailDrain() {
  if (thumbnailDrainPending || !nearbyThumbnails.size) return;
  thumbnailDrainPending = true;
  queueMicrotask(() => {
    thumbnailDrainPending = false;
    while (loadingThumbnails.size < MAX_THUMBNAIL_REQUESTS && nearbyThumbnails.size) {
      const img = nearbyThumbnails.values().next().value;
      nearbyThumbnails.delete(img);
      if (!img.isConnected || !img.dataset.src || img.hasAttribute('src')) continue;
      thumbObserver?.unobserve(img);
      const finish = () => finishThumbnail(img, false);
      const timeout = setTimeout(() => {
        img.closest('.thumb')?.classList.add('noimg');
        finishThumbnail(img, true);
      }, 12000);
      loadingThumbnails.set(img, {finish, timeout});
      img.addEventListener('load', finish, {once:true});
      img.addEventListener('error', finish, {once:true});
      img.src = img.dataset.src;
    }
  });
}

function finishThumbnail(img, cancel) {
  const active = loadingThumbnails.get(img);
  if (!active) return;
  loadingThumbnails.delete(img);
  clearTimeout(active.timeout);
  img.removeEventListener('load', active.finish);
  img.removeEventListener('error', active.finish);
  if (cancel) img.removeAttribute('src');
  scheduleThumbnailDrain();
}

function retireThumbnails(card) {
  const image=card.querySelector('img[data-src]');
  if(!image)return;
  thumbObserver?.unobserve(image);
  nearbyThumbnails.delete(image);
  finishThumbnail(image, true);
}

const thumbObserver = typeof IntersectionObserver === 'function' ? new IntersectionObserver((entries) => {
  for (const {isIntersecting,target} of entries) {
    if (isIntersecting && target.isConnected && !target.hasAttribute('src')) nearbyThumbnails.add(target);
    else nearbyThumbnails.delete(target);
  }
  scheduleThumbnailDrain();
}, { root: null, rootMargin: '600px 0px' }) : null;

window.addEventListener('pagehide', event => {
  if (event.persisted) return;
  thumbObserver?.disconnect();
  nearbyThumbnails.clear();
  for (const img of loadingThumbnails.keys()) finishThumbnail(img, true);
});

let loadMoreObserver = null;

function sendRuntime(message) {
  return new Promise((resolve) => chrome.runtime.sendMessage(message, (r) => resolve(chrome.runtime.lastError ? { ok:false,error:chrome.runtime.lastError.message } : (r || {ok:false}))));
}
function sendTab(tabId, message, frameId) {
  return new Promise((resolve) => {
    const cb = (r) => resolve(chrome.runtime.lastError ? { ok:false,error:chrome.runtime.lastError.message } : (r || {ok:false}));
    if (Number.isInteger(frameId)) chrome.tabs.sendMessage(tabId, message, { frameId }, cb);
    else chrome.tabs.sendMessage(tabId, message, cb);
  });
}
function fnv1a(value) {
  let h = 0x811c9dc5;
  const s = String(value || '');
  for (let i=0;i<s.length;i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}
function recordId(rec) { return rec._id || `${rec.frameId ?? 0}:${rec.type || 'media'}:${fnv1a(rec.url)}`; }
function escText(s) { return String(s ?? ''); }
function prettyType(type) {
  const map = { photo:'IMG', gif:'GIF', video:'VIDEO', audio:'AUDIO', svg:'SVG', subtitle:'CAPTIONS' };
  return map[type] || String(type || 'MEDIA').toUpperCase();
}
function isImage(rec) { return ['photo','gif','svg'].includes(rec?.type); }
function isGifConvertible(rec) { return Boolean(globalThis.MediaForgeX?.gifConvertible(rec)); }
function quality(rec) {
  if (rec.width && rec.height) return `${rec.width}×${rec.height}`;
  if (rec.type === 'photo') return rec.original ? 'Original' : 'Image';
  if (rec.bitrate) return `${Math.round(rec.bitrate / 1000)} kbps`;
  return '—';
}
function formatBytes(value) {
  const n = Number(value) || 0;
  if (!n) return 'Size ?';
  const units = ['B','KB','MB','GB','TB'];
  let v=n,i=0; while(v>=1024 && i<units.length-1){v/=1024;i++;}
  return `${v >= 100 || i===0 ? Math.round(v) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[i]}`;
}
function megapixels(rec) {
  const px=(Number(rec.width)||0)*(Number(rec.height)||0);
  return px ? `${(px/1e6).toFixed(px>=10?1:2)} MP` : '';
}
function filename(rec) {
  if (rec.filename) return rec.filename;
  try { return decodeURIComponent(new URL(rec.url).pathname.split('/').filter(Boolean).pop() || 'media'); }
  catch (_) { return rec.type || 'media'; }
}
function displayUrl(raw) {
  if (/^data:/i.test(raw || '')) return `${String(raw).slice(0,48)}…`;
  if (/^blob:/i.test(raw || '')) return 'blob: local page media';
  try { const u = new URL(raw); return `${u.hostname}${u.pathname}${u.search}`; } catch { return raw || ''; }
}
function isVerifiedUpload(rec){return rec?.original&&['wikimedia-commons','nasa-library'].includes(rec.provider);}
function thumbUrl(rec) {
  if(isVerifiedUpload(rec)){
    const approved=rec.provider==='nasa-library'?Classifier?.nasaPreview(rec.thumb,rec.pageUrl):Classifier?.commonsPreview(rec.thumb);
    return approved?rec.thumb:'';
  }
  if (rec.thumb && /^(https?:|data:|blob:)/i.test(rec.thumb)) return rec.thumb;
  if (isImage(rec) && /^(https?:|data:|blob:)/i.test(rec.url || '')) return rec.url;
  return '';
}
function hostOf(raw) { try { return new URL(raw).hostname; } catch (_) { return ''; } }
function button(text, action, cls='') {
  const b=document.createElement('button'); b.type='button'; b.textContent=text; b.dataset.action=action; if(cls)b.className=cls; return b;
}
function num(id) { return Math.max(0, Number($(id)?.value) || 0); }

function searchMatcher(raw) {
  const q=String(raw||'').trim();
  if (!q) return () => true;
  const m=q.match(/^\/(.*)\/([gimsuy]*)$/);
  if (m) {
    try {
      const re=new RegExp(m[1],m[2]);
      return (rec)=>{re.lastIndex=0;return re.test(recordHaystack(rec));};
    }
    catch (_) {}
  }
  const tokens=q.toLowerCase().split(/\s+/).filter(Boolean);
  return (rec)=>{ const hay=rec._searchLower || recordHaystack(rec).toLowerCase(); return tokens.every(t=>hay.includes(t)); };
}
function recordHaystack(rec) {
  if (rec?._search) return rec._search;
  return [filename(rec),rec.url,rec.title,rec.alt,rec.handle,rec.hostname,rec.type,rec.ext,rec.mime,rec.source,rec.provider,rec._class?.bucket,...(rec._class?.reasons||[]),...(rec.sources||[])].filter(Boolean).join(' ');
}

function prepareRecord(rec) {
  rec._file = filename(rec);
  rec._host = hostOf(rec.url);
  rec._pixels = (Number(rec.width)||0) * (Number(rec.height)||0);
  rec.provider = rec.provider || Classifier?.providerForHost?.(rec._host || rec.hostname || pageState?.page?.hostname || '') || 'web';
  rec._class = Classifier?.classifyMediaRecord?.(rec, pageState?.page || {}) || {bucket:'content',score:0,likelyContent:true,provider:rec.provider,reasons:[]};
  rec._search = [rec._file,rec.url,rec.title,rec.alt,rec.handle,rec.hostname,rec.type,rec.ext,rec.mime,rec.source,rec.provider,rec._class.bucket,...(rec._class.reasons||[]),...(rec.sources||[])].filter(Boolean).join(' ');
  rec._searchLower = rec._search.toLowerCase();
  return rec;
}

function creatorOwner() { return globalThis.MediaForgeX?.creatorMediaHandle(pageState?.page?.url) || null; }
function creatorVideo(record,owner) { return Boolean(globalThis.MediaForgeX?.confirmedCreatorVideo(record,owner)); }
function readFilterState() {
  return {
    quick: quickMode,
    creator: quickMode==='creator' ? creatorOwner() : null,
    type: $('#typeFilter').value,
    sizeMode: $('#sizeFilter').value,
    dimensionMode: $('#dimensionFilter').value,
    minW: num('#minWidth'), maxW: num('#maxWidth'), minH: num('#minHeight'), maxH: num('#maxHeight'),
    minB: num('#minMB')*1048576, maxB: num('#maxMB')*1048576,
    sameHostOnly: $('#sameHostOnly').checked, hideUnknown: $('#hideUnknown').checked,
    pageHost: pageState?.page?.hostname || ''
  };
}

function passesFilters(rec, filters) {
  if (filters.quick==='creator') {
    if (!creatorVideo(rec,filters.creator)) return false;
  } else if (!(filters.quick==='smart'&&filters.type==='subtitle'&&rec.type==='subtitle')&&
      Classifier?.quickFilterPass && !Classifier.quickFilterPass(rec,filters.quick)) return false;
  const type=filters.type;
  if (type !== 'all') {
    if (type === 'images' ? !isImage(rec) : rec.type !== type) return false;
  }
  const size=Number(rec.sizeBytes)||0;
  switch(filters.sizeMode) {
    case 'tiny': if(!(size>0 && size<100*1024)) return false; break;
    case 'small': if(!(size>=100*1024 && size<1024*1024)) return false; break;
    case 'medium': if(!(size>=1024*1024 && size<5*1024*1024)) return false; break;
    case 'large': if(!(size>=5*1024*1024 && size<20*1024*1024)) return false; break;
    case 'huge': if(!(size>=20*1024*1024)) return false; break;
    case 'unknown': if(size>0) return false; break;
  }
  const w=Number(rec.width)||0,h=Number(rec.height)||0,px=w*h;
  switch(filters.dimensionMode) {
    case '512': if(Math.max(w,h)<512) return false; break;
    case '1024': if(Math.max(w,h)<1024) return false; break;
    case '2048': if(Math.max(w,h)<2048) return false; break;
    case '4mp': if(px<4_000_000) return false; break;
    case 'portrait': if(!(h>w && w>0)) return false; break;
    case 'landscape': if(!(w>h && h>0)) return false; break;
    case 'square': if(!(w>0&&h>0&&Math.abs(w-h)/Math.max(w,h)<=0.08)) return false; break;
    case 'unknown': if(w>0&&h>0) return false; break;
  }
  const {minW,maxW,minH,maxH,minB,maxB}=filters;
  if(minW && w<minW) return false; if(maxW && (!w || w>maxW)) return false;
  if(minH && h<minH) return false; if(maxH && (!h || h>maxH)) return false;
  if(minB && size<minB) return false; if(maxB && (!size || size>maxB)) return false;
  if(filters.sameHostOnly && filters.pageHost && rec._host !== filters.pageHost) return false;
  if(filters.hideUnknown && (!size || (isImage(rec)&&(!w||!h)))) return false;
  return true;
}

const numericSortKeys={
  'size-desc':'sizeBytes','size-asc':'sizeBytes','pixels-desc':'_pixels',
  'width-desc':'width','height-desc':'height'
};
function sortRecords(items) {
  // render() passes its own filtered array. ES2019 sort preserves input
  // order for ties, so no per-record wrapper or result array is needed.
  const mode=$('#sortSelect').value;
  if(mode==='content-desc')return items.sort((a,b)=>(Number(b._class?.score)||0)-(Number(a._class?.score)||0));
  const field=Object.hasOwn(numericSortKeys,mode)?numericSortKeys[mode]:null;
  if(field){
    const direction=mode==='size-asc'?1:-1;
    return items.sort((a,b)=>{
      const first=Number(a[field])||0,second=Number(b[field])||0;
      if(!first)return second?1:0;
      if(!second)return -1;
      return direction*(first-second);
    });
  }
  if(mode==='type'||mode==='url')return items.sort((a,b)=>String(a[mode]||'').localeCompare(String(b[mode]||'')));
  if(mode==='name')return items.sort((a,b)=>NAME_COLLATOR.compare(a._file||'',b._file||''));
  const smart=quickMode==='smart';
  return items.sort((a,b)=>{
    if(smart){
      const ap=Number(a.contentPriority)||0,bp=Number(b.contentPriority)||0;
      if(ap!==bp)return bp-ap;
      const ad=Number(a.viewportDistance)||0,bd=Number(b.viewportDistance)||0;
      if(ad!==bd)return ad-bd;
    }
    return (Number(a.globalPosition ?? a.position)||0)-(Number(b.globalPosition ?? b.position)||0);
  });
}

function currentSelection() {
  const out=[], scoped=quickMode==='creator', owner=scoped ? creatorOwner() : null;
  for (const id of selected) {
    const rec=recordById.get(id);
    if (rec && (!scoped || creatorVideo(rec,owner))) out.push(rec);
  }
  return out;
}
async function selectionForAction() {
  const owner=creatorOwner(), mode=quickMode, tabId=activeTabId, generation=loadGeneration, source=pageState?.page?.url;
  try {
    const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
    if(tabId!=null&&tab?.id===tabId&&tabId===activeTabId&&generation===loadGeneration&&source===tab.url&&quickMode===mode&&
        (mode!=='creator'||(owner&&owner===creatorOwner()&&owner===globalThis.MediaForgeX?.creatorMediaHandle(tab?.url))))
      return currentSelection();
  }catch(_){}
  setPill(mode==='creator'?'CREATOR PAGE CHANGED':'PAGE CHANGED','error');
  return [];
}
function setSelection(id,checked){
  reviewedSelection.set(id,checked);
  if(checked)selected.add(id);else selected.delete(id);
}
function clearPageSelection(){
  selected.clear(); reviewedSelection.clear(); allowAutoSelection=false;
}
function visibleSelectionCount() { let n=0; for(const r of visibleRecords) if(selected.has(recordId(r))) n++; return n; }
function updateQuickCounts() {
  const all=records.length;
  const smart=Classifier?.quickFilterPass ? records.reduce((n,r)=>n+(Classifier.quickFilterPass(r,'smart')?1:0),0) : all;
  const a=$('#quickAllCount'), b=$('#quickSmartCount'); if(a)a.textContent=String(all); if(b)b.textContent=String(smart);
  const owner=creatorOwner(), creator=$('#quickCreator');
  if (creator) {
    creator.hidden=!owner;
    if (owner) {
      $('#creatorQuickLabel').textContent='@'+owner+' videos';
      $('#creatorQuickCount').textContent=String(records.reduce((n,r)=>n+Number(creatorVideo(r,owner)),0));
    }
  }
  for(const btn of document.querySelectorAll('[data-quick]')) {
    const active=btn.dataset.quick===quickMode;
    btn.classList.toggle('active',active);
    btn.setAttribute('aria-pressed',String(active));
  }
}
function setPill(text, kind='') { pill.textContent=text; pill.className=`pill${kind?` ${kind}`:''}`; }

function syncSelectionUi() {
  const chosen=currentSelection();
  const visibleChosen=visibleSelectionCount();
  const master=$('#masterSelect');
  master.checked=visibleRecords.length>0 && visibleChosen===visibleRecords.length;
  master.indeterminate=visibleChosen>0 && visibleChosen<visibleRecords.length;
  const known=chosen.reduce((sum,r)=>sum+(Number(r.sizeBytes)||0),0);
  const unknown=chosen.filter(r=>!Number(r.sizeBytes)).length;
  $('#selectionStats').textContent=`${chosen.length} selected · ${visibleRecords.length} shown${known?` · ${formatBytes(known)}${unknown?' + ?':''}`:''}`;
  for(const id of ['downloadSelected','zipSelected','copySelected','exportManifest']) $("#"+id).disabled=!chosen.length||(id==='downloadSelected'&&startingDownloadBatch)||(id==='exportManifest'&&manifestSaving);
}

// Media metadata can arrive while someone is pointing at a control. Keep
// mounted cards and their action buttons alive when only labels change.
const cardStates=new WeakMap();
function cardPresentation(rec){
  const stream=canSaveStream(rec),gif=isGifConvertible(rec)&&!rec.nonDownloadable;
  const thumb=thumbUrl(rec);
  const explanation=rec.nonDownloadable?(Classifier?.directMediaIssue?.(rec)||'Not a direct downloadable file.'):'';
  return {stream,gif,thumb,explanation,key:JSON.stringify([
    thumb,rec.type,rec.frameId||0,Boolean(rec.streamingPage),Boolean(rec.nonDownloadable),stream,gif,explanation
  ])};
}

function syncCardSelection(card,id){
  const on=selected.has(id);
  card.classList.toggle('selected',on);
  card.querySelector('input[data-select]').checked=on;
}

function describeCard(card,rec){
  const title=rec._file||rec.title||rec.type||'Media';
  const source=(rec.source||rec.sources?.[0]||'page').replace(/^network:/,'');
  const ext=(rec.ext||rec.mime||'').toUpperCase(),size=formatBytes(rec.sizeBytes),pixels=megapixels(rec),detail=quality(rec);
  const bucket=rec._class?.bucket||'',content=Boolean(rec._class?.likelyContent);
  const values=[title,rec.title||rec._file,size,pixels,ext,source,Boolean(rec.original),Boolean(rec.commonsRevision),Boolean(rec.nasaDerivative||rec.responsivePreview),rec.provider,bucket,content,detail];
  const state=cardStates.get(card),key=JSON.stringify(values);
  if(state.description===key)return;
  state.description=key;
  state.title.textContent=title;state.title.title=rec.title||rec._file;
  state.detail.textContent=detail;
  const chips=state.chips;
  const add=(text,cls='')=>{
    if(!text)return;
    const chip=document.createElement('span');chip.className='meta-chip'+(cls?' '+cls:'');
    chip.textContent=text;chip.title=text;chips.appendChild(chip);
  };
  chips.replaceChildren();
  add(size,'size');add(pixels);add(ext);add(source,'source');
  if(rec.type==='subtitle')add(rec.title);
  if(rec.original)add('ORIGINAL');
  if(rec.commonsRevision)add('OLDER REVISION');
  if(rec.nasaDerivative||rec.responsivePreview)add('PREVIEW / DERIVATIVE');
  if(rec.provider&&rec.provider!=='web'&&rec.provider!=='local')add(rec.provider.toUpperCase(),'provider');
  if(bucket&&bucket!=='content')add(Classifier?.bucketLabel?.(bucket)||bucket.toUpperCase(),'class-'+bucket);
  else if(content)add('CONTENT','class-content');
  if(rec.streamingPage)add('STREAM PAGE','stream');
}

function createMediaCard(rec,presentation=cardPresentation(rec)) {
  const id=recordId(rec);
  const card=document.createElement('article'); card.className=`media-card${selected.has(id)?' selected':''}`; card.dataset.id=id;
  const check=document.createElement('label'); check.className='card-check'; const input=document.createElement('input'); input.type='checkbox'; input.checked=selected.has(id); input.dataset.select=id; const fake=document.createElement('span'); check.append(input,fake);
  const thumb=document.createElement('div'); thumb.className='thumb'; thumb.dataset.action=rec.streamingPage?'open':'view';
  const tu=presentation.thumb;
  if(tu){
    const img=document.createElement('img');img.dataset.src=tu;img.alt='';img.loading='lazy';img.decoding='async';img.referrerPolicy='no-referrer';img.onerror=()=>thumb.classList.add('noimg');thumb.appendChild(img);
    if(thumbObserver)thumbObserver.observe(img);else img.src=tu;
  }else thumb.classList.add('noimg');
  const chip=document.createElement('span');chip.className='type-chip';chip.textContent=prettyType(rec.type);thumb.appendChild(chip);
  if((rec.frameId||0)>0){const fc=document.createElement('span');fc.className='frame-chip';fc.textContent=`FRAME ${rec.frameId}`;thumb.appendChild(fc);}

  const info=document.createElement('div');info.className='media-info';
  const top=document.createElement('div');top.className='media-top';
  const mt=document.createElement('div');mt.className='media-title';
  const q=document.createElement('div');q.className='quality';top.append(mt,q);
  const chips=document.createElement('div');chips.className='meta-line';
  cardStates.set(card,{key:presentation.key,title:mt,detail:q,chips,description:null});
  describeCard(card,rec);
  const url=document.createElement('div');url.className='media-url';url.textContent=displayUrl(rec.url);url.title=rec.url;
  const actions=document.createElement('div');actions.className='card-actions';
  const canStream=presentation.stream;
  const dl=button(canStream?'Save stream MP4':rec.nonDownloadable?'Stream':'Download',canStream?'stream':'download','download');
  const save=button('Save as…',canStream?'stream-save':'save');
  if(rec.nonDownloadable){
    const explanation=presentation.explanation;
    dl.disabled=!canStream;
    dl.title=canStream?'Save supported clear streams without re-encoding. Keep the sidebar open.':explanation;
    save.disabled=!canStream;
    save.title=canStream?'Choose where to save this MP4. Keep the sidebar open.':explanation;
  }
  actions.append(dl,save);
  if(!rec.streamingPage&&rec.type!=='subtitle')actions.append(button('View','view'));
  actions.append(button('Copy','copy'),button(rec.streamingPage?'Open page':'Open','open'));
  if(presentation.gif){
    const clip=button('Clip GIF','gif-clip','gif');clip.title='Preview and choose a time range before exporting';
    actions.append(button('GIF','gif','gif'),clip);
  }
  if(isImage(rec)&&/^https?:/i.test(rec.url||''))actions.append(button('Lens','lens'));
  info.append(top,chips,url,actions);card.append(check,thumb,info);
  return card;
}

function appendRenderBatch(gen) {
  if(gen!==renderGeneration)return;
  if(renderSentinel){loadMoreObserver?.unobserve(renderSentinel);renderSentinel.remove();renderSentinel=null;}
  const end=Math.min(visibleRecords.length,renderCursor+RENDER_BATCH);
  const frag=document.createDocumentFragment();
  for(;renderCursor<end;renderCursor++)frag.appendChild(createMediaCard(visibleRecords[renderCursor]));
  list.appendChild(frag);
  if(renderCursor<visibleRecords.length)mountRenderSentinel();
}

function mountRenderSentinel(){
  renderSentinel=document.createElement('div');renderSentinel.className='render-sentinel';renderSentinel.setAttribute('aria-hidden','true');list.appendChild(renderSentinel);
  loadMoreObserver?.observe(renderSentinel);
}

function reconcileRenderedCards(count){
  if(renderSentinel){loadMoreObserver?.unobserve(renderSentinel);renderSentinel.remove();renderSentinel=null;}
  const mounted=new Map([...list.children].map(node=>[node.dataset.id,node]));
  let cursor=list.firstElementChild;
  const limit=Math.min(count,visibleRecords.length);
  for(let index=0;index<limit;index++){
    const rec=visibleRecords[index],id=recordId(rec);
    const old=mounted.get(id),presentation=cardPresentation(rec);
    let node=old;
    if(!old||cardStates.get(old)?.key!==presentation.key){
      node=createMediaCard(rec,presentation);
    }else{
      mounted.delete(id);
      syncCardSelection(node,id);
      describeCard(node,rec);
    }
    if(node!==cursor)list.insertBefore(node,cursor);
    cursor=node.nextElementSibling;
  }
  for(const outdated of mounted.values()){
    retireThumbnails(outdated);
    outdated.remove();
  }
  renderCursor=limit;
}

function render() {
  const gen=++renderGeneration;
  const match=searchMatcher($('#searchInput').value);
  const filters=readFilterState();
  visibleRecords=sortRecords(records.filter((rec)=>match(rec)&&passesFilters(rec,filters)));
  list.classList.toggle('compact',layout==='compact');
  if(renderCursor){
    reconcileRenderedCards(renderCursor);
    if(renderCursor<visibleRecords.length)mountRenderSentinel();
  }else appendRenderBatch(gen);
  countEl.textContent=String(records.length);
  updateQuickCounts();
  empty.classList.toggle('visible',!visibleRecords.length);
  setPill(records.length?`${visibleRecords.length}/${records.length}`:'WAITING');
  syncSelectionUi();
}

function requestRender() {
  if(renderQueued)return;
  renderQueued=true;
  requestAnimationFrame(()=>{renderQueued=false;render();});
}

if(typeof IntersectionObserver==='function'){
  loadMoreObserver=new IntersectionObserver((entries)=>{
    if(entries.some((entry)=>entry.isIntersecting))appendRenderBatch(renderGeneration);
  },{root:null,rootMargin:'900px 0px'});
}

async function downloadOne(rec, saveAs=Boolean(settings.saveAs),receiptTabId) {
  if(rec?.nonDownloadable) return {ok:false,error:'This item is a streamed/provider page record, not a direct downloadable media file.'};
  if(/^blob:/i.test(rec.url||'')) return sendTab(activeTabId,{type:'mfgx:downloadLocal',record:rec,saveAs},rec.frameId);
  return sendRuntime({type:'mfgx:download',record:rec,saveAs,receiptTabId});
}

const streamReceipt=$('#streamReceipt'), streamStatus=$('#streamStatus'), stopStream=$('#stopStream');
const retryStreamMemory=$('#retryStreamMemory');
let activeStream=null,memoryStreamRetry=null;
function offerMemoryStreamRetry(value){
  memoryStreamRetry=value;
  retryStreamMemory.hidden=!value;
}
retryStreamMemory.addEventListener('click',event=>{
  if(!event.isTrusted||!memoryStreamRetry||activeStream)return;
  const {record,page,tabId,requestSaveAs}=memoryStreamRetry;
  offerMemoryStreamRetry(null);
  if(activeTabId!==tabId||pageState?.page?.url!==page){
    streamMessage('The source tab changed. Open it and start the save again.',false);return;
  }
  void saveStream(record,requestSaveAs,true);
});

function canSaveStream(rec,page=pageState?.page?.url){
  if(!['HLS','DASH'].includes(rec.adaptiveKind) || !page || !globalThis.MediaForgeClearHls) return false;
  try { globalThis.MediaForgeClearHls.source(rec.url,page,rec.adaptiveKind); return true; } catch (_) { return false; }
}
function streamMessage(text,cancellable){
  if(!streamReceipt)return;
  streamReceipt.hidden=false;
  streamStatus.textContent=text;
  stopStream.hidden=!cancellable;
}
function verifyBrowserSave(id,{record,...options}={}){
  return globalThis.MediaForgeBrowserSave.verify(chrome.downloads,id,{...options,
    unexpectedDocument:record?mime=>Classifier?.unexpectedDocument(mime,record):undefined});
}
stopStream?.addEventListener('click',()=>activeStream?.abort());

const singleReceipt=$('#singleDownloadReceipt'), singleStatus=$('#singleDownloadStatus');
const retrySingleDownload=$('#retrySingleDownload');
let latestSingleSave=null,singleRetry=null;
let openedSingleReceipt=false,recoveredSingleTab=null,shownSingleTab=null,singleViewGeneration=0;
const directOriginalUrl=rec=>globalThis.MediaForgeX?.bestObservedRecord?.(rec)?.url||rec?.url;
function offerSingleRetry(value){
  singleRetry=value;
  retrySingleDownload.hidden=!value;
}
function sameSingleRetry(plan){
  const current=recordById.get(plan.id);
  return latestSingleSave===plan.watch&&!plan.watch.signal.aborted&&plan.tab===activeTabId&&
    plan.key===currentPageKey&&plan.page===pageState?.page?.url&&directOriginalUrl(current)===plan.originalUrl;
}
$('#dismissSingleDownload')?.addEventListener('click',()=>{
  singleViewGeneration++;
  if(shownSingleTab)void sendRuntime({type:'mfgx:dismissSingleDownloadReceipt',tabId:shownSingleTab}).catch(()=>{});
  shownSingleTab=null;
  recoveredSingleTab=null;
  latestSingleSave?.abort();
  latestSingleSave=null;
  offerSingleRetry(null);
  singleReceipt.hidden=true;
});
async function recoverSingleOnOpen(tabId){
  const area=chrome.storage.session;
  if(openedSingleReceipt||!tabId||!area)return;
  openedSingleReceipt=true;
  const generation=singleViewGeneration;
  let row;
  try {row=(await area.get('mfgxDownloadSingleLast')).mfgxDownloadSingleLast;}
  catch {return;}
  if(row?.tabId!==tabId||!Number.isSafeInteger(row.id)||row.id<0||activeTabId!==tabId||
     latestSingleSave||singleViewGeneration!==generation)return;
  const watch=new AbortController();
  latestSingleSave=watch;recoveredSingleTab=shownSingleTab=tabId;
  const show=text=>{
    if(latestSingleSave!==watch||watch.signal.aborted||activeTabId!==tabId)return;
    singleReceipt.hidden=false;
    singleStatus.textContent='Earlier download: '+text;
  };
  show('Checking browser status.');
  try{
    await verifyBrowserSave(row.id,{signal:watch.signal,record:{expectedMedia:row.expectedMedia===true}});
    show('Saved.');
  }catch(error){show(String(error?.message||error).slice(0,240));}
}
retrySingleDownload.addEventListener('click',async event=>{
  if(!event.isTrusted||!singleRetry)return;
  const retry=singleRetry;
  offerSingleRetry(null);
  try {
    const source=await chrome.tabs.get(retry.tab);
    if(sameSingleRetry(retry)&&source?.active&&source.status==='complete'&&
       source.url===retry.page&&(!source.pendingUrl||source.pendingUrl===retry.page)){
      void downloadAndReport(recordById.get(retry.id),retry.saveAs);return;
    }
  }catch { /* The tab closed or browser access changed. */ }
  if(latestSingleSave===retry.watch)
    singleStatus.textContent='The source changed. Open the original page and select an available copy.';
});
async function downloadAndReport(rec,saveAs=Boolean(settings.saveAs)){
  singleViewGeneration++;
  recoveredSingleTab=null;
  shownSingleTab=activeTabId;
  offerSingleRetry(null);
  latestSingleSave?.abort();
  const watch=new AbortController();
  latestSingleSave=watch;
  const origin={watch,tab:activeTabId,page:pageState?.page?.url,key:currentPageKey,id:recordId(rec),
    originalUrl:directOriginalUrl(rec),saveAs};
  const name=String(rec.filename||rec.title||'File').slice(0,120);
  const show=text=>{
    if(latestSingleSave!==watch)return;
    singleReceipt.hidden=false;
    singleStatus.textContent=name+': '+text;
  };
  show('Requesting download.');
  let result;
  try{
    result=await downloadOne(rec,saveAs,/^https?:/iu.test(origin.originalUrl||'')?origin.tab:undefined);
    if(!result?.ok){show(result?.error||'The browser did not start the download.');return result||{ok:false};}
    if(/^blob:/i.test(rec.url||'')&&!Number.isInteger(result.downloadId)){
      show('Download requested by the page. Check browser Downloads for the result.');
      return result;
    }
    if(watch.signal.aborted)return result;
    show('Download started. Waiting for browser confirmation.');
    await verifyBrowserSave(result.downloadId,{signal:watch.signal,record:rec});
    show('Saved.');
  }catch(error){
    if(!watch.signal.aborted){
      show(String(error?.message||error).slice(0,240));
      if(error?.downloadReason==='USER_CANCELED'&&origin.page&&origin.key&&
         /^https?:/iu.test(origin.originalUrl||'')&&sameSingleRetry(origin))offerSingleRetry(origin);
    }
    return watch.signal.aborted?result||{ok:false}:{ok:false,error:String(error?.message||error)};
  }
  return result;
}

async function saveStream(rec,requestSaveAs=false,memoryOnly=false){
  const page=pageState?.page?.url;
  const tabId=activeTabId;
  const saveAs=requestSaveAs||Boolean(settings.saveAs);
  const folder=settings.folder;
  if(activeStream)return {ok:false,error:'Another stream is already being saved.'};
  offerMemoryStreamRetry(null);
  if(!canSaveStream(rec,page))return {ok:false,error:'Open the page that owns this playlist.'};
  const controller=new AbortController();
  activeStream=controller;
  const samePage=async()=>{
    const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
    return tab?.id===tabId && tab.url===page;
  };
  let temporaryUrl, handedOff=false;
  try{
    if(!await samePage())throw new Error('The source tab changed. Open it and try again.');
    const format=rec.adaptiveKind;
    streamMessage('Checking the clear '+format+' playlist'+(memoryOnly?' for an in-memory save.':'.'),true);
    return await globalThis.MediaForgeClearHls.withSave(rec.url,page,{
      signal:controller.signal,
      format,memoryOnly,
      planDash:format==='DASH'?async manifest=>{
        const planner=await import(chrome.runtime.getURL('vendor/dash-plan/mediaforge_dash_browser_plan.mjs'));
        await planner.default();
        return JSON.parse(planner.plan_clear_dash(manifest));
      }:undefined,
      stagedMux:(plan,signal)=>{
        streamMessage('Combining the original video and audio using temporary browser storage.',true);
        return globalThis.MediaForgeStreamMux.muxStaged(plan,signal);
      },
      muxSplit:(plan,signal)=>{
        streamMessage('Combining the original video and audio without re-encoding.',true);
        return globalThis.MediaForgeStreamMux.mux(plan,signal);
      },
      progress:(done,total)=>streamMessage('Verified '+done+' of '+total+' fragments.',true),
    },async result=>{
      controller.signal.throwIfAborted();
      if(!await samePage())throw new Error('The source tab changed. Nothing was saved.');
      controller.signal.throwIfAborted();
      streamMessage('Waiting for the browser to finish saving the MP4.',false);
      temporaryUrl=URL.createObjectURL(result.blob);
      const stem=filename(rec).replace(/\.[^.]+$/,'').normalize('NFKC').replace(/[^a-z0-9 _-]+/gi,'_').trim().slice(0,72);
      try{
        const id=await chrome.downloads.download({url:temporaryUrl,filename:globalThis.MediaForgeDownloadPath.downloadPath(folder, 'Stream-'+(stem||'video')+'.mp4'),
          saveAs,conflictAction:'uniquify'});
        handedOff=true;
        await verifyBrowserSave(id,{expectedBytes:result.blob.size});
      }finally{URL.revokeObjectURL(temporaryUrl);temporaryUrl=null;}
      const q=result.quality;
      streamMessage('Stream MP4 saved'+(q?'  /  '+q.width+'x'+q.height+
        (q.fps===null?' (frame rate not reported)':' at '+q.fps+' fps')+
        (q.videoRange?' / HDR '+q.videoRange:'')+'.':'.'),false);
      return {ok:true};
    });
  }catch(error){
    if(!controller.signal.aborted&&!handedOff&&!memoryOnly&&error?.code==='STREAM_STORAGE_UNAVAILABLE'){
      offerMemoryStreamRetry({record:rec,page,tabId,requestSaveAs});
    }
    const message=controller.signal.aborted&&!handedOff?'Stream canceled. Nothing was saved.':
      (error instanceof TypeError&&!handedOff?'The stream could not be read. No alternate source was used.':String(error?.message||'Stream could not be saved.'));
    streamMessage(message,false);
    return {ok:false,error:message};
  }finally{
    if(temporaryUrl)URL.revokeObjectURL(temporaryUrl);
    activeStream=null;
  }
}

list.addEventListener('change',(event)=>{
  const input=event.target.closest('input[data-select]'); if(!input)return;
  setSelection(input.dataset.select,input.checked);
  input.closest('.media-card')?.classList.toggle('selected',input.checked);syncSelectionUi();
});
list.addEventListener('click',async(event)=>{
  if(event.target.closest('input[data-select],.card-check'))return;
  const card=event.target.closest('.media-card'); if(!card)return;
  const rec=recordById.get(card.dataset.id); if(!rec)return;
  let action=event.target.closest('[data-action]')?.dataset.action;
  if(!action&&event.target.closest('.thumb'))action='view'; if(!action)return;
  const btn=event.target.closest('button');btn?.classList.add('busy');
  let r={ok:false};
  if((action==='stream'||action==='stream-save')&&event.isTrusted)r=await saveStream(rec,action==='stream-save');
  if(action==='download')r=await downloadAndReport(rec);
  if(action==='save')r=await downloadAndReport(rec,true);
  if(action==='gif'||action==='gif-clip')r=await sendRuntime({type:'mfgx:convertGif',record:rec,options:{fps:settings.gifFps,maxWidth:settings.gifMaxWidth,quality:settings.gifQuality,sourceTabId:activeTabId,reviewRange:action==='gif-clip'}});
  if(action==='view')r=await sendTab(activeTabId,{type:'mfgx:viewRecord',record:rec},rec.frameId);
  if(action==='copy'){try{await navigator.clipboard.writeText(rec.url);r={ok:true};}catch(e){r={ok:false,error:String(e)}}}
  if(action==='open'){try{await chrome.tabs.create({url:rec.url,active:true});r={ok:true};}catch(e){r={ok:false,error:String(e)}}}
  if(action==='lens'){try{await chrome.tabs.create({url:`https://lens.google.com/uploadbyurl?url=${encodeURIComponent(rec.url)}`,active:true});r={ok:true};}catch(e){r={ok:false,error:String(e)}}}
  btn?.classList.remove('busy');btn?.classList.add(r?.ok?'success':'error');setTimeout(()=>btn?.classList.remove('success','error'),1200);
  if(!r?.ok&&r?.error){
    setPill('ACTION ERROR','error');
    if(action==='gif'||action==='gif-clip')showGifResult({status:'failed',error:r.error});
  }
});

$('#masterSelect').addEventListener('change',(e)=>{for(const rec of visibleRecords){const id=recordId(rec);setSelection(id,e.target.checked);}requestRender();});
$('#selectVisible').addEventListener('click',()=>{for(const r of visibleRecords)setSelection(recordId(r),true);requestRender();});
$('#clearSelection').addEventListener('click',()=>{clearPageSelection();requestRender();});
$('#invertVisible').addEventListener('click',()=>{for(const r of visibleRecords){const id=recordId(r);setSelection(id,!selected.has(id));}requestRender();});

const receiptSection=$('#downloadReceipt'), receiptMessage=$('#downloadReceiptMessage');
const receiptDetails=$('#downloadReceiptDetails'), receiptIssues=$('#downloadReceiptIssues');
function showDownloadReceipt(receipt) {
  if(!receiptSection)return;
  receiptSection.hidden=!receipt;
  if(!receipt)return;
  const rows=Array.isArray(receipt.items)?receipt.items:[];
  const counts={saved:0,pending:0,failed:0,missing:0,unconfirmed:0,unexpected:0};
  for(const row of rows)if(Object.hasOwn(counts,row.state))counts[row.state]++;
  const parts=[`${counts.saved} saved`];
  if(receipt.phase==='queueing')parts.push(startingDownloadBatch
    ? `queueing ${receipt.planned}` : `${receipt.planned} start(s) unconfirmed; check browser Downloads`);
  if(receipt.unconfirmedStarts)parts.push(`${receipt.unconfirmedStarts} start unconfirmed; check browser Downloads`);
  if(receipt.notAttempted)parts.push(`${receipt.notAttempted} not attempted`);
  for(const [num,label] of [[counts.pending,'in progress'],[(receipt.failedToStart||0)+counts.failed,'failed'],
    [counts.missing,'missing'],[counts.unexpected,counts.unexpected===1?'non-media response':'non-media responses'],[counts.unconfirmed,'unconfirmed'],[receipt.pageLocal,'page-local (not verified)'],
    [receipt.skipped,'skipped'],[receipt.duplicate,'duplicate(s) skipped']]) {
    if(num)parts.push(`${num} ${label}`);
  }
  if(receipt.error)parts.push(String(receipt.error).slice(0,200));
  receiptMessage.textContent=parts.join(' · ');
  const problematic=rows.filter(row=>['failed','missing','unconfirmed','unexpected'].includes(row.state));
  receiptDetails.hidden=!problematic.length;
  const issues=problematic.slice(0,30).map(row=>{
    const li=document.createElement('li');
    const reason=row.reason?.toLowerCase().replaceAll('_',' ');
    const documentKind = row.reason==='JSON_INSTEAD_OF_MEDIA'?'JSON document':
      row.reason==='PROBLEM_INSTEAD_OF_MEDIA'?'problem document':'web page';
    li.textContent=`${row.name || 'File'}: ${row.state==='unexpected'?'the browser saved a '+documentKind+' instead of media; the file was left untouched':reason || row.state}`;
    return li;
  });
  if(problematic.length>30){
    const more=document.createElement('li');
    more.textContent=`${problematic.length-30} more in browser Downloads.`;
    issues.push(more);
  }
  receiptIssues.replaceChildren(...issues);
}
$('#dismissDownloadReceipt')?.addEventListener('click',async()=>{
  await sendRuntime({type:'mfgx:dismissDownloadReceipt'});
  showDownloadReceipt(null);
});

$('#downloadSelected').addEventListener('click',async()=>{
  if(startingDownloadBatch)return;
  const chosen=await selectionForAction(); if(!chosen.length||startingDownloadBatch)return;
  const btn=$('#downloadSelected'), tabId=activeTabId;
  startingDownloadBatch=true; btn.classList.add('busy'); syncSelectionUi();
  const regular=chosen.filter(r=>!r.nonDownloadable&&!/^blob:/i.test(r.url||''));
  const blobs=chosen.filter(r=>!r.nonDownloadable&&/^blob:/i.test(r.url||''));
  try {
    const response=await sendRuntime({type:'mfgx:trackSelectionBatch',records:regular,
      skipped:chosen.length-regular.length-blobs.length,pageLocal:blobs.length});
    if(!response?.ok){
      showDownloadReceipt({phase:'tracking',items:[],error:(response?.error||'Batch could not be verified.')+' Check browser Downloads before retrying.'});
      return;
    }
    showDownloadReceipt(response.receipt);
    for(const rec of blobs) await sendTab(tabId,{type:'mfgx:downloadLocal',record:rec,saveAs:false},rec.frameId);
  } finally {startingDownloadBatch=false;btn.classList.remove('busy');syncSelectionUi();}
});

$('#zipSelected').addEventListener('click',async()=>{
  const chosen=await selectionForAction();if(!chosen.length)return;
  const b=$('#zipSelected');
  if(b.classList.contains('busy'))return;
  const notice=$('#zipSelectionNotice');
  const blocked=chosen.reduce((n,r)=>n+Number(Boolean(Classifier.zipSourceIssue(r))),0);
  notice.hidden=false;
  if(blocked){
    notice.textContent=blocked+' of '+chosen.length+' selected cannot go in a ZIP. Deselect streams, page-only files or unavailable items, then try again. Nothing was queued.';
    return;
  }
  notice.hidden=true;
  notice.textContent='';
  b.classList.add('busy');
  try{
    const r=await sendRuntime({type:'mfgx:queueZip',records:chosen,options:{pageTitle:pageState?.page?.title||'page-media'}});
    setPill(r?.ok?'ZIP '+r.count+' QUEUED':'ZIP ERROR',r?.ok?'success':'error');
    if(!r?.ok){
      notice.hidden=false;
      notice.textContent=r?.error||'The ZIP could not be queued. Nothing was saved.';
    }
  }finally{b.classList.remove('busy');}
});
$('#copySelected').addEventListener('click',async()=>{const urls=(await selectionForAction()).map(r=>r.url);if(!urls.length)return;try{await navigator.clipboard.writeText(urls.join('\n'));setPill(`${urls.length} URLS COPIED`,'success');}catch(_){setPill('COPY ERROR','error');}});
$('#exportManifest').addEventListener('click',async()=>{
  if(manifestSaving)return;
  const button=$('#exportManifest'), status=$('#manifestExportStatus');
  let url;
  manifestSaving=true;button.disabled=true;
  const report=(message,pillText,kind)=>{
    status.hidden=false;status.textContent=message;setPill(pillText,kind);
  };
  report('Preparing selected media JSON.','EXPORTING');
  try{
    const chosen=await selectionForAction();
    if(!chosen.length){report('No selected media to export.','NO SELECTION');return;}
    if(typeof chrome.downloads?.download!=='function'){
      report('This browser does not support file downloads. No JSON was saved.','EXPORT UNAVAILABLE','error');return;
    }
    const page=pageState?.page||null;
    const payload={exportedAt:new Date().toISOString(),page,count:chosen.length,records:chosen.map(({_id,...r})=>r)};
    const blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json'});
    url=URL.createObjectURL(blob);
    const host=(page?.hostname||'page').replace(/[^a-z0-9._-]+/gi,'_');
    const id=await chrome.downloads.download({url,filename:globalThis.MediaForgeDownloadPath.downloadPath(settings.folder,host+'-media-manifest.json'),saveAs:Boolean(settings.saveAs),conflictAction:'uniquify'});
    report('JSON download started. Waiting for the browser to confirm the save.','EXPORTING');
    await verifyBrowserSave(id,{expectedBytes:blob.size,canceledMessage:'JSON export canceled. Select JSON to retry.'});
    report('Selected media JSON saved.','JSON EXPORTED','success');
  }catch(error){
    const detail=String(error?.message||error).slice(0,200);
    report(detail.startsWith('JSON export canceled.')?detail:'JSON save not confirmed. '+detail,'EXPORT NOT SAVED','error');
  }finally{
    if(url)URL.revokeObjectURL(url);
    manifestSaving=false;
    syncSelectionUi();
  }
});

function updateProgress(done,total,label='Reading file sizes…') {
  metadataProgress.hidden=!total||done>=total;
  metadataLabel.textContent=label;metadataNumbers.textContent=`${done} / ${total}`;metadataFill.style.width=`${total?Math.min(100,done/total*100):0}%`;
}
function needsImageDimensions(rec){
  if(!isImage(rec)||isVerifiedUpload(rec)||(Number(rec.width)&&Number(rec.height)))return false;
  return /^data:/i.test(rec.url||'')||(/^https?:/i.test(rec.url||'')&&
    /^(?:image\/)?(?:jpe?g|png|apng|gif|webp|avif)$/i.test(rec.mime||rec.ext||''));
}
function loadImageDimensions(rec,timeout=7000) {
  if(!needsImageDimensions(rec)||!/^data:/i.test(rec.url||''))return Promise.resolve(null);
  return new Promise((resolve)=>{
    const img=new Image();let done=false;const finish=(v)=>{if(done)return;done=true;clearTimeout(timer);img.onload=img.onerror=null;resolve(v);};
    const timer=setTimeout(()=>finish(null),timeout);img.onload=()=>finish({width:img.naturalWidth||0,height:img.naturalHeight||0});img.onerror=()=>finish(null);img.referrerPolicy='no-referrer';img.decoding='async';img.src=rec.url;
  });
}

async function mapLimit(items,limit,fn) {
  const out=new Array(items.length);let cursor=0;
  async function worker(){while(cursor<items.length){const i=cursor++;out[i]=await fn(items[i],i);if(i%4===3)await cooperativeYield();}}
  await Promise.all(Array.from({length:Math.max(1,Math.min(limit,items.length||1))},worker));
  return out;
}

async function probeAllMetadata(source,gen) {
  if(gen!==probeGeneration)return;
  const candidates=source.filter(r=>r.type!=='subtitle'&&!r.nonDownloadable&&r.url&&!/^blob:/i.test(r.url)&&(!Number(r.sizeBytes)||needsImageDimensions(r)));
  // Preserve complete probing, but put likely user-content first so meaningful
  // media reaches accurate size/resolution state before page chrome and junk.
  candidates.sort((a,b)=>(Number(Boolean(b._class?.likelyContent))-Number(Boolean(a._class?.likelyContent))) || ((Number(b._class?.score)||0)-(Number(a._class?.score)||0)));
  if(!candidates.length){metadataProgress.hidden=true;setPill(`${records.length} READY`,'success');return;}
  let done=0;updateProgress(done,candidates.length,'Reading sizes + dimensions…');
  const networkConcurrency=Math.max(4,Math.min(8,Math.floor((navigator.hardwareConcurrency||8)/2)));
  const dimensionConcurrency=Math.max(2,Math.min(5,Math.floor((navigator.hardwareConcurrency||8)/3)));
  for(let i=0;i<candidates.length;i+=32){
    if(gen!==probeGeneration)return;
    const chunk=candidates.slice(i,i+32);
    const dimCandidates=chunk.map((rec,index)=>({rec,index})).filter(x=>needsImageDimensions(x.rec)&&/^data:/i.test(x.rec.url));
    const [sizeResult,dimPairs]=await Promise.all([
      sendRuntime({type:'mfgx:probeMediaBatch',records:chunk.map(rec=>({url:rec.url,probeDimensions:needsImageDimensions(rec)&&/^https?:/i.test(rec.url)})),concurrency:networkConcurrency}),
      mapLimit(dimCandidates,dimensionConcurrency,async(x)=>({index:x.index,value:await loadImageDimensions(x.rec)}))
    ]);
    if(gen!==probeGeneration)return;
    const metaByUrl=new Map((sizeResult?.items||[]).map(x=>[x.url,x]));
    const dimByIndex=new Map(dimPairs.filter(x=>x?.value).map(x=>[x.index,x.value]));
    chunk.forEach((rec,index)=>{const m=metaByUrl.get(rec.url);if(m){if(m.sizeBytes)rec.sizeBytes=m.sizeBytes;if(m.mime)rec.mime=m.mime;}const d=dimByIndex.get(index)||(m?.width&&m?.height?m:null);if(d?.width&&d?.height){rec.width=d.width;rec.height=d.height;}prepareRecord(rec);});
    done+=chunk.length;updateProgress(done,candidates.length,'Reading sizes + dimensions…');requestRender();
    await cooperativeYield();
  }
  metadataProgress.hidden=true;setPill(`${records.length} READY`,'success');setTimeout(()=>setPill(`${visibleRecords.length}/${records.length}`),1000);
}

function mergeStateIntoPanel(state, tab, phase = 'deep') {
  const newKey = JSON.stringify([tab?.id??activeTabId,state.page?.url||tab?.url||'',state.documentKey||null]);
  const pageChanged = currentPageKey !== newKey;
  const oldByKey = new Map((pageChanged?[]:records).map(r=>[r.type+'|'+r.url,r]));
  const resetCreator=pageChanged&&quickMode==='creator';
  if(resetCreator)quickMode='smart';
  pageState=state; currentPageKey=newKey;
  if(pageChanged){
    reviewedSelection.clear();
    selected.clear();
    allowAutoSelection=!resetCreator;
    reconcileRenderedCards(0);
  }

  const merged = new Map(phase === 'deep' ? oldByKey : []);
  for (const raw of state.records || []) {
    const key = `${raw.type}|${raw.url}`;
    const old = oldByKey.get(key) || {};
    const rec = {
      ...old,
      ...raw,
      thumb: Classifier?.preferThumbnail(raw.url,raw.thumb,old.thumb) || raw.thumb || old.thumb || '',
      sizeBytes: raw.sizeBytes || old.sizeBytes || 0,
      mime: raw.mime || old.mime || '',
      width: raw.width || old.width || 0,
      height: raw.height || old.height || 0,
      xPostMedia: Boolean(raw.xPostMedia || old.xPostMedia),
      xAvatar: Boolean(raw.xAvatar || old.xAvatar),
      xSiteChrome: Boolean(raw.xSiteChrome || old.xSiteChrome),
      promoted: Boolean(raw.promoted || old.promoted),
      visible: Boolean(raw.visible || old.visible),
      contentPriority: Math.max(Number(raw.contentPriority) || 0, Number(old.contentPriority) || 0),
      viewportDistance: Math.min(
        Number.isFinite(Number(raw.viewportDistance)) ? Number(raw.viewportDistance) : Number.MAX_SAFE_INTEGER,
        Number.isFinite(Number(old.viewportDistance)) ? Number(old.viewportDistance) : Number.MAX_SAFE_INTEGER
      )
    };
    rec._id = recordId(rec);
    merged.set(key, prepareRecord(rec));
  }
  records = [...merged.values()];
  recordById = new Map(records.map((r) => [recordId(r), r]));

  const valid = new Set(records.map(recordId));
  selected = new Set([...selected].filter(id=>valid.has(id)));
  for(const r of records){
    const id=recordId(r), choice=reviewedSelection.get(id);
    if(choice!==undefined){
      if(choice)selected.add(id);else selected.delete(id);
    }else if(r.responsivePreview){
      selected.delete(id);
    }else if(allowAutoSelection&&quickMode!=='creator'&&!oldByKey.has(r.type+'|'+r.url)&&
        (!Classifier?.quickFilterPass||Classifier.quickFilterPass(r,'smart'))&&!r.nonDownloadable)selected.add(id);
  }

  titleEl.textContent = state.page?.title || tab?.title || 'Untitled page';
  const frames = state.frameCount > 1 ? ` · ${state.frameCount} frames` : '';
  metaEl.textContent = phase === 'priority'
    ? `${state.page?.hostname || ''} · instant content${frames} · deep scan finishing…`
    : `${state.page?.hostname || ''}${frames} · deep scan complete`;
  requestRender();
}

async function loadPage() {
  const gen = ++loadGeneration;
  probeGeneration++;
  setPill('FINDING CONTENT');
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if(gen!==loadGeneration)return;
  activeTabId = tab?.id ?? null;
  if(recoveredSingleTab!==null&&activeTabId!==recoveredSingleTab){
    latestSingleSave?.abort();
    latestSingleSave=null;recoveredSingleTab=shownSingleTab=null;singleReceipt.hidden=true;
  }
  void recoverSingleOnOpen(activeTabId);
  activeWindowId = tab?.windowId ?? null;
  const currentUrl=tab?.url||'';
  if (currentUrl!==activePageUrl) $('#metOriginalStatus').textContent='';
  activePageUrl=currentUrl;
  $('#metOriginalPanel').hidden=!Classifier?.metObjectId(activePageUrl);
  if (!activeTabId) {
    titleEl.textContent = 'No active tab'; metaEl.textContent = ''; pageState=null; records = []; recordById = new Map(); selected.clear(); render(); setPill('IDLE'); return;
  }

  // Instant lane: ask only the top-frame content script for semantic/visible
  // media. No all-frame injection, stylesheet walk, network cache sweep, or
  // metadata probing can delay the first useful cards.
  const fast = await sendTab(activeTabId, { type: 'mfgx:getFastPageState' }, 0);
  if (gen !== loadGeneration) return;
  if (fast?.ok) {
    mergeStateIntoPanel({ ...fast, tab: { id: activeTabId, title: tab.title || '', url: tab.url || '' }, frameCount: 1 }, tab, 'priority');
    setPill(fast.records?.length ? 'CONTENT READY' : 'DEEP SCAN');
    // Guarantee the instant lane gets a paint before deep discovery begins.
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }

  const state = await sendRuntime({ type: 'mfgx:scanTab', tabId: activeTabId, documentKey: fast?.documentKey });
  if (gen !== loadGeneration) return;
  if(state?.reason==='page-changed'||(state?.ok&&fast?.ok&&state.page?.url!==fast.page?.url)){
    pageState=null;currentPageKey='';records=[];recordById=new Map();selected.clear();reviewedSelection.clear();
    metaEl.textContent='The source page changed. Refresh to scan this page.';
    render();setPill('PAGE CHANGED','error');return;
  }
  if (!state?.ok) {
    if (fast?.ok) { setPill('INSTANT ONLY', 'error'); return; }
    titleEl.textContent = tab.title || 'Unsupported page'; metaEl.textContent = tab.url || ''; pageState=null; records = []; recordById = new Map(); selected.clear(); render(); setPill('NO ACCESS', 'error'); return;
  }

  if(fast?.documentKey&&state.documentKey!==fast.documentKey)return;
  mergeStateIntoPanel(state, tab, 'deep');
  setPill(`${visibleRecords.length}/${records.length}`, 'success');
  if (settings.autoProbeSizes !== false) {
    const pg = ++probeGeneration;
    const priority = /size|pixels|width|height/.test($('#sortSelect').value) ? 'user-visible' : 'background';
    postTask(() => probeAllMetadata(records, pg), priority, priority === 'background' ? 120 : 0).catch(() => {});
  }
}

function schedulePageLoad(delay=100){
  clearTimeout(tabReloadTimer);
  tabReloadTimer=setTimeout(()=>loadPage().catch(()=>{}),delay);
}


$('#metOriginalDownload').addEventListener('click',async()=>{
  if(metDownloadPending||!activeTabId||!Classifier?.metObjectId(activePageUrl))return;
  const button=$('#metOriginalDownload'), status=$('#metOriginalStatus');
  const page=activePageUrl,tabId=activeTabId;
  metDownloadPending=true;button.disabled=true;status.textContent='Checking The Met’s Open Access catalog…';
  try{
    const result=await sendRuntime({type:'mfgx:downloadMetOriginal',page,tabId});
    if(tabId===activeTabId&&page===activePageUrl)status.textContent=result.ok?
      'Original download requested. Check browser Downloads for completion.':result.error||'Could not start the original download.';
  }finally{metDownloadPending=false;button.disabled=false;}
});

$('#refresh').addEventListener('click',async()=>{if(activeTabId)await sendTab(activeTabId,{type:'mfgx:rescan'});await loadPage();});
$('#clearSearch').addEventListener('click',()=>{$('#searchInput').value='';requestRender();$('#searchInput').focus();});
$('#quickFilters')?.addEventListener('click',(event)=>{
  const btn=event.target.closest('[data-quick]');if(!btn)return;
  const next=btn.dataset.quick||'all';
  if (next==='creator' && !creatorOwner())return;
  if (next!==quickMode && (next==='creator'||quickMode==='creator')) clearPageSelection();
  quickMode=next;requestRender();
});
let searchTimer=0;
$('#searchInput')?.addEventListener('input',()=>{clearTimeout(searchTimer);searchTimer=setTimeout(requestRender,55);});
for(const id of ['typeFilter','sizeFilter','dimensionFilter','minWidth','maxWidth','minHeight','maxHeight','minMB','maxMB','sameHostOnly','hideUnknown']) $("#"+id)?.addEventListener('input',requestRender);
$('#sortSelect').addEventListener('change',async()=>{requestRender();await savePreferencePatch({defaultSort:$('#sortSelect').value});if((/size/.test($('#sortSelect').value))&&settings.autoProbeSizes===false){const pg=++probeGeneration;probeAllMetadata(records,pg).catch(()=>{});}});
$('#layoutToggle').addEventListener('click',async()=>{layout=layout==='compact'?'list':'compact';$('#layoutToggle').textContent=layout==='compact'?'☷':'▦';requestRender();await savePreferencePatch({defaultLayout:layout});});

const settingsTrigger=$('#openSettings'),settingsDialog=$('#settingsDialog');
const settingsFields=$('#settingsFields'),settingsLoadStatus=$('#settingsLoadStatus'),retrySettingsLoad=$('#retrySettingsLoad');
let settingsRead=null;
settingsTrigger?.addEventListener('click',()=>{if(!settingsDialog.open)settingsDialog.showModal();});
settingsDialog?.addEventListener('close',()=>settingsTrigger.focus({preventScroll:true}));
const settingIds=['hoverTools','xButtons','integratePicviewer','preferPicviewerBar','autoProbeSizes','saveAs','folder','gifFps','gifMaxWidth','gifQuality'];
function loadSettings(){
  if(settingsRead)return settingsRead;
  settingsLoadStatus.hidden=false;
  settingsLoadStatus.textContent='Loading saved settings…';
  retrySettingsLoad.hidden=true;
  settingsRead=(async()=>{
    const r=await sendRuntime({type:'mfgx:getSettings'}).catch(()=>null);
    if(!r?.ok){
      settingsLoadStatus.textContent='Could not load saved settings.';
      retrySettingsLoad.hidden=false;
      return;
    }
    settings=r.settings||{};
    for(const id of settingIds){
      const el=$('#'+id);
      if(el.type==='checkbox')el.checked=Boolean(settings[id]);else el.value=String(settings[id]??'');
    }
    $('#sortSelect').value=settings.defaultSort||'position';
    layout=settings.defaultLayout==='compact'?'compact':'list';
    $('#layoutToggle').textContent=layout==='compact'?'☷':'▦';
    settingsFields.disabled=false;
    settingsLoadStatus.hidden=true;
  })().finally(()=>{settingsRead=null;});
  return settingsRead;
}
retrySettingsLoad?.addEventListener('click',()=>{
  $('#settingsDialog button[autofocus]')?.focus();
  loadSettings();
});
async function savePreferencePatch(patch){const r=await sendRuntime({type:'mfgx:setSettings',settings:patch});if(r?.ok)settings=r.settings||settings;return r;}
async function saveSettings() {
  if(settingsFields.disabled)return;
  const patch={};
  for(const id of settingIds){
    const el=$('#'+id);
    if(!el)continue;
    let value=el.type==='checkbox'?el.checked:el.value;
    if(id==='gifFps'||id==='gifMaxWidth')value=Number(value)||0;
    patch[id]=value;
  }
  const wasAuto=settings.autoProbeSizes!==false;
  const result=await savePreferencePatch(patch);
  if(!result?.ok)return;
  const isAuto=settings.autoProbeSizes!==false;
  if(wasAuto&&!isAuto){
    probeGeneration++;
    if(!metadataProgress.hidden){
      metadataProgress.hidden=true;
      setPill(visibleRecords.length+'/'+records.length);
    }
  } else if(!wasAuto&&isAuto) {
    const active=++probeGeneration;
    probeAllMetadata(records,active).catch(()=>{});
  }
}
for(const id of settingIds){const el=$(`#${id}`);el?.addEventListener(id==='folder'?'change':'input',()=>{clearTimeout(refreshTimer);refreshTimer=setTimeout(saveSettings,140);});}

function invalidatePage(){
  offerSingleRetry(null);
  loadGeneration++; probeGeneration++;
  pageState=null; currentPageKey=''; records=[]; recordById=new Map();
  clearPageSelection();
  reconcileRenderedCards(0);
  metadataProgress.hidden=true;
  render();
}
chrome.tabs.onActivated?.addListener(info=>{
  if(activeWindowId!=null&&info.windowId!==activeWindowId)return;
  if(info.tabId!==activeTabId)invalidatePage();
  schedulePageLoad(0);
});
chrome.tabs.onUpdated?.addListener((tabId,info)=>{
  if(tabId!==activeTabId)return;
  if(info.status==='loading'||info.url){
    invalidatePage();
    if(info.url&&info.status!=='loading')schedulePageLoad(120);
    return;
  }
  if(info.status==='complete')schedulePageLoad(40);
});
const gifResult=$('#gif-result'), gifOpen=$('#gif-result-open'), gifRetry=$('#gif-result-retry'), gifMessage=$('#gif-result-message');
let lastGifReport=null;
const gifArea=chrome.storage?.session||chrome.storage?.local;
function showGifResult(result){
  if(!gifResult)return;
  lastGifReport=result;
  const saved=result?.status==='saved'&&result.videoSize;
  gifResult.hidden=result?.status!=='failed'&&!saved;
  if(gifResult.hidden)return;
  if(saved){
    const {sourceWidth,sourceHeight,gifWidth,gifHeight,alternate}=result.videoSize;
    gifMessage.textContent=`GIF saved. ${alternate?'Alternate source':'Primary source'}: ${sourceWidth} × ${sourceHeight}. GIF: ${gifWidth} × ${gifHeight}.`;
  }else gifMessage.textContent=String(result.error||'GIF conversion did not finish.').slice(0,400);
  gifOpen.hidden=Boolean(saved)||!Number.isInteger(result.tabId);
  gifRetry.hidden=Boolean(saved)||!(result.closedRetryUntil>Date.now());
}
gifOpen?.addEventListener('click',async event=>{
  if(!event.isTrusted||gifOpen.disabled||!Number.isInteger(lastGifReport?.tabId))return;
  const previous=lastGifReport;
  gifOpen.disabled=true;
  try{
    const result=await sendRuntime({type:'mfgx:openPanelGif',jobId:previous.jobId,converterTabId:previous.tabId});
    if(lastGifReport?.jobId!==previous.jobId||result?.ok)return;
    if(result?.reconciled&&result.report?.jobId===previous.jobId){showGifResult(result.report);return;}
    gifMessage.textContent=String(result?.error||'The converter could not be reopened. Check Downloads before retrying.').slice(0,400);
  }catch{
    if(lastGifReport?.jobId===previous.jobId)gifMessage.textContent='The converter could not be reopened. Check Downloads before retrying.';
  }finally{gifOpen.disabled=false;}
});
gifRetry?.addEventListener('click',async event=>{
  if(!event.isTrusted||gifRetry.disabled||!(lastGifReport?.closedRetryUntil>Date.now()))return;
  const previous=lastGifReport;
  gifRetry.disabled=true;
  try{
    const outcome=await sendRuntime({type:'mfgx:retryClosedGif',jobId:previous.jobId});
    if(!outcome?.ok)throw Error(outcome?.error||'The converter could not reopen. You can retry.');
    setPill('GIF RETRY STARTED');
  }catch(error){
    if(lastGifReport?.jobId===previous.jobId){showGifResult(previous);gifMessage.textContent=String(error.message).slice(0,400);}
  }finally{gifRetry.disabled=false;}
});
$('#gif-result-dismiss')?.addEventListener('click',async()=>{
  showGifResult(null);
  await gifArea?.remove(['mfgxGifLast','mfgxGifClosedRetry']).catch(()=>{});
});
chrome.storage?.onChanged?.addListener((changes,scope)=>{
  if(scope==='session'&&changes.mfgxDownloadBatchLast)showDownloadReceipt(changes.mfgxDownloadBatchLast.newValue);
  if(scope===(chrome.storage.session?'session':'local')&&changes.mfgxGifLast){
    showGifResult(changes.mfgxGifLast.newValue);
  }
});
gifArea?.get('mfgxGifLast').then(data=>showGifResult(data.mfgxGifLast)).catch(()=>{});
chrome.runtime.onMessage.addListener((message)=>{
  if(message?.type==='mfgx:gifProgress'){setPill(`GIF ${Math.round(message.progress||0)}%`);}
  if(message?.type==='mfgx:gifDone'){setPill(message.ok?'GIF SAVED':message.cancelled?'GIF CANCELED':'GIF ERROR',message.ok?'success':message.cancelled?'':'error');}
  if(message?.type==='mfgx:zipProgress'){setPill(`ZIP ${Math.round(message.progress||0)}%`);}
  if(message?.type==='mfgx:zipDone'){setPill(message.ok?'ZIP SAVED':'ZIP ERROR',message.ok?'success':'error');setTimeout(()=>setPill(`${visibleRecords.length}/${records.length}`),1800);}
});

if(receiptSection)sendRuntime({type:'mfgx:downloadReceipt'}).then(r=>{
  if(r?.ok&&!startingDownloadBatch)showDownloadReceipt(r.receipt);
}).catch(()=>{});
(async()=>{await loadSettings();await loadPage();})();
