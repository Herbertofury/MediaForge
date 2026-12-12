import {openSourceDraft,exportSourceDraft,draftDiagnosticOffset,DRAFT_LIMIT} from './src/workshop/source-editor.mjs';
import {listFollows,rememberRevision,removeFollow,compareFollow} from './src/workshop/catalog-follows.mjs';
import {catalogGroups} from './src/workshop/catalog-groups.mjs';
import {knownPresetTarget,MAX_PRESET_BYTES} from './src/workshop/search-preset-preview.mjs';
import {createOperationTiming} from './src/workshop/operation-timing.mjs';
import {ACCENT_KEY,DEFAULT_ACCENT,checkedAccent} from './src/workshop/appearance.mjs';
import {runOneShotWorker} from './src/workshop/worker-budget.mjs';
import {MAX_LIBRARY_BACKUP_BYTES, MAX_BACKUP_COPIES, parseBackupInventory, compareBackupInventory, restoreInactiveBackup, fingerprintLocalBytes, listLocalCopies, viewLocalCopies, MAX_COPIES, MAX_LIBRARY_BYTES, previewLibraryFile, readLocalCopy, localOriginalIssue, removeReviewedLocalCopy, undoLocalRemoval, saveLocalCopy} from './src/workshop/local-library.mjs';
import { compareUserscriptMetadata, extractUserscriptHeader, inspectUserscriptMetadata, MAX_USERSCRIPT_LENGTH } from './src/workshop/script-metadata.js';

import { VIEW_SETTINGS_KEY, MAX_VIEW_PROFILE_BYTES, viewSettings, encodeViewProfile, readViewProfile } from './src/workshop/view-profile.mjs';
const appearance=document.getElementById('workshop-accent-form');
const accentValue=document.getElementById('workshop-accent-value');
const accentStatus=document.getElementById('workshop-accent-status');
function paintAccent(color){
  if(color===DEFAULT_ACCENT)document.documentElement.style.removeProperty('--user-accent');
  else document.documentElement.style.setProperty('--user-accent',color);
}
try { const saved=localStorage.getItem(ACCENT_KEY);if(saved!==null)paintAccent(checkedAccent(saved)); }
catch { /* Retain the readable default for invalid or inaccessible storage. */ }
function syncAccentField(){
  accentValue.value=document.documentElement.style.getPropertyValue('--user-accent')||DEFAULT_ACCENT;
}
syncAccentField();
function saveAccent(value){
  let color;
  try {color=checkedAccent(value);}catch(error){accentStatus.textContent=error.message;return;}
  try {
    if(color===DEFAULT_ACCENT)localStorage.removeItem(ACCENT_KEY);
    else localStorage.setItem(ACCENT_KEY,color);
  }catch {
    accentStatus.textContent='Accent could not be saved. The previous color stayed in place.';
    return;
  }
  paintAccent(color);syncAccentField();
  accentStatus.textContent=color===DEFAULT_ACCENT?'Default accent restored.':'Accent saved on this device.';
}
appearance.addEventListener('submit',event=>{event.preventDefault();saveAccent(accentValue.value.trim());});
appearance.addEventListener('input',()=>{accentStatus.textContent='';});
document.getElementById('workshop-accent-reset').addEventListener('click',()=>saveAccent(DEFAULT_ACCENT));
window.addEventListener('storage',event=>{
  if(event.key!==ACCENT_KEY)return;
  try {
    paintAccent(event.newValue===null?DEFAULT_ACCENT:checkedAccent(event.newValue));
    if(accentValue!==document.activeElement)syncAccentField();
  }catch {}
});
const recoveredLibraryCopy='Missing original recovered from the selected bytes. Nothing was installed or run.';
const conflictedLibraryCopy='The saved copy does not match these bytes. Nothing was overwritten. Check saved originals.';
const modeKey = 'mediaforge.workshop.layout.v1';
const search = document.getElementById('catalog-search');
import { entries, findEntries } from './src/workshop/source-catalog.mjs';
const empty = document.getElementById('empty-state');
const catalog = document.querySelector('.catalog');
const category = document.getElementById('catalog-category');
const count = document.getElementById('result-count');
const layouts = Array.from(document.querySelectorAll('input[name="layout"]'));
const selectionQuery=document.getElementById('selection-query');
const selectionLinks=document.getElementById('selection-search-links');
const selectionStatus=document.getElementById('selection-search-status');
const selectionRead=document.getElementById('read-search-selection');
const rawTab=new URL(location.href).searchParams.get('sourceTab');
const selectionTab=rawTab && /^\d{1,10}$/.test(rawTab) && Number(rawTab)<=2147483647 ? Number(rawTab) : null;
let selectionGeneration=0;
const searchChoices=[
  ['selection-duckduckgo','https://duckduckgo.com/','q'],
  ['selection-wikipedia','https://en.wikipedia.org/wiki/Special:Search','search'],
];
function renderSelectionSearch() {
  const query=selectionQuery.value.trim();
  const ready=query.length>0 && query.length<=240;
  selectionLinks.hidden=!ready;
  for (const [id,base,key] of searchChoices) {
    const link=document.getElementById(id);
    if (!ready) { link.removeAttribute('href'); continue; }
    const url=new URL(base); url.searchParams.set(key,query); link.href=url.href;
  }
}
selectionQuery.addEventListener('input',()=>{
  selectionGeneration++;
  selectionStatus.textContent='';
  renderSelectionSearch();
});
selectionRead.hidden=selectionTab===null;
selectionRead.addEventListener('click',async()=>{
  if (selectionTab===null) return;
  const own=++selectionGeneration;
  selectionRead.disabled=true;
  selectionStatus.textContent='Reading the selected text from the source tab…';
  try {
    const response=await chrome.tabs.sendMessage(selectionTab,{type:'mfgx:reviewedSearchSelection'},{frameId:0});
    if (own!==selectionGeneration) return;
    if (response?.ok!==true || typeof response.text!=='string' || response.text.length>240 ||
        !response.text.trim() || typeof response.hostname!=='string' || response.hostname.length>255) {
      selectionStatus.textContent={
        'editable':'Text in form fields and editors stays on the page. You can enter search words yourself.',
        'too-long':'Select no more than 240 characters. Your search words were kept.',
        'empty':'No page text is selected. Your search words were kept.',
      }[response?.reason] || 'The source tab is unavailable. You can enter search words yourself.';
      return;
    }
    selectionQuery.value=response.text;
    clearPresetChoice();
    renderSelectionSearch();
    selectionStatus.textContent='From '+response.hostname+'. Nothing was sent. Review the words before opening a search.';
    selectionQuery.focus();
  } catch {
    if (own===selectionGeneration) selectionStatus.textContent='The source tab is unavailable. You can enter search words yourself.';
  } finally { selectionRead.disabled=false; }
});
const iconPaths = {
  Images: 'M5 4h22v24H5zM7 24l6-7 5 4 4-4 4 5M22 10a2 2 0 1 0 0 .01',
  Browsing: 'M7 4h14l4 4v19H7zM11 11h8m-8 5h8m-8 5h5M22 18h7m-3-3 3 3-3 3',
  Downloads: 'M16 4v15m-6-5 6 6 6-6M6 21v7h20v-7'
};
const template = document.getElementById('listing-template');
const cards = new Map(entries.map(entry => {
  const card = template.content.firstElementChild.cloneNode(true);
  card.id = entry.id + '-card';
  const title = card.querySelector('h3');
  title.id = entry.id + '-title';
  card.setAttribute('aria-labelledby', title.id);
  title.textContent = entry.name;
  card.querySelector('.listing-art path').setAttribute('d', iconPaths[entry.category]);
  card.querySelector('.listing-art').dataset.category = entry.category;
  card.querySelector('.listing-kind').textContent = entry.category + ' / Upstream';
  card.querySelector('.byline').textContent = entry.author;
  card.querySelector('.listing-copy').textContent = entry.description;
  card.querySelector('.source-version').textContent = entry.version;
  card.querySelector('.source-license').textContent = entry.license;
  card.querySelector('.source-compatibility').textContent = entry.compatibility;
  card.querySelector('.pin-link').href = entry.source;
  const extra = card.querySelector('.source-link');
  if (entry.extra) {
    extra.href = entry.extra;
    if (entry.extra.startsWith('#')) {
      extra.textContent = ({'#selection-search':'Search selected text','#chapter-export':'Save selected chapters','#rules':'Review a local rule collection'})[entry.extra];
      extra.addEventListener('click', () => { document.getElementById(entry.extra.slice(1)).open = true; });
    } else {
      extra.textContent = 'Original project documentation';
      extra.target = '_blank';
      extra.rel = 'noopener noreferrer';
    }
  } else extra.remove();
  return [entry.id, card];
}));
catalog.append(...cards.values());

function renderCatalog() {
  const matches = new Set(findEntries(search.value, category.value).map(entry => entry.id));
  count.textContent = matches.size ? matches.size + (matches.size === 1 ? ' local listing' : ' local listings') : '0 matching listings';
  for (const [id, card] of cards) card.hidden = !matches.has(id);
  empty.hidden = matches.size > 0;
}
renderCatalog();
category.addEventListener('change', renderCatalog);

function setLayout(value) {
  const layout = value === 'list' ? 'list' : 'gallery';
  catalog.dataset.layout = layout;
  for (const option of layouts) option.checked = option.value === layout;
}

try {
  setLayout(localStorage.getItem(modeKey));
} catch {
  setLayout('gallery');
}

for (const option of layouts) option.addEventListener('change', () => {
  setLayout(option.value);
  storeButtonView();
});
const density=document.getElementById('catalog-compact');
const densityKey='mediaforge.workshop.catalog-compact.v1';
const discover=document.getElementById('discover');
function setDensity(compact){
  density.checked=compact;
  discover.classList.toggle('compact-catalog',compact);
}
try {setDensity(localStorage.getItem(densityKey)==='1');}catch {setDensity(false);}
density.addEventListener('change',()=>{
  setDensity(density.checked);
  storeButtonView();
});
search.addEventListener('input', renderCatalog);
document.getElementById('reset-search').addEventListener('click', () => {
  search.value = '';
  category.value = 'all';
  renderCatalog();
  search.focus();
});
const shortcutOption = document.getElementById('catalog-shortcut-enabled');
const shortcutKey = document.getElementById('catalog-shortcut-key');
const shortcutStorageKey = 'mediaforge.workshop.catalog-shortcut.v1';
function setCatalogShortcut(enabled) {
  shortcutOption.checked = enabled;
  shortcutKey.hidden = !enabled;
  if (enabled) search.setAttribute('aria-keyshortcuts', '/');
  else search.removeAttribute('aria-keyshortcuts');
}
try { setCatalogShortcut(localStorage.getItem(shortcutStorageKey) !== 'off'); }
catch { setCatalogShortcut(true); }
shortcutOption.addEventListener('change', () => {
  setCatalogShortcut(shortcutOption.checked);
  storeButtonView();
});
function currentView(){
  return {layout:catalog.dataset.layout,compact:density.checked,catalogShortcut:shortcutOption.checked};
}
function displayView(view){
  setLayout(view.layout);setDensity(view.compact);setCatalogShortcut(view.catalogShortcut);
}
function storeButtonView(){
  try {localStorage.setItem(VIEW_SETTINGS_KEY,JSON.stringify(currentView()));}catch { /* applies until reload */ }
}
const viewPanel=document.getElementById('view-profile');
const viewInput=document.getElementById('view-profile-file');
const applyView=document.getElementById('view-profile-apply');
const saveView=document.getElementById('view-profile-save');
const viewStatus=document.getElementById('view-profile-status');
let reviewedView=null,viewReview=0,viewSaving=false;
try {
  const saved=localStorage.getItem(VIEW_SETTINGS_KEY);
  if(saved!==null)displayView(viewSettings(JSON.parse(saved)));
}catch {
  viewStatus.textContent='Saved view settings could not be read. Choose a layout to replace them.';
}
window.addEventListener('storage',event=>{
  if(event.key!==VIEW_SETTINGS_KEY||event.newValue===null)return;
  try {displayView(viewSettings(JSON.parse(event.newValue)));}catch {}
});
function clearViewReview(){
  viewReview++;reviewedView=null;applyView.hidden=true;
}
viewInput.addEventListener('change',async()=>{
  clearViewReview();
  viewStatus.textContent='';
  const file=viewInput.files[0],revision=viewReview;
  if(!file)return;
  if(!file.size||file.size>MAX_VIEW_PROFILE_BYTES){
    viewStatus.textContent='Choose a Workshop view profile no larger than 4 KiB.';
    return;
  }
  try {
    const view=readViewProfile(await file.arrayBuffer());
    if(revision!==viewReview)return;
    reviewedView=view;
    viewStatus.textContent='Review: '+(view.layout==='list'?'List':'Gallery')+', '+(view.compact?'compact':'comfortable')+
      ', shortcut '+(view.catalogShortcut?'on':'off')+'. Nothing has changed.';
    applyView.hidden=false;
  }catch(error){
    if(revision===viewReview)viewStatus.textContent=String(error?.message||'Profile could not be read.').slice(0,160);
  }
});
viewPanel.addEventListener('toggle',()=>{
  if(!viewPanel.open){
    clearViewReview();viewInput.value='';
  }
});
applyView.addEventListener('click',()=>{
  if(!reviewedView)return;
  try {
    localStorage.setItem(VIEW_SETTINGS_KEY,JSON.stringify(reviewedView));
  }catch {
    viewStatus.textContent='View settings could not be saved. Nothing changed; you can retry.';
    return;
  }
  displayView(reviewedView);
  clearViewReview();viewInput.value='';viewStatus.textContent='View settings applied. Scripts and permissions were not changed.';
  viewInput.focus();
});
saveView.addEventListener('click',async()=>{
  if(viewSaving)return;
  viewSaving=true;saveView.disabled=true;
  try {
    await saveLocalBlob(new Blob([encodeViewProfile(currentView())],{type:'application/json'}),
      'mediaforge-workshop-view.json','View settings');
    viewStatus.textContent='View settings saved.';
  }catch(error){
    viewStatus.textContent=String(error?.message||'View settings could not be saved.').slice(0,160);
  }finally {viewSaving=false;saveView.disabled=false;}
});
for (const link of document.querySelectorAll('nav [data-jump-panel]')) {
  link.addEventListener('click', event => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const pane = document.getElementById(link.hash.slice(1));
    if (!(pane instanceof HTMLDetailsElement)) return;
    event.preventDefault();
    pane.open = true;
    if (location.hash !== link.hash) history.pushState(null, '', link.hash);
    pane.querySelector(':scope > summary')?.focus({preventScroll: true});
    pane.scrollIntoView({block: 'start'});
  });
}
document.addEventListener('keydown', event => {
  if (!shortcutOption.checked) return;
  if (event.defaultPrevented || event.repeat || event.isComposing || event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  if (event.target instanceof Element && (event.target.closest('input,textarea,select') || event.target.isContentEditable)) return;
  event.preventDefault();
  search.focus();
});

const script = document.getElementById('script-text');
const result = document.getElementById('inspection-result');
const fieldsList = document.getElementById('inspected-fields');
const warningsList = document.getElementById('inspected-warnings');
const status = document.getElementById('inspection-state');
const messages = {
  ok: 'Metadata found. Review the declarations below.',
  missing: 'No userscript metadata header found. Include the // ==UserScript== lines.',
  malformed: 'The metadata header is incomplete or malformed. Check its opening and closing markers.',
  'too-large': 'That input exceeds the local inspection limit. Paste just the metadata header.'
};

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
function clearResult() {
  status.textContent = '';
  fieldsList.replaceChildren();
  warningsList.replaceChildren();
  result.hidden = true;
  warningsList.hidden = true;
}
script.addEventListener('input', clearResult);
script.addEventListener('paste', event => {
  if (!event.clipboardData) return;
  const pasted = event.clipboardData.getData('text/plain');
  const replaced = script.selectionEnd - script.selectionStart;
  if (script.value.length - replaced + pasted.length <= MAX_USERSCRIPT_LENGTH) return;
  event.preventDefault();
  clearResult();
  status.textContent = messages['too-large'];
});
document.getElementById('clear-script').addEventListener('click', () => {
  script.value = '';
  clearResult();
  script.focus();
});
document.getElementById('inspect-form').addEventListener('submit', event => {
  event.preventDefault();
  clearResult();
  if (!script.value) {
    status.textContent = 'Paste a userscript header first.';
    script.focus();
    return;
  }
  if (script.value.length > MAX_USERSCRIPT_LENGTH) {
    status.textContent = messages['too-large'];
    status.focus();
    return;
  }
  const complete = measured('metadata');
  const report = inspectUserscriptMetadata(script.value);
  complete(report.status === 'ok' ? 'complete' : 'refused');
  status.textContent = messages[report.status] || 'The metadata could not be inspected.';
  for (const [key, values] of Object.entries(report.fields || {})) {
    const dt = element('dt', '@' + key);
    const dd = document.createElement('dd');
    if (values.length === 1) dd.textContent = values[0] || 'Flag present';
    else {
      const list = document.createElement('ul');
      for (const value of values) list.append(element('li', value || 'Flag present'));
      dd.append(list);
    }
    fieldsList.append(dt, dd);
  }
  const warnings = [...(report.warnings || [])];
  if (report.unknown?.length) warnings.push('Unrecognized directives: ' + report.unknown.map(key => '@' + key).join(', '));
  for (const warning of warnings) warningsList.append(element('li', warning));
  warningsList.hidden = warnings.length === 0;
  result.hidden = !fieldsList.childElementCount && !warnings.length;
  status.focus();
});
import { MAX_RULE_FILE_BYTES } from './src/workshop/pagetual-rule-review.mjs';


const presets=document.getElementById('preset-form');
const presetFile=document.getElementById('preset-file');
const presetReview=document.getElementById('preset-review');
const presetCancel=document.getElementById('preset-cancel');
const presetStatus=document.getElementById('preset-status');
const presetResults=document.getElementById('preset-results');
const presetRows=document.getElementById('preset-rows');
const presetPage=document.getElementById('preset-page');
const presetPrev=document.getElementById('preset-prev');
const presetConfirm=document.getElementById('preset-confirm');
const presetDestination=document.getElementById('preset-destination');
const presetOpen=document.getElementById('preset-open');
let presetChoice=null;
function clearPresetChoice(restoreFocus=false){
  if(restoreFocus && presetChoice?.trigger?.isConnected) presetChoice.trigger.focus();
  presetChoice=null;
  presetDestination.textContent='';
  presetConfirm.hidden=true;
}
document.getElementById('preset-dismiss').addEventListener('click',()=>clearPresetChoice(true));
selectionQuery.addEventListener('input',()=>clearPresetChoice());
presetOpen.addEventListener('click',()=>{
  if(!presetChoice || presetChoice.query!==selectionQuery.value.trim()) {
    clearPresetChoice(true);
    return;
  }
  const target=knownPresetTarget(presetChoice.provider,presetChoice.query);
  clearPresetChoice(true);
  if(target) window.open(target,'_blank','noopener,noreferrer');
});

const presetNext=document.getElementById('preset-next');
const presetLabels={keyword:'Keyword shape',bookmark:'Bookmark shape',advanced:'Advanced / unsupported',invalid:'Invalid'};
const PRESET_PAGE_SIZE=24;
let presetJob, previewRows=[], presetOffset=0;
function resetPresetReview(){
  presetJob?.cancel();
  presetJob=undefined;
  presetReview.disabled=false;
  presetCancel.hidden=true;
  presetResults.hidden=true;
  clearPresetChoice();
  presetRows.replaceChildren();
  presetStatus.textContent='';
  previewRows=[];
  presetOffset=0;
}
function renderPresetReview(){
  clearPresetChoice();
  const visible=previewRows.slice(presetOffset,presetOffset+PRESET_PAGE_SIZE);
  presetRows.replaceChildren(...visible.map(row=>{
    const item=element('li');
    item.value=row.index;
    item.append(element('strong',row.name),document.createTextNode(' · '+row.group+' · '+presetLabels[row.state]+(row.host?' · '+row.host:'')));
    if(row.provider){
      const trigger=element('button','Review search on '+row.host);
      trigger.type='button'; trigger.className='button button-quiet';
      trigger.addEventListener('click',()=>{
        const query=selectionQuery.value.trim();
        const target=knownPresetTarget(row.provider,query);
        if(!target) {
          presetStatus.textContent='Enter search words above before reviewing a preset.';
          selectionQuery.focus();
          return;
        }
        const destination=new URL(target);
        presetChoice={provider:row.provider,query,trigger};
        presetDestination.textContent='Send “'+query+'” to '+destination.hostname+destination.pathname+'?';
        presetConfirm.hidden=false;
        presetDestination.focus();
      });
      item.append(document.createTextNode(' '),trigger);
    }
    return item;
  }));
  presetPage.textContent=visible.length?(presetOffset+1)+'–'+(presetOffset+visible.length)+' of '+previewRows.length:'No entries';
  presetPrev.disabled=presetOffset===0;
  presetNext.disabled=presetOffset+visible.length>=previewRows.length;
}
presetFile.addEventListener('change',resetPresetReview);
presetCancel.addEventListener('click',()=>{
  if(!presetJob)return;
  resetPresetReview();
  presetStatus.textContent='Collection preview canceled. You can retry the same file.';
  presetReview.focus();
});
document.getElementById('preset-preview').addEventListener('toggle',event=>{
  if(presetJob&&!event.currentTarget.open)resetPresetReview();
});
window.addEventListener('pagehide',()=>{if(presetJob)resetPresetReview();});
presetPrev.addEventListener('click',()=>{presetOffset=Math.max(0,presetOffset-PRESET_PAGE_SIZE); renderPresetReview();});
presetNext.addEventListener('click',()=>{presetOffset+=PRESET_PAGE_SIZE; renderPresetReview();});
presets.addEventListener('submit',async event=>{
  event.preventDefault();
  if(presetJob)return;
  resetPresetReview();
  const file=presetFile.files[0];
  if (!file || file.size>MAX_PRESET_BYTES) {
    presetStatus.textContent='Choose one JSON collection of 512 KiB or less.';
    presetStatus.focus();
    return;
  }
  presetStatus.textContent='Checking the collection locally.';
  try {
    const worker=new Worker(new URL('./src/workshop/search-preset-preview-worker.mjs',import.meta.url),{type:'module'});
    const job=presetJob=runOneShotWorker(worker,file,5000);
    presetReview.disabled=true;
    presetCancel.hidden=false;
    presetCancel.focus();
    const outcome=await job.result;
    if(presetJob!==job)return;
    resetPresetReview();
    const report=outcome.state==='message'?outcome.data:null;
    if(report?.status==='reviewed'){
      previewRows=report.rows;
      presetStatus.textContent=Object.entries(report.counts).map(([state,count])=>presetLabels[state]+': '+count).join(' · ');
      renderPresetReview();
      presetResults.hidden=false;
    } else {
      presetStatus.textContent={
        'invalid-json':'This file is not valid UTF-8 JSON.',
        'expected-groups':'Expected a SearchJumper collection with grouped sites.',
        'too-many':'Preview up to 128 groups and 1,200 entries per collection.',
        'too-large':'Choose one JSON collection of 512 KiB or less.',
      }[report?.status]||(outcome.state==='deadline'?'The collection preview took too long. You can retry the same file.':
        'This browser could not finish the local preview. You can retry the same file.');
    }
    presetStatus.focus();
  } catch {
    resetPresetReview();
    presetStatus.textContent='This browser could not finish the local preview.';
    presetStatus.focus();
  }
});

const ruleForm = document.getElementById('rule-form');
const ruleFile = document.getElementById('rule-file');
const runRuleReview = document.getElementById('run-rule-review');
const cancelRuleReview = document.getElementById('cancel-rule-review');
const ruleFilter = document.getElementById('rule-filter');
const ruleStatus = document.getElementById('rule-status');
const ruleView = document.getElementById('rule-results');
const ruleRows = document.getElementById('rule-rows');
const rulePage = document.getElementById('rule-page');
const rulePrev = document.getElementById('rule-prev');
const ruleNext = document.getElementById('rule-next');
const RULE_PAGE_SIZE = 24;
const ruleLabels = {candidate:'Data shape only',original:'Declares script hooks',review:'Needs review',invalid:'Invalid shape'};
const ruleErrors = {
  'too-large':'Choose a JSON file of 512 KiB or less.',
  'invalid-json':'This file is not valid JSON.',
  'duplicate-fields':'This file repeats a JSON field. No rule was staged.',
  'too-deep':'This file nests too many JSON sections. No rule was staged.',
  'expected-list':'Expected a JSON list of rule records.',
  'too-many':'Review up to 1,000 rules at a time.',
  'review-failed':'This browser could not complete the private review.'
};
let ruleMeasurement, ruleWorker, ruleTimer, ruleVersion = 0, currentRuleReport, ruleOffset = 0;

function setRuleReviewBusy(busy) {
  runRuleReview.disabled = busy;
  cancelRuleReview.hidden = !busy;
}
function resetRuleReview() {
  if(nextRuleExample!==null){
    nextRuleExample=null;
    nextSelector.value='';
    clearNextPage();
    nextStatus.textContent='The rule collection changed. No example selector is staged.';
  }
  ruleVersion++;
  ruleMeasurement?.('canceled');
  ruleMeasurement=undefined;
  ruleWorker?.terminate();
  clearTimeout(ruleTimer);
  ruleWorker = currentRuleReport = undefined;
  setRuleReviewBusy(false);
  ruleOffset = 0;
  ruleRows.replaceChildren();
  ruleFilter.value = 'all';
  ruleView.hidden = true;
  ruleStatus.textContent = '';
}
function drawRuleResults() {
  if (!currentRuleReport) return;
  const selection = ruleFilter.value;
  const rows = selection === 'all' ? currentRuleReport.rows : currentRuleReport.rows.filter(row => row.state === selection);
  const visible = rows.slice(ruleOffset, ruleOffset+RULE_PAGE_SIZE);
  ruleRows.replaceChildren(...visible.map(row => {
    const extras = row.fields?.length ? ': '+row.fields.join(', ') : '';
    const item = element('li',(row.name || 'Unnamed rule '+(row.index+1))+' — '+ruleLabels[row.state]+extras);
    item.value = row.index+1;
    if(selectionTab!==null&&row.nextLinkExample){
      const use=element('button','Use example selector');
      use.type='button';use.className='button button-quiet';
      use.setAttribute('aria-label','Use example selector for '+row.name);
      use.addEventListener('click',()=>stageNextLinkExample(row.nextLinkExample));
      item.append(document.createTextNode(' '),use);
    }
    return item;
  }));
  rulePage.textContent = rows.length ? (ruleOffset+1)+'–'+(ruleOffset+visible.length)+' of '+rows.length : 'No matching rules';
  rulePrev.disabled = ruleOffset === 0;
  ruleNext.disabled = ruleOffset+visible.length >= rows.length;
}
ruleFile.addEventListener('change',resetRuleReview);
cancelRuleReview.addEventListener('click',() => {
  if (!ruleMeasurement) return;
  resetRuleReview();
  ruleStatus.textContent = 'Review canceled. You can retry the same file.';
  runRuleReview.focus();
});
ruleFilter.addEventListener('change',() => {ruleOffset=0;drawRuleResults();});
rulePrev.addEventListener('click',() => {ruleOffset=Math.max(0,ruleOffset-RULE_PAGE_SIZE);drawRuleResults();});
ruleNext.addEventListener('click',() => {ruleOffset+=RULE_PAGE_SIZE;drawRuleResults();});
ruleForm.addEventListener('submit',event => {
  event.preventDefault();
  if (ruleMeasurement) return;
  resetRuleReview();
  const file = ruleFile.files[0], version = ruleVersion;
  if (!file || file.size > MAX_RULE_FILE_BYTES) {
    ruleStatus.textContent = ruleErrors['too-large'];
    return;
  }
  const complete = ruleMeasurement = measured('rules');
  ruleStatus.textContent = 'Reviewing locally.';
  setRuleReviewBusy(true);
  cancelRuleReview.focus();
  function finish(report, workerMs) {
    if (version !== ruleVersion || ruleMeasurement!==complete) return;
    ruleMeasurement=undefined;
    complete(report.status === 'reviewed' ? 'complete' : 'refused',workerMs);
    ruleWorker?.terminate();
    clearTimeout(ruleTimer);
    ruleWorker = undefined;
    setRuleReviewBusy(false);
    if (report.status !== 'reviewed') {
      ruleStatus.textContent = ruleErrors[report.status] || ruleErrors['review-failed'];
    } else {
      currentRuleReport = report;
      ruleStatus.textContent = Object.entries(report.counts).map(([key,count]) => ruleLabels[key]+': '+count).join(' · ');
      drawRuleResults();
      ruleView.hidden = false;
    }
    ruleStatus.focus();
  }
  try {
    // Send an immutable File handle; reading and decoding happen in the worker.
    ruleWorker = new Worker(new URL('./src/workshop/pagetual-review-worker.mjs',import.meta.url),{type:'module'});
    ruleWorker.addEventListener('message', ({data}) => finish(data.report,data.elapsedMs), {once:true});
    ruleWorker.addEventListener('error', () => finish({status:'review-failed'}), {once:true});
    ruleTimer = setTimeout(() => finish({status:'review-failed'}),5000);
    ruleWorker.postMessage(file);
  } catch {
    finish({status:'review-failed'});
  }
});

const compareForm = document.getElementById('compare-form');
const compareStatus = document.getElementById('compare-status');
const compareResult = document.getElementById('compare-result');
const currentText = document.getElementById('current-script');
const proposedText = document.getElementById('proposed-script');
const comparisonPage = document.getElementById('compare-page-url');
const proposedFile = document.getElementById('proposed-file');
let comparisonGeneration = 0;
const comparisonFiles = new Map();
function clearComparison() { comparisonGeneration++; compareResult.replaceChildren(); compareStatus.textContent = ''; }
comparisonPage.addEventListener('input',clearComparison);
for (const input of [currentText, proposedText]) {
  input.addEventListener('input', () => {
    comparisonFiles.delete(input);
    clearComparison();
  });
  input.addEventListener('paste', event => {
    if (!event.clipboardData) return;
    if (input.value.length - (input.selectionEnd-input.selectionStart) + event.clipboardData.getData('text/plain').length <= MAX_USERSCRIPT_LENGTH) return;
    event.preventDefault();
    clearComparison();
    compareStatus.textContent = messages['too-large'];
  });
}
compareForm.addEventListener('reset', () => { comparisonFiles.clear(); clearComparison(); });
proposedFile.addEventListener('change', async () => {
  const file = proposedFile.files[0];
  if (!file) return;
  proposedFile.value = '';
  // A replacement attempt may leave useful editable header text, but it
  // must immediately retire the previous file's review/save authority.
  comparisonFiles.delete(proposedText);
  clearComparison();
  const generation = comparisonGeneration;
  if (!file.size || file.size > MAX_LIBRARY_BYTES) {
    compareStatus.textContent = 'Choose a proposed userscript file between 1 byte and 256 KiB. Previous text was kept; no proposed file is attached.';
    return;
  }
  compareStatus.textContent = 'Reading the proposed file locally.';
  try {
    const bytes = await file.arrayBuffer();
    if (generation !== comparisonGeneration) return;
    if (bytes.byteLength !== file.size) throw Error('Incomplete file');
    const header = extractUserscriptHeader(new TextDecoder('utf-8', {fatal:true}).decode(bytes));
    if (!header) throw Error('Invalid header');
    const fingerprint = await fingerprintLocalBytes(bytes);
    if (generation !== comparisonGeneration) return;
    proposedText.value = header;
    // Textarea values normalize CRLF. Compare against the displayed value,
    // but hash the original bytes (including BOM and original newlines).
    comparisonFiles.set(proposedText, {header:proposedText.value,source:file,...fingerprint});
    compareStatus.textContent = 'Proposed header loaded. No script was saved or run.';
  } catch {
    if (generation === comparisonGeneration) {
      compareStatus.textContent = 'Choose a complete UTF-8 file with a valid userscript header. Previous text was kept; no proposed file is attached.';
    }
  }
});
compareForm.addEventListener('submit', event => {
  event.preventDefault();
  clearComparison();
  const complete = measured('compare');
  const reviewUrl=comparisonPage.value.trim()||null;
  const report = compareUserscriptMetadata(currentText.value, proposedText.value,reviewUrl);
  complete(report.status === 'compared' ? 'complete' : 'refused');
  if (report.status !== 'compared') {
    const input = report.side === 'current' ? currentText : proposedText;
    compareStatus.textContent = (report.side === 'current' ? 'Current header: ' : 'Proposed header: ') + messages[report.reason];
    input.focus();
    return;
  }
  const sensitive = report.changes.filter(change => change.review).length;
  const reviewedFiles = [currentText, proposedText].map(input => {
    const file = comparisonFiles.get(input);
    return file?.header === input.value ? file : null;
  });
  const [currentFile, proposedCopy] = reviewedFiles;
  compareStatus.textContent = report.changes.length ?
    report.changes.length + (report.changes.length === 1 ? ' changed directive. ' : ' changed directives. ') + sensitive + ' to review first.' :
    'No declaration changes found. Script code is not compared.';
  if (currentFile && proposedCopy) {
    const same = currentFile.id === proposedCopy.id && currentFile.size === proposedCopy.size;
    const evidence = element('div','');
    evidence.className = 'compare-file-evidence';
    evidence.append(element('strong',same ? 'Files are byte-identical.' : 'File bytes changed.'));
    evidence.append(element('p',same ?
      'The selected files have the same size and SHA-256. This does not verify trust or grant permissions.' :
      'The hashes or sizes differ. Code, comments, encoding, or line endings may have changed. Review the source before updating.'));
    const details = element('details','');
    details.append(element('summary','Show file fingerprints'));
    const fingerprints = element('dl','');
    for (const [label,file] of [['Current saved copy',currentFile],['Proposed file',proposedCopy]]) {
      const value = element('dd','');
      value.append(element('code',file.id),document.createTextNode(' · '+file.size.toLocaleString()+' bytes'));
      fingerprints.append(element('dt',label+' (SHA-256)'),value);
    }
    details.append(fingerprints);
    evidence.append(details);
    if (!same && !report.identityChanged && proposedCopy.source) {
      evidence.append(keepReviewedCopyButton(currentFile,proposedCopy));
    }
    compareResult.append(evidence);
  }
  if (report.identityChanged) compareResult.append(element('p','The name or namespace changed. Check that this is the intended script.'));
  const shared=Object.entries(report.sharedDeclarations??{}).filter(([,count])=>count>0);
  if(shared.length){
    const note=element('div','');
    note.className='compare-file-evidence';
    note.append(element('strong','Different scripts share exact declarations'));
    note.append(element('p',shared.map(([key,count])=>count+' shared @'+key).join(' · ')+'.'));
    note.append(element('p','Matching text is a review clue, not a conflict or duplicate request. Exclusions, timing and actual behavior are not evaluated.'));
    compareResult.append(note);
  }
  if(report.requireFragmentReview){
    const {count,rows}=report.requireFragmentReview;
    const review=element('div','');
    review.className='compare-file-evidence';
    review.append(element('strong','Shared dependency addresses use different fragments'));
    review.append(element('p',String(count)+' exact '+(count===1?'address':'addresses')+
      ' across these headers. Compare the declared integrity information before trusting either version. No dependency was fetched.'));
    const order=element('ol','');
    const checksumNotes={
      'same-sha256':'Same declared SHA-256 checksum, written differently.',
      'different-sha256':'Different declared SHA-256 checksums. One file cannot match both.',
      'proposed-no-fragment':'Proposed declaration has no integrity fragment.',
      'current-no-fragment':'Current declaration has no integrity fragment.',
    };
    for(const row of rows){
      const item=element('li','Current @require '+row.current+' / Proposed @require '+row.proposed);
      if(checksumNotes[row.checksum])item.append(element('p',checksumNotes[row.checksum]));
      order.append(item);
    }
    if(count>rows.length)review.append(element('p','First '+rows.length+' address pairs shown.'));
    review.append(order);
    compareResult.append(review);
  }
  if(report.pageReview){
    const review=element('div','');
    review.className='compare-file-evidence';
    review.append(element('strong','Local page scope preview'));
    if(report.pageReview.invalid)review.append(element('p','Use a plain HTTP(S) page URL without a port, query, fragment or credentials.'));
    else{
      const label={matches:'Matches the declared page pattern',excluded:'Excluded by a declared pattern',
        'no-match':'No supported declared match for this page',unsupported:'Not assessed: unsupported or missing declarations'};
      for(const [key,title] of [['current','Current'],['proposed','Proposed']])
        review.append(element('p',title+': '+label[report.pageReview[key]]+'.'));
      if(report.pageReview.current==='matches'&&report.pageReview.proposed==='matches')
        review.append(element('p','Both declarations cover this page. This does not establish a runtime conflict.'));
    }
    compareResult.append(review);
  }
  if (report.unknown.length) compareResult.append(element('p','Unrecognized declarations: '+report.unknown.map(key=>'@'+key).join(', ')+'. Review these even if unchanged.'));
  showDeclarationChanges(compareResult,report);
  compareStatus.focus();
});

function showDeclarationChanges(target,report){
  if (report.changes.length) {
    const display = value => value.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,
      char => '\\u'+char.codePointAt(0).toString(16).padStart(4,'0'));
    const list=element('ul','');
    for (const change of report.changes.slice(0,24)) {
      const row=element('li','');
      row.append(element('strong','@'+change.key+(change.review ? ' / REVIEW' : '')));
      const pair=element('dl','');
      for (const [label,values] of [['Current',change.before],['Proposed',change.after]]) {
        const shown=values.slice(0,4).map(value=>value ? (value.length > 200 ? display(value.slice(0,200))+'…' : display(value)) : 'Flag present');
        if (values.length > 4) shown.push('+'+(values.length-4)+' more · inspect the full header');
        pair.append(element('dt',label),element('dd',shown.join('\n') || 'Not declared'));
      }
      row.append(pair);
      list.append(row);
    }
    target.append(list);
    if (report.changes.length > 24) target.append(element('p','First 24 changes shown. Inspect both headers individually for the full declarations.'));
  }
}

function keepReviewedCopyButton(currentFile, proposedCopy) {
  const actions=element('div','');
  actions.className='inspect-actions';
  const keep=element('button','Keep proposed copy inactive');
  keep.type='button';
  keep.className='button button-quiet';
  const result=element('p','');
  result.setAttribute('role','status');
  actions.append(keep,result);
  keep.addEventListener('click',async()=>{
    const generation=comparisonGeneration;
    const isCurrent=()=>generation===comparisonGeneration && keep.isConnected &&
      comparisonFiles.get(currentText)===currentFile && comparisonFiles.get(proposedText)===proposedCopy;
    keep.disabled=true;
    result.textContent='Checking both reviewed copies again…';
    try {
      const snapshot=await previewLibraryFile(proposedCopy.source);
      if (!isCurrent()) return;
      if (snapshot.entry.id!==proposedCopy.id || snapshot.entry.size!==proposedCopy.size) {
        result.textContent='This file changed after review. Choose it again before saving.';
        return;
      }
      const baseline=await readLocalCopy(currentFile.id);
      const issue=await localOriginalIssue(currentFile,baseline);
      if (!isCurrent()) return;
      const outcome=issue==='missing'?'baseline-missing':issue==='mismatch'?'baseline-changed':
        await saveLocalCopy(snapshot,{preserveBaseline:{id:currentFile.id,bytes:baseline}});
      if (isCurrent()) result.textContent={
        saved:'Both copies are saved separately. Nothing was installed or run.',
        duplicate:'This exact copy is already saved. Nothing was changed.',
         recovered:recoveredLibraryCopy,
         'integrity-conflict':conflictedLibraryCopy,
        full:'Your inactive library is full. Download or remove a copy to make room.',
        'baseline-missing':'The current saved copy is no longer available. Review again before saving.',
        'baseline-changed':'The current saved copy no longer matches the reviewed original. No proposed copy was saved. Check saved originals.',
      }[outcome];
      if ((outcome==='saved'||outcome==='recovered') && document.getElementById('local-library').open) void renderLocalCopies();
    } catch {
      if (isCurrent()) result.textContent='Could not keep this copy. The original file was not changed.';
    } finally {
      if (isCurrent()) keep.disabled=false;
    }
  });
  return actions;
}

const timing=createOperationTiming();
const timingPanel=document.getElementById('performance');
const timingList=document.getElementById('operation-timing-rows');
const timingState=document.getElementById('operation-timing-state');
const saveTiming=document.getElementById('save-operation-timing');
const timingSaveStatus=document.getElementById('save-operation-timing-status');
let timingSaving=false;
const timingLabels={metadata:'Inspect metadata',compare:'Compare declarations',rules:'Review Pagetual rules',backup:'Review library backup','backup-export':'Prepare library backup','source-diff':'Compare source text',syntax:'Check draft syntax and patterns'};
const workerLabels={rules:'rule','source-diff':'comparison',syntax:'parser',backup:'backup','backup-export':'backup'};
const outcomes={complete:'Complete',refused:'Not accepted',canceled:'Canceled'};
const showDuration=ms=>ms<0.1 ? '<0.1 ms' : ms.toFixed(1)+' ms';
function renderTiming() {
  if(!timingPanel.open) return;
  const entries=timing.recent();
  saveTiming.disabled=timingSaving||!entries.length;
  timingList.replaceChildren(...entries.map(entry=>{
    const row=element('li','');
    row.append(element('strong',timingLabels[entry.kind]),element('span',outcomes[entry.outcome]+' · '+showDuration(entry.elapsedMs)+' elapsed'));
    if(entry.workerMs!==null) row.append(element('span',showDuration(entry.workerMs)+(' in the '+workerLabels[entry.kind]+' worker')));
    return row;
  }));
  timingState.textContent=entries.length ? entries.length+' recorded in this tab.' : 'No Workshop operations recorded in this tab.';
}
function measured(kind) {
  const complete=timing.begin(kind);
  return (result,workerMs)=>{complete(result,workerMs);renderTiming();};
}
timingPanel.addEventListener('toggle',renderTiming);
document.getElementById('clear-operation-timing').addEventListener('click',()=>{
  timing.clear();if(!timingSaving)timingSaveStatus.textContent='';renderTiming();
});
saveTiming.addEventListener('click',async event=>{
  if(!event.isTrusted||timingSaving)return;
  const report=timing.report();
  if(!report.samples.length)return;
  timingSaving=true;renderTiming();
  timingSaveStatus.textContent='Waiting for the browser to save the timing report.';
  try {
    await saveLocalBlob(new Blob([JSON.stringify(report,null,2)+'\n'],{type:'application/json'}),
      'mediaforge-workshop-timings.json','Timing report');
    timingSaveStatus.textContent='Timing report saved. It includes only Workshop operation measurements.';
  } catch(error) {
    timingSaveStatus.textContent=String(error?.message||'Timing report could not be saved. You can retry.').slice(0,140);
  } finally {timingSaving=false;renderTiming();}
});

const startPageSample=document.getElementById('start-page-sample');
const preparePageSample=document.getElementById('prepare-page-sample');
const cancelPageSample=document.getElementById('cancel-page-sample');
const pageSampleStatus=document.getElementById('page-sample-status');
const pageSampleTarget=document.getElementById('page-sample-target');
const pageComparison=document.getElementById('page-sample-comparison');
const pageComparisonRows=document.getElementById('page-sample-comparison-values');
const savePageComparison=document.getElementById('save-page-comparison');
const pageComparisonSaveStatus=document.getElementById('page-comparison-save-status');
const pinPageSample=document.getElementById('pin-page-sample');
const pageBaselineStatus=document.getElementById('page-baseline-status');
let pageSample=null,sampleTarget=null,priorPageSample=null,fixedPageBaseline=null,pageComparisonReport=null,comparisonSaving=false;
function renderBaselineControl(){
  pinPageSample.hidden=!priorPageSample;
  pinPageSample.disabled=Boolean(pageSample);
  pinPageSample.setAttribute('aria-pressed',String(Boolean(fixedPageBaseline)));
}
pinPageSample.addEventListener('click',event=>{
  if(!event.isTrusted||pageSample||!priorPageSample)return;
  fixedPageBaseline=fixedPageBaseline?null:priorPageSample;
  renderBaselineControl();
  hidePageComparison();
  pageBaselineStatus.textContent=fixedPageBaseline?
    'Latest sample kept as the baseline for later samples on this page.':
    'Baseline released. The next sample will compare with the latest completed sample.';
});
// The full target is transient and sent only to this extension's content script.
const requestSample=(type,token)=>chrome.tabs.sendMessage(selectionTab,
  type==='mfgx:measurePageSample'?{type,token,target:sampleTarget,prepare:pageSample?.prepare===true}:{type,token},{frameId:0});
async function readPageSampleTarget(){
  if(selectionTab===null)return;
  try {
    const tab=await chrome.tabs.get(selectionTab);
    const url=new URL(tab.url);
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password)
      throw Error('Unsupported source');
    sampleTarget=url.href;
    pageSampleTarget.textContent='Source: '+url.host;
    startPageSample.hidden=false;
  } catch {pageSampleStatus.textContent='Open Workshop from a web page to measure its source tab.';}
}
if(selectionTab===null)pageSampleStatus.textContent='Open Workshop from a web page to measure its source tab.';
else void readPageSampleTarget();
function hidePageComparison(){
  pageComparisonReport=null;pageComparison.hidden=true;pageComparisonRows.replaceChildren();
  pageComparisonSaveStatus.textContent='';
}
function clearPageComparison(){
  priorPageSample=null;fixedPageBaseline=null;hidePageComparison();
  pageBaselineStatus.textContent='';
  renderBaselineControl();
}
function comparePageSample(scope,values,playbackKey,visibility){
  hidePageComparison();
  if(typeof scope!=='string'||!/^[a-z0-9-]{8,90}$/u.test(scope)){clearPageComparison();return;}
  if(priorPageSample?.scope!==scope)clearPageComparison();
  if(!Object.keys(values).length)return;
  if(visibility!=='visible'&&visibility!=='hidden'){
    pageBaselineStatus.textContent='No comparison or baseline update: visibility changed or was unavailable during this sample.';
    return;
  }
  const previous=fixedPageBaseline??priorPageSample;
  priorPageSample={scope,values,playbackKey,visibility};
  renderBaselineControl();
  if(previous?.scope!==scope)return;
  if(previous.visibility!==visibility){
    pageBaselineStatus.textContent='No comparison: one sample was visible and the other was in the background. Repeat with the same tab visibility.';
    return;
  }
  pageBaselineStatus.textContent='Both samples had the same tab visibility. Other page conditions may still differ.';
  const metrics=[
    ['Long tasks','taskCount','count',''],
    ['Time beyond 50 ms per task','taskExcess','milliseconds',' ms'],
    ['Slowest observed input','input','milliseconds',' ms'],
    ['HTTP loads that started and finished during the sample','loads','count',''],
    ['Transfer bytes for those loads','bytes','bytes',' bytes'],
    ...(previous.values.priorLoads||values.priorLoads?
      [['Earlier-started HTTP loads that finished during the sample','priorLoads','count','']]:[]),
    ['Unexpected layout shifts','layoutShifts','count',''],
    ['Long rendering frames','renderingFrames','count',''],
    ...(playbackKey&&previous.playbackKey===playbackKey?
      [['Browser-reported video drops per 1,000 frames','playbackDropsPer1000','drops-per-1000-frames','']]:[]),
  ];
  const rows=[];
  for(const [label,key,unit,suffix] of metrics){
    const before=previous.values[key],after=values[key];
    if(before===undefined||after===undefined)continue;
    rows.push({metric:key,unit,previous:before,current:after});
    pageComparisonRows.append(element('li',label+': '+before+suffix+' \u2192 '+after+suffix));
  }
  if(!rows.length)return;
  pageComparisonReport={format:'mediaforge-page-comparison',version:1,scope:'two-page-level-observations',
    sampleDurationMs:3000,visibility,metrics:rows};
  pageComparison.hidden=false;
  savePageComparison.disabled=comparisonSaving;
}
savePageComparison.addEventListener('click',async event=>{
  const report=pageComparisonReport;
  if(!event.isTrusted||!report||pageComparison.hidden||comparisonSaving)return;
  comparisonSaving=true;savePageComparison.disabled=true;
  pageComparisonSaveStatus.textContent='Waiting for the browser to save the comparison.';
  try {
    await saveLocalBlob(new Blob([JSON.stringify(report,null,2)+'\n'],{type:'application/json'}),
      'mediaforge-page-comparison.json','Page comparison');
    if(pageComparisonReport===report)pageComparisonSaveStatus.textContent='Comparison saved. No site or browsing details included.';
  } catch {
    if(pageComparisonReport===report)pageComparisonSaveStatus.textContent='Comparison save not confirmed. You can retry.';
  } finally {comparisonSaving=false;savePageComparison.disabled=false;}
});
function finishPageSample(job,message,stop=false){
  if(pageSample!==job)return;
  pageSample=null;clearTimeout(job.timer);
  const hadFocus=document.activeElement===cancelPageSample;
  startPageSample.disabled=false;cancelPageSample.hidden=true;renderBaselineControl();
  pageSampleStatus.textContent=message;
  if(hadFocus)startPageSample.focus();
  if(stop)void requestSample('mfgx:cancelPageSample',job.token).catch(()=>{});
}
startPageSample.addEventListener('click',async event=>{
  if(!event.isTrusted||!sampleTarget||pageSample)return;
  const job=pageSample={token:crypto.randomUUID(),prepare:preparePageSample.checked};
  hidePageComparison();
  startPageSample.disabled=true;cancelPageSample.hidden=false;renderBaselineControl();
  pageSampleStatus.textContent=job.prepare?'Switch back now to sample a visible tab. Recording starts after a short pause and lasts three seconds.':'Measuring the source tab for three seconds.';
  job.timer=setTimeout(()=>finishPageSample(job,'The source tab did not finish the sample. Nothing was recorded.',true),8500);
  try {
    const answer=await requestSample('mfgx:measurePageSample',job.token);
    if(pageSample!==job)return;
    if(answer?.ok===true){
      const tasks=answer.tasks;
      const comparable={};
      let taskText='Long-task timing unavailable.';
      if(tasks&&Number.isInteger(tasks.count)&&tasks.count>=0&&tasks.count<=128&&
         Number.isFinite(tasks.maxMs)&&tasks.maxMs>=0&&typeof tasks.truncated==='boolean'){
        const count=(tasks.truncated?'At least ':'')+tasks.count;
        const longest=tasks.count?' '+(tasks.truncated?'Longest observed before the limit: ':'Longest observed: ')+tasks.maxMs+' ms.':'';
        const excess=Number.isInteger(tasks.excessMs)&&tasks.excessMs>=0&&tasks.excessMs<=3000?
          ' '+(tasks.truncated?'At least ':'')+tasks.excessMs+' ms beyond the first 50 ms of each task during the sample.':'';
        taskText=count+' long '+(tasks.count===1?'task':'tasks')+' observed.'+longest+excess;
        if(!tasks.truncated){
          comparable.taskCount=tasks.count;
          if(Number.isInteger(tasks.excessMs)&&tasks.excessMs>=0&&tasks.excessMs<=3000)comparable.taskExcess=tasks.excessMs;
        }
      }
      const input=answer.inputMs;
      const inputText=Number.isInteger(input)&&input>=16&&input<=3000?'Slowest observed input event: '+input+' ms.':
        input===0?'No input event of 16 ms or longer was reported.':'Input timing unavailable.';
      if(Number.isInteger(input)&&input>=16&&input<=3000)comparable.input=input;
      const r=answer.resources;
      let resourceText='Resource timing unavailable.';
      if(r&&Number.isInteger(r.count)&&r.count>=0&&r.count<=128&&Number.isInteger(r.sized)&&
         r.sized>=0&&r.sized<=r.count&&Number.isSafeInteger(r.transferBytes)&&r.transferBytes>=r.sized&&
         (r.sized>0||r.transferBytes===0)&&typeof r.truncated==='boolean'){
        const loads=r.count===1?'load':'loads';
        resourceText=r.count?
          (r.truncated?'First ':'')+r.count+' completed HTTP '+loads+' observed after starting during the sample. '+
          (r.sized?'Browser reported '+r.transferBytes+' transfer bytes across '+r.sized+' of those loads. ':'')+
          (r.count>r.sized?(r.count-r.sized)+' had a zero or unavailable transfer size.':''):
          'No HTTP loads both started and finished during this sample.';
        const earlier=r.prior;
        if(earlier&&Number.isInteger(earlier.count)&&earlier.count>=0&&earlier.count<=128&&
           typeof earlier.truncated==='boolean'&&(!earlier.truncated||earlier.count===128)){
          if(earlier.count)resourceText+=' '+(earlier.truncated?'At least ':'')+earlier.count+
            ' HTTP '+(earlier.count===1?'load began before the sample and finished during it. Its transfer bytes are not counted.':
              'loads began before the sample and finished during it. Their transfer bytes are not counted.');
          if(!earlier.truncated)comparable.priorLoads=earlier.count;
        }
        if(!r.truncated){
          comparable.loads=r.count;
          if(r.sized===r.count)comparable.bytes=r.transferBytes;
        }
      }
      const shifts=answer.layoutShifts;
      let shiftText='Layout-shift timing unavailable.';
      if(shifts&&Number.isInteger(shifts.count)&&shifts.count>=0&&shifts.count<=128&&
         typeof shifts.truncated==='boolean'&&(!shifts.truncated||shifts.count===128)){
        shiftText=(shifts.truncated?'At least ':'')+shifts.count+' unexpected layout '+
          (shifts.count===1?'shift':'shifts')+' observed.';
        if(!shifts.truncated)comparable.layoutShifts=shifts.count;
      }
      const frames=answer.renderingFrames;
      let frameText='Long rendering frame timing unavailable.';
      if(frames&&Number.isInteger(frames.count)&&frames.count>=0&&frames.count<=128&&
         typeof frames.truncated==='boolean'&&(!frames.truncated||frames.count===128)&&
         Number.isInteger(frames.maxMs)&&(frames.count?frames.maxMs>=50&&frames.maxMs<=3000:frames.maxMs===0)){
        frameText=(frames.truncated?'At least ':'')+frames.count+' long rendering '+
          (frames.count===1?'frame':'frames')+' observed.'+
          (frames.count?' Longest observed'+(frames.truncated?' before the limit':'')+': '+frames.maxMs+' ms.':'');
        if(!frames.truncated)comparable.renderingFrames=frames.count;
      }
      const playback=answer.playback;
      const playbackValid=playback&&Number.isSafeInteger(playback.total)&&playback.total>0&&
        Number.isSafeInteger(playback.dropped)&&playback.dropped>=0&&playback.dropped<=playback.total&&
        Number.isInteger(playback.ms)&&playback.ms>=1500&&playback.ms<=3200;
      const playScope=playbackValid&&typeof playback.scope==='string'&&/^[a-f0-9]{24}$/u.test(playback.scope)?
        playback.scope:null;
      const playbackText=playbackValid?
        ' Video playback: '+playback.dropped+' dropped of '+playback.total+' frames over '+playback.ms+' ms.':'';
      if(playScope)comparable.playbackDropsPer1000=Math.round(playback.dropped/playback.total*1000);
      const visibility=['visible','hidden','mixed'].includes(answer.visibility)?answer.visibility:'unknown';
      comparePageSample(answer.comparisonScope,comparable,playScope,visibility);
      const visibilityText={visible:'Source tab was visible.',hidden:'Source tab was in the background.',
        mixed:'Source tab visibility changed during the sample.',unknown:'Source tab visibility unavailable.'}[visibility];
      finishPageSample(job,visibilityText+' '+taskText+' '+inputText+' '+resourceText.trim()+' '+shiftText+' '+frameText+playbackText+' Page-level only, no script attribution.');
    }else {
      if(answer?.reason==='changed')clearPageComparison();
      finishPageSample(job,{
      unsupported:'This browser does not expose timing for the source tab.',
      changed:'The source page changed. Nothing was recorded. Reopen Workshop from the page you want to measure.',
      busy:'This tab is already being sampled. Wait and try again.',
      }[answer?.reason]||'The source tab sample was unavailable.');
    }
  }catch {finishPageSample(job,'The source tab sample was unavailable.');}
});
cancelPageSample.addEventListener('click',()=>{
  if(pageSample)finishPageSample(pageSample,'Page sample canceled. Nothing was recorded.',true);
});
timingPanel.addEventListener('toggle',()=>{
  if(!timingPanel.open){
    if(pageSample)finishPageSample(pageSample,'Page sample canceled. Nothing was recorded.',true);
    clearPageComparison();
  }
});
window.addEventListener('pagehide',()=>{
  if(pageSample)finishPageSample(pageSample,'',true);
});
const localForm=document.getElementById('local-library-form');
const localFile=document.getElementById('local-script-file');
const localPreview=document.getElementById('local-library-preview');
const localSave=document.getElementById('local-library-save');
const localStatus=document.getElementById('local-library-status');
const localRows=document.getElementById('local-library-rows');
const libraryQuery=document.getElementById('local-library-query');
const libraryOrder=document.getElementById('local-library-order');
const libraryFilterStatus=document.getElementById('local-library-filter-status');
const libraryView=document.getElementById('local-library-view');
const libraryPages=document.getElementById('local-library-pages');
const libraryPageLabel=document.getElementById('local-library-page');
const libraryPrev=document.getElementById('local-library-prev');
const libraryNext=document.getElementById('local-library-next');
const backupSelected=new Set();
const libraryOrderKey='mediaforge.workshop.library-order.v1';
let libraryPage=0,libraryRender=0,libraryEntries=[],libraryCount=0,backupWriting=false;
try {
  const savedOrder=localStorage.getItem(libraryOrderKey);
  if(['recent','name','size'].includes(savedOrder))libraryOrder.value=savedOrder;
}catch { /* A browser that disables localStorage can still sort this session. */ }
let localGeneration=0, localPending;
const sayLocal=text=>{localStatus.textContent=text;};
const storedName=entry=>entry.name || 'Unnamed script';
const removeDialog=document.getElementById('local-library-remove-dialog');
const removeDescription=document.getElementById('local-library-remove-copy');
const undoActions=document.getElementById('local-library-undo-actions');
const undoButton=document.getElementById('local-library-undo');
const discardUndo=document.getElementById('local-library-discard-undo');
const undoDescription=document.getElementById('local-library-undo-target');
let removalReview=null, removalUndo=null, removalBusy=false, removalEpoch=0;
function syncRemovalUndo(){
  undoActions.hidden=!removalUndo;
  undoButton.disabled=discardUndo.disabled=removalBusy;
  undoDescription.textContent=removalUndo?storedName(removalUndo.entry)+' · '+removalUndo.entry.id.slice(0,12)+' · This tab only':'';
}
function reviewRemoval(entry,trigger){
  if(removalBusy||removalReview)return;
  removalReview={entry,trigger};
  removeDescription.textContent=storedName(entry)+' · '+(entry.version?'Version '+entry.version:'No version declared')+' · SHA-256 '+entry.id;
  removeDialog.returnValue='';
  try{removeDialog.showModal();}
  catch{removalReview=null;removeDescription.textContent='';sayLocal('Could not open the removal review. Nothing changed.');}
}
removeDialog.addEventListener('close',async()=>{
  const choice=removalReview;
  removalReview=null;removeDescription.textContent='';
  if(!choice)return;
  const {entry,trigger}=choice;
  if(removeDialog.returnValue!=='remove'){
    sayLocal('Removal canceled. Nothing changed.');
    if(trigger.isConnected)trigger.focus();
    return;
  }
  if(!trigger.isConnected){sayLocal('The saved list changed. Review the copy again before removing it.');return;}
  const epoch=removalEpoch;
  removalBusy=true;trigger.disabled=true;syncRemovalUndo();
  let focusUndo=false;
  try{
    const snapshot=await removeReviewedLocalCopy(entry);
    if(!snapshot){sayLocal('The saved copy changed or was already removed. Nothing else was changed.');await renderLocalCopies();return;}
    let verified=false;
    try{verified=!(await localOriginalIssue(snapshot.entry,snapshot.bytes));}catch{}
    if(epoch!==removalEpoch)return;
    removalUndo=verified?snapshot:null;
    await renderLocalCopies();
    sayLocal(verified?'Saved copy removed. The original file was not changed.':
      'Saved copy removed. Undo is unavailable because the original bytes could not be verified.');
    focusUndo=verified;
    if(!verified)localStatus.focus();
  }catch{sayLocal('The saved copy could not be removed.');if(trigger.isConnected)trigger.disabled=false;}
  finally{
    removalBusy=false;syncRemovalUndo();
    if(focusUndo&&epoch===removalEpoch)undoButton.focus();
  }
});
undoButton.addEventListener('click',async event=>{
  if(!event.isTrusted||removalBusy||!removalUndo)return;
  const snapshot=removalUndo;
  removalBusy=true;syncRemovalUndo();
  try{
    const result=await undoLocalRemoval(snapshot);
    if(removalUndo!==snapshot)return;
    if(result==='restored'){
      removalUndo=null;await renderLocalCopies();
      sayLocal('Removal undone. The exact inactive copy is back. Nothing was installed or run.');
      localStatus.focus();
    }else sayLocal({
      'occupied':'Undo paused: this storage slot is occupied. Nothing was overwritten. You can retry.',
      'full':'Undo paused: the inactive library is full. Nothing was overwritten. Free a slot and retry.',
      'unverified':'Undo refused: the original bytes could not be verified. Nothing was restored.',
    }[result]);
  }catch{if(removalUndo===snapshot)sayLocal('Undo did not complete. Nothing was overwritten. You can retry.');}
  finally{removalBusy=false;syncRemovalUndo();}
});
discardUndo.addEventListener('click',event=>{
  if(!event.isTrusted||removalBusy)return;
  removalUndo=null;syncRemovalUndo();
  sayLocal('Undo discarded. The library did not change.');localStatus.focus();
});
window.addEventListener('pagehide',()=>{
  ++removalEpoch;removalUndo=null;removalReview=null;
  if(removeDialog.open)removeDialog.close();
  syncRemovalUndo();
});

async function renderLocalCopies() {
  const turn=++libraryRender;
  try {
    const entries=await listLocalCopies();
    if(turn!==libraryRender)return;
    libraryEntries=entries;
    libraryCount=entries.length;
    const present=new Set(entries.map(entry=>entry.id));
    for(const id of backupSelected)if(!present.has(id))backupSelected.delete(id);
    drawLocalCopies();
  } catch {if(turn===libraryRender)sayLocal('The local library is unavailable. Your original files were not changed.');}
}
function drawLocalCopies(){
    const filtered=Boolean(libraryQuery.value.trim());
    const entries=viewLocalCopies(libraryEntries,libraryQuery.value,libraryOrder.value);
    const pages=Math.max(1,Math.ceil(entries.length/MAX_BACKUP_COPIES));
    libraryPage=Math.max(0,Math.min(libraryPage,pages-1));
    const start=libraryPage*MAX_BACKUP_COPIES;
    localRows.replaceChildren(...entries.slice(start,start+MAX_BACKUP_COPIES).map(entry=>{
      const row=element('li','');
      const title=element('strong',storedName(entry));
      const context=element('p',(entry.version ? 'Version '+entry.version : 'No version declared')+' · Inactive · '+entry.size.toLocaleString()+' bytes');
      const recover=element('button','Download copy');
      const remove=element('button','Remove saved copy');
      const compare=element('button','Use as current header');
      const edit=element('button','Edit a copy');
      const selection=element('label','');
      selection.className='hint';
      const include=element('input','');
      include.type='checkbox';
      include.dataset.backupCopy=entry.id;
      include.checked=backupSelected.has(entry.id);
      include.setAttribute('aria-label','Include '+storedName(entry)+' in backup');
      include.addEventListener('change',()=>{
        if(include.checked&&backupSelected.size<MAX_BACKUP_COPIES)backupSelected.add(entry.id);
        else backupSelected.delete(entry.id);
        include.checked=backupSelected.has(entry.id);
        syncBackupSelection();
      });
      selection.append(include,' Include in backup');
      edit.addEventListener('click',()=>void editSavedLocalCopy(entry,edit));
      for (const button of [compare,edit,recover,remove]) {
        button.type='button';
        button.className='button button-quiet';
        button.setAttribute('aria-label',button.textContent+' of '+storedName(entry));
      }
      const identity=element('code','SHA-256 '+entry.id);
      compare.addEventListener('click',async()=>{
        const generation = ++comparisonGeneration;
        compare.disabled = true;
        try {
          const bytes = await readLocalCopy(entry.id);
          if (generation !== comparisonGeneration || !compare.isConnected) return;
          if (!(bytes instanceof ArrayBuffer)) throw Error('Copy is missing');
          const header = extractUserscriptHeader(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
          if (!header) throw Error('Header is unavailable');
          const fingerprint = await fingerprintLocalBytes(bytes);
          if (generation !== comparisonGeneration || !compare.isConnected) return;
          if (fingerprint.id !== entry.id || fingerprint.size !== entry.size) throw Error('Saved file no longer matches its receipt');
          clearComparison();
          currentText.value = header;
          comparisonFiles.set(currentText, {header:currentText.value,...fingerprint});
          document.getElementById('compare').open = true;
          compareStatus.textContent = 'Current header loaded from your inactive library. Add proposed metadata to compare.';
          proposedText.focus();
        } catch {
          if (generation === comparisonGeneration && compare.isConnected) sayLocal('Could not read this saved header. Refresh the library and retry.');
        } finally { compare.disabled = false; }
      });
      recover.addEventListener('click',async()=>{
        recover.disabled=true;
        try {
          const bytes=await readLocalCopy(entry.id);
          const issue=await localOriginalIssue(entry,bytes);
          if (!recover.isConnected) return;
          if (issue) {
            sayLocal(issue==='missing'
              ?'Original file is missing. Nothing was downloaded. Restore a verified backup.'
              :'Stored bytes do not match the saved fingerprint. Nothing was downloaded. Check saved originals.');
            return;
          }
          const href=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));
          const link=element('a','');
          link.href=href;
          link.download='mediaforge-'+entry.id.slice(0,12)+'.user.js';
          link.click();
          setTimeout(()=>URL.revokeObjectURL(href),1000);
          sayLocal('Download requested. No script was run.');
        } catch {sayLocal('The copy could not be downloaded. Refresh the list to retry.');}
        finally {recover.disabled=false;}
      });
      remove.addEventListener('click',event=>{if(event.isTrusted)reviewRemoval(entry,remove);});
      const actions=element('div','');
      actions.className='inspect-actions';
      actions.append(compare,edit,recover,remove);
      row.append(title,context,identity,selection,actions);
      return row;
    }));
    document.getElementById('local-library-empty').hidden=libraryCount>0;
    libraryView.hidden=libraryCount===0;
    const summary=filtered?(entries.length?entries.length+' of '+libraryCount+' inactive copies match.':'No saved scripts match this filter.'):'';
    if(libraryFilterStatus.textContent!==summary)libraryFilterStatus.textContent=summary;
    libraryPages.hidden=pages<=1;
    libraryPageLabel.textContent='Page '+(libraryPage+1)+' of '+pages+' · '+entries.length+' inactive copies';
    libraryPrev.disabled=libraryPage===0;
    libraryNext.disabled=libraryPage===pages-1;
    syncBackupSelection();
}
libraryQuery.addEventListener('input',()=>{libraryPage=0;drawLocalCopies();});
libraryOrder.addEventListener('change',()=>{
  try {localStorage.setItem(libraryOrderKey,libraryOrder.value);}catch {}
  libraryPage=0;drawLocalCopies();
});
for(const [button,step] of [[libraryPrev,-1],[libraryNext,1]])button.addEventListener('click',async()=>{
  libraryPage+=step;
  await renderLocalCopies();
  if(button.disabled&&document.getElementById('local-library').open)libraryPageLabel.focus();
});

document.getElementById('local-library').addEventListener('toggle',event=>{
  if(event.target.open) void renderLocalCopies();
});
localFile.addEventListener('change',async()=>{
  const turn=++localGeneration;
  localPending=undefined;
  localSave.disabled=true;
  localPreview.textContent='';
  const file=localFile.files[0];
  if(!file){sayLocal('');return;}
  sayLocal('Reading the chosen file locally.');
  try {
    const snapshot=await previewLibraryFile(file);
    if(turn!==localGeneration) return;
    localPending=snapshot;
    const {entry}=snapshot;
    localPreview.textContent=storedName(entry)+' · '+(entry.version || 'No declared version')+' · '+entry.size.toLocaleString()+' bytes';
    localSave.disabled=false;
    sayLocal('Ready to save an inactive copy. Nothing has been installed.');
  } catch(error) {if(turn===localGeneration)sayLocal(error.message);}
});
localForm.addEventListener('submit',async event=>{
  event.preventDefault();
  if(!localPending||localSave.disabled) return;
  const turn=localGeneration, saving=localPending;
  localSave.disabled=true;
  try {
    const outcome=await saveLocalCopy(saving);
    await renderLocalCopies();
    if(turn!==localGeneration) return;
    if(outcome==='full') {
      sayLocal('The library holds up to '+MAX_COPIES+' copies. Remove one, then retry.');
      localSave.disabled=false;
    } else if(outcome==='integrity-conflict') {
      sayLocal(conflictedLibraryCopy);
      localSave.disabled=false;
    } else {
      localGeneration++;
      localPending=undefined;
      localFile.value='';
      localPreview.textContent='';
      sayLocal(outcome==='recovered' ? recoveredLibraryCopy : outcome==='duplicate' ? 'These exact bytes are already saved.' : 'Saved inactive copy in this browser.');
    }
    localStatus.focus();
  } catch {
    if(turn!==localGeneration) return;
    localSave.disabled=false;
    sayLocal('Not saved. Keep the original file and retry.');
  }
});

const backupDownload=document.getElementById('backup-download');
const backupSourceZip=document.getElementById('backup-source-zip');
const backupInput=document.getElementById('backup-file');
const backupRestore=document.getElementById('backup-restore');
const backupStatus=document.getElementById('backup-status');
const backupCancel=document.getElementById('backup-cancel');
const backupExpectedCount=document.getElementById('backup-expected-count');
const backupCountStatus=document.getElementById('backup-count-status');
const backupInventory=document.getElementById('backup-inventory');
const backupInventoryStatus=document.getElementById('backup-inventory-status');
const backupSelectionStatus=document.getElementById('backup-selection-status');
const backupClearSelection=document.getElementById('backup-clear-selection');
const backupRestorePreview=document.getElementById('backup-restore-preview');
const backupRestoreAll=document.getElementById('backup-restore-all');
const backupRestoreChoices=document.getElementById('backup-restore-choices');
const backupRestoreChoiceStatus=document.getElementById('backup-restore-choice-status');
const backupRestoreSelected=new Set();
const libraryAudit=document.getElementById('library-audit');
const libraryAuditCancel=document.getElementById('library-audit-cancel');
const libraryAuditStatus=document.getElementById('library-audit-status');
const libraryAuditIssues=document.getElementById('library-audit-issues');
let libraryAuditJob=null;
function clearLibraryAudit(){
  libraryAuditStatus.textContent='';
  libraryAuditIssues.replaceChildren();
  libraryAuditIssues.hidden=true;
}
libraryAudit.addEventListener('click',async()=>{
  if(libraryAuditJob||backupJob||backupWriting)return;
  clearLibraryAudit();
  let worker;
  try {worker=new Worker(new URL('./src/workshop/backup-preview-worker.mjs',import.meta.url),{type:'module'});}
  catch {libraryAuditStatus.textContent='The integrity check could not start.';return;}
  const job=libraryAuditJob=runOneShotWorker(worker,{kind:'audit'},10000);
  syncLibraryWork();libraryAuditCancel.hidden=false;
  libraryAuditStatus.textContent='Checking saved originals locally.';
  libraryAuditCancel.focus();
  const {state,data}=await job.result;
  if(libraryAuditJob!==job)return;
  libraryAuditJob=null;
  const returnFocus=document.activeElement===libraryAuditCancel;
  syncLibraryWork();libraryAuditCancel.hidden=true;
  if(returnFocus)libraryAudit.focus();
  if(state==='canceled'){libraryAuditStatus.textContent='Integrity check canceled. Nothing changed.';return;}
  if(state==='deadline'){libraryAuditStatus.textContent='The integrity check timed out. Nothing changed.';return;}
  const report=data?.ok===true?data.audit:null;
  const storage=report?.storage;
  if(!report||!Number.isInteger(report.count)||report.count<0||report.count>MAX_COPIES||
     !Array.isArray(report.issues)||report.issues.length>report.count||
     !Number.isInteger(storage?.occupied)||storage.occupied<0||storage.occupied>MAX_COPIES+1||
     !Number.isInteger(storage.unmatched)||storage.unmatched<0||storage.unmatched>storage.occupied){
    libraryAuditStatus.textContent='Could not verify the library. Nothing changed.';return;
  }
  const issues=report.issues;
  if(!report.count&&!storage.unmatched){libraryAuditStatus.textContent='No inactive originals to check.';return;}
  const count=report.count-issues.length;
  let summary=report.count?count+' of '+report.count+' originals matched their saved fingerprints.':'No listed originals to check.';
  if(issues.length)summary+=' See the affected copies below.';
  if(storage.unmatched){
    if(storage.occupied>MAX_COPIES){
      summary+=' At least '+storage.unmatched+' stored original'+(storage.unmatched===1?' has':'s have')+
        ' no library entry. Original storage: at least '+storage.occupied+' records; limit '+MAX_COPIES+'.';
    }else{
      summary+=' '+storage.unmatched+' stored original'+(storage.unmatched===1?' has':'s have')+
        ' no library entry. Original storage: '+storage.occupied+' of '+MAX_COPIES+' slots used.';
    }
  }
  if(issues.length||storage.unmatched)summary+=' Nothing changed.';
  libraryAuditStatus.textContent=summary;
  for(const {name,id,state} of issues){
    const hint=state==='missing'?'Original file missing. Restore a verified backup.':
      'Stored bytes do not match. Export unaffected copies and review this entry before removing it.';
    libraryAuditIssues.append(element('li',(name||'Unnamed copy')+' ('+id.slice(0,12)+'): '+hint));
  }
  libraryAuditIssues.hidden=!issues.length;
});
libraryAuditCancel.addEventListener('click',()=>libraryAuditJob?.cancel());
window.addEventListener('pagehide',()=>libraryAuditJob?.cancel());
// One deadline per explicitly started review/export, with no idle polling.
const backupWorkerDeadlineMs=10000;
let backupJob,backupPreview;
const sayBackup=message=>{backupStatus.textContent=message;};
// These tasks can each load/hash the complete inactive library; only one owns
// that workload in this tab. Keep cheap selection and other Workshop tools usable.
function syncLibraryWork(){
  libraryAudit.disabled=Boolean(libraryAuditJob||backupJob||backupWriting);
  backupInput.disabled=Boolean(libraryAuditJob||backupWriting||backupJob?.exporting);
  syncBackupSelection();
  syncBackupCount();
}
function syncBackupSelection(){
  const selected=backupSelected.size;
  const busy=Boolean(backupJob||backupWriting);
  backupDownload.textContent=selected?'Download selected backup':'Download library backup';
  backupDownload.disabled=busy||Boolean(libraryAuditJob);
  backupSourceZip.textContent=selected?'Download selected scripts ZIP':'Download original scripts ZIP';
  backupSourceZip.disabled=busy||Boolean(libraryAuditJob);
  backupSelectionStatus.textContent=selected?selected+' selected for this backup (up to 12).':libraryCount>MAX_BACKUP_COPIES?
    'Download all saved copies, or select up to 12 for a smaller backup.':'';
  backupClearSelection.hidden=!selected;
  backupClearSelection.disabled=busy;
  for(const checkbox of localRows.querySelectorAll('[data-backup-copy]')){
    checkbox.checked=backupSelected.has(checkbox.dataset.backupCopy);
    checkbox.disabled=busy||(!checkbox.checked&&selected>=MAX_BACKUP_COPIES);
  }
}
backupClearSelection.addEventListener('click',()=>{
  backupSelected.clear();
  syncBackupSelection();
  (backupDownload.disabled?backupSelectionStatus:backupDownload).focus();
});
function syncBackupCount(){
  const raw=backupExpectedCount.value.trim();
  const valid=raw===''||(/^[1-9][0-9]{0,2}$/u.test(raw)&&Number(raw)<=MAX_COPIES);
  backupExpectedCount.setAttribute('aria-invalid',String(!valid));
  const found=backupPreview?.length;
  const wrong=valid&&raw!==''&&found!==undefined&&Number(raw)!==found;
  const message=!valid?'Enter a whole number from 1 to 120, or leave this blank.':
    wrong?'Expected '+raw+' originals, but this backup contains '+found+'. Nothing was restored.':'';
  if(backupCountStatus.textContent!==message)backupCountStatus.textContent=message;
  let inventoryMismatch=false,inventoryMessage='';
  if(backupInventory.value!==''){
    try {
      const expected=parseBackupInventory(backupInventory.value);
      if(backupPreview){
        const {missing,unexpected}=compareBackupInventory(expected,backupPreview);
        inventoryMismatch=Boolean(missing||unexpected);
        inventoryMessage=inventoryMismatch?'Backup does not match the fingerprint inventory: '+missing+' missing, '+unexpected+' unexpected. Nothing was restored.':
          expected.size===1?'The original matches the fingerprint inventory.':'All '+expected.size+' originals match the fingerprint inventory.';
      } else inventoryMessage=expected.size+' expected fingerprints ready. Choose a backup to verify.';
    } catch(error) {
      inventoryMismatch=true;inventoryMessage=error.message;
    }
  }
  backupInventory.setAttribute('aria-invalid',String(inventoryMismatch));
  if(backupInventoryStatus.textContent!==inventoryMessage)backupInventoryStatus.textContent=inventoryMessage;
  const chosen=backupRestoreSelected.size;
  backupRestorePreview.disabled=Boolean(backupJob||backupWriting||backupInput.disabled);
  backupRestoreAll.checked=Boolean(found)&&chosen===found;
  backupRestoreAll.indeterminate=Boolean(chosen)&&chosen!==found;
  if(found){
    const choiceText=chosen+' of '+found+' selected. Verification checks the whole backup.';
    if(backupRestoreChoiceStatus.textContent!==choiceText)backupRestoreChoiceStatus.textContent=choiceText;
  }else backupRestoreChoiceStatus.textContent='';
  const ready=Boolean(chosen)&&valid&&!wrong&&!inventoryMismatch&&!backupRestorePreview.disabled;
  backupRestore.disabled=!ready;
  return ready;
}
backupExpectedCount.addEventListener('input',syncBackupCount);
backupInventory.addEventListener('input',syncBackupCount);
function setBackupRestorePreview(copies){
  backupPreview=copies;
  backupRestoreSelected.clear();
  backupRestoreChoices.replaceChildren();
  backupRestorePreview.hidden=!copies?.length;
  for(const {entry} of copies||[]){
    const row=element('li',''),label=element('label',''),toggle=element('input','');
    toggle.type='checkbox';
    toggle.checked=true;
    toggle.dataset.restoreCopy=entry.id;
    label.append(toggle,document.createTextNode(' '+storedName(entry)+(entry.version?' · '+entry.version:'')+' · '+entry.id.slice(0,12)));
    row.append(label);backupRestoreChoices.append(row);
    backupRestoreSelected.add(entry.id);
  }
  syncBackupCount();
}
backupRestoreChoices.addEventListener('change',event=>{
  const input=event.target;
  if(!input.matches('input[data-restore-copy]')||backupRestorePreview.disabled)return;
  if(input.checked)backupRestoreSelected.add(input.dataset.restoreCopy);
  else backupRestoreSelected.delete(input.dataset.restoreCopy);
  syncBackupCount();
});
backupRestoreAll.addEventListener('change',()=>{
  if(backupRestorePreview.disabled)return;
  backupRestoreSelected.clear();
  for(const input of backupRestoreChoices.querySelectorAll('input[data-restore-copy]')){
    input.checked=backupRestoreAll.checked;
    if(input.checked)backupRestoreSelected.add(input.dataset.restoreCopy);
  }
  syncBackupCount();
});
function detachBackupJob(job) {
  if(backupJob!==job)return false;
  backupJob=null;
  clearTimeout(job.deadline);
  job.worker.terminate();
  backupCancel.hidden=true;
  syncLibraryWork();
  return true;
}
function cancelBackupJob(clearFile=false) {
  const job=backupJob;
  if(!job||!detachBackupJob(job))return;
  job.complete('canceled');
  if(clearFile && !job.exporting)backupInput.value='';
  return job;
}
function startBackupJob(input,exporting,complete,receive) {
  let worker;
  try {
    worker=new Worker(new URL('./src/workshop/backup-preview-worker.mjs',import.meta.url),{type:'module'});
  } catch {receive(null);return;}
  const job=backupJob={worker,complete,exporting};
  backupCancel.textContent=exporting?'Cancel backup preparation':'Cancel backup review';
  backupCancel.hidden=false;
  syncLibraryWork();
  function finish(result) {
    const canceledFocus=document.activeElement===backupCancel;
    if(!detachBackupJob(job))return;
    receive(result,canceledFocus);
  }
  worker.addEventListener('message',event=>finish(event.data),{once:true});
  worker.addEventListener('error',()=>finish(null),{once:true});
  worker.addEventListener('messageerror',()=>finish(null),{once:true});
  job.deadline=setTimeout(()=>finish({message:exporting?
    'Backup preparation timed out. Nothing was downloaded. Try again.':
    'Backup review timed out. Nothing was restored. Choose the file again to retry.'}),backupWorkerDeadlineMs);
  try {worker.postMessage(input);} catch {finish(null);}
}
function downloadBackup(button,sourceZip){
  if(backupJob||backupWriting||libraryAuditJob||button.disabled)return;
  const selected=backupSelected.size?[...backupSelected]:undefined;
  const complete=measured('backup-export');
  sayBackup('Preparing backup locally. Nothing downloaded yet.');
  startBackupJob({kind:sourceZip?'export-source':'export',selected},button,complete,async (result,canceledFocus)=>{
    const available=sourceZip?result?.archive instanceof Blob:result?.bytes instanceof Uint8Array;
    if(result?.ok!==true || !available) {
      sayBackup(result?.message || 'Could not prepare the backup. Try downloading it again.');
      complete('refused',result?.elapsedMs);
    } else {
      backupWriting=true;
      syncLibraryWork();
      sayBackup('Waiting for the browser to confirm the backup save.');
      try {
        const blob=sourceZip?result.archive:new Blob([result.bytes],{type:'application/json'});
        await saveLocalBlob(blob,sourceZip?'mediaforge-original-scripts.zip':'mediaforge-inactive-library.json','Backup');
        sayBackup(sourceZip?'Original scripts ZIP saved. No approvals or settings included.':'Backup saved. No approvals or settings included.');
        complete('complete',result.elapsedMs);
      } catch(error) {
        sayBackup('Backup save not confirmed. '+String(error?.message||error).slice(0,160));
        complete('refused',result.elapsedMs);
      } finally {
        backupWriting=false;
        syncLibraryWork();
      }
    }
    if(canceledFocus)button.focus();
  });
}
backupDownload.addEventListener('click',()=>downloadBackup(backupDownload,false));
backupSourceZip.addEventListener('click',()=>downloadBackup(backupSourceZip,true));
backupCancel.addEventListener('click',()=>{
  const job=cancelBackupJob(true);
  if(!job)return;
  sayBackup(job.exporting?'Backup preparation canceled. Nothing was downloaded.':'Backup review canceled. No copies were restored.');
  (job.exporting||backupInput).focus();
});
window.addEventListener('pagehide',()=>cancelBackupJob());
backupInput.addEventListener('change',()=>{
  if(libraryAuditJob||backupWriting||backupJob?.exporting){
    backupInput.value='';
    return;
  }
  cancelBackupJob();
  setBackupRestorePreview();
  const file=backupInput.files[0];
  // Keep the File snapshot, not the picker's selection. Browsers can suppress
  // change when the same file is chosen to replace an in-flight review.
  backupInput.value='';
  if(!file){sayBackup('');return;}
  const complete=measured('backup');
  if(!file.size || file.size>MAX_LIBRARY_BACKUP_BYTES){
    sayBackup('Choose a Workshop backup within the local size limit.');
    complete('refused');
    return;
  }
  sayBackup('Checking all file fingerprints locally.');
  startBackupJob(file,false,complete,(result,canceledFocus)=>{
    if(result?.ok!==true || !Array.isArray(result.copies)){
      sayBackup(result?.message || 'Could not review the local backup. Choose the file again to retry.');
      complete('refused',result?.elapsedMs);
      backupInput.value='';
      if(canceledFocus)backupInput.focus();
      return;
    }
    const copies=result.copies;
    setBackupRestorePreview(copies);
    sayBackup(copies.length ? copies.length+' verified inactive '+(copies.length===1 ? 'copy' : 'copies')+'. Review below; nothing has been restored.' : 'This backup contains no copies.');
    if(result.source==='tampermonkey')backupStatus.append(element('p','Tampermonkey File export. Settings, values and permissions will not be restored.'));
    if(result.source==='firemonkey'){
      const skipped=result.omittedStyles;
      const note=skipped?' '+skipped+(skipped===1?' userstyle was skipped.':' userstyles were skipped.'):'';
      backupStatus.append(element('p','FireMonkey Settings export. Settings, values and permissions will not be restored.'+note));
    }
    if(result.source==='scriptcat')backupStatus.append(element('p','ScriptCat local backup. Settings, values and permissions will not be restored.'));
    if(result.source==='greasemonkey')backupStatus.append(element('p','Greasemonkey 4 local backup. Settings, values and permissions will not be restored.'));
    if(result.source==='violentmonkey')backupStatus.append(element('p','Violentmonkey local backup. Settings, values and permissions will not be restored.'));
    complete('complete',result.elapsedMs);
    if(canceledFocus)(backupRestore.disabled ? (copies.length?backupExpectedCount:backupInput) : backupRestore).focus();
  });
});
document.getElementById('backup-form').addEventListener('submit',async event=>{
  event.preventDefault();
  if(!syncBackupCount()) return;
  const copies=backupPreview.filter(({entry})=>backupRestoreSelected.has(entry.id));
  backupWriting=true;
  syncLibraryWork();
  try {
    const result=await restoreInactiveBackup(copies);
    if(result.full){
      sayBackup('Not enough room for the selected copies. Select fewer or free space, then retry. Nothing was restored.');
    } else if(result.inconsistent) {
      sayBackup('The library has source records without matching entries. No copies were restored or overwritten.');
    } else {
      setBackupRestorePreview();
      clearLibraryAudit();
      backupInput.value='';
      backupExpectedCount.value='';
      backupInventory.value='';
      await renderLocalCopies();
      const recovered=result.recovered?result.recovered+' missing '+(result.recovered===1?'original recovered. ':'originals recovered. '):'';
      sayBackup(result.added+' restored inactive; '+result.skipped+' already saved. '+recovered+'No scripts were installed.');
    }
  } catch(error) {
    sayBackup(error.message);
  } finally {
    backupWriting=false;
    syncLibraryWork();
    backupStatus.focus();
  }
});

const chapterRead=document.getElementById('chapter-read');
const articleRead=document.getElementById('article-read');
const chapterForm=document.getElementById('chapter-form');
const chapterTitle=document.getElementById('chapter-title');
const chapterText=document.getElementById('chapter-text');
const chapterDiscard=document.getElementById('chapter-discard');
const chapterStatus=document.getElementById('chapter-status');
const chapterRows=document.getElementById('chapter-rows');
const chapterDownload=document.getElementById('chapter-download');
const chapterDownloadHtml=document.getElementById('chapter-download-html');
const chapterDownloadEpub=document.getElementById('chapter-download-epub');
const chapterProjectSave=document.getElementById('chapter-project-save');
const chapterExporters=[chapterDownload,chapterDownloadHtml,chapterDownloadEpub,chapterProjectSave];
const refreshChapterExports=()=>{for(const button of chapterExporters)button.disabled=chapterSaving||!chapterDraft.length;};
const chapterDraft=[];
const chapterLimit=12;
let chapterPending=null;
const cleanChapterTitle=value=>value.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,' ').trim().slice(0,160);
function renderChapters() {
  chapterRows.replaceChildren(...chapterDraft.map(({name,host},i)=>{
    const line=element('li',''), label=element('strong',name), source=element('p','From '+host);
    const actions=element('div','');
    actions.className='inspect-actions';
    for(const [action,delta] of [['Move up',-1],['Move down',1],['Remove',0]]) {
      const button=element('button',action);
      button.className='button button-quiet';
      button.type='button';
      button.disabled=delta!==0 && (i+delta<0 || i+delta>=chapterDraft.length);
      button.setAttribute('aria-label',action+' chapter '+(i+1));
      button.addEventListener('click',()=>{
        if(delta===0)chapterDraft.splice(i,1);
        else [chapterDraft[i],chapterDraft[i+delta]]=[chapterDraft[i+delta],chapterDraft[i]];
        renderChapters();
        chapterStatus.textContent=delta===0 ? 'Chapter removed from this draft.' : 'Moved to position '+(i+delta+1)+'.';
        chapterStatus.focus();
      });
      actions.append(button);
    }
    line.append(label,source,actions);
    return line;
  }));
  refreshChapterExports();
}
articleRead.hidden=chapterRead.hidden=selectionTab===null;
if(selectionTab===null)chapterStatus.textContent='Open Workshop from the source tab’s MediaForge sidebar to select chapter text.';
function showChapterReview(r,article){
  if(r?.ok!==true || typeof r.text!=='string' || !r.text.trim() || r.text.length>32768 ||
     typeof r.title!=='string' || typeof r.hostname!=='string' || r.hostname.length>255){
    chapterStatus.textContent={
      'editable':'Text in editors stays on the page.',
      'empty':'Select some chapter text on the source tab first.',
      'too-long':'This selection is too large. Select a smaller passage.',
      'complex':'This page is too complex to read automatically. Select the passage you want instead.',
      'ambiguous':'More than one article is visible. Select the passage you want instead.',
      'ambiguous-main':'More than one main reading area is visible. Select the passage you want instead.',
      'no-article':'No readable main article was found. Select the passage you want instead.',
      'changed':'The source moved away from the reviewed page. No article was captured.',
    }[r?.reason] || 'The source tab is unavailable.';
    return false;
  }
  chapterPending={text:r.text,host:r.hostname};
  chapterTitle.value=cleanChapterTitle(r.title);
  chapterText.value=r.text;
  chapterForm.hidden=false;
  chapterStatus.textContent='Review the '+(article?'article':'selected text')+' from '+r.hostname+'. Nothing saved or sent.';
  chapterTitle.focus();
  return true;
}
async function readChapter(article) {
  if(selectionTab===null||articleRead.disabled)return;
  if(chapterPending){
    chapterStatus.textContent='Add or discard this chapter preview before reading another passage.';
    chapterStatus.focus();
    return;
  }
  articleRead.disabled=chapterRead.disabled=true;
  chapterStatus.textContent=article?'Reading this page’s article only.':'Reading the selected text only.';
  try {
    const r=await chrome.tabs.sendMessage(selectionTab,{type:article?'mfgx:reviewedReadableArticle':'mfgx:reviewedChapterSelection'},{frameId:0});
    showChapterReview(r,article);
  } catch {chapterStatus.textContent='The source tab is unavailable.';}
  finally {articleRead.disabled=chapterRead.disabled=false;}
}
chapterRead.addEventListener('click',()=>void readChapter(false));
articleRead.addEventListener('click',()=>void readChapter(true));
function clearChapterPreview(){
  chapterPending=null;
  chapterForm.hidden=true;
  chapterTitle.value=chapterText.value='';
}
chapterDiscard.addEventListener('click',()=>{
  if(!chapterPending)return;
  clearChapterPreview();
  chapterStatus.textContent='Preview discarded. Your draft is unchanged.';
  chapterStatus.focus();
});
chapterForm.addEventListener('submit',event=>{
  event.preventDefault();
  if(!chapterPending)return;
  if(chapterDraft.length>=chapterLimit){chapterStatus.textContent='Keep up to 12 chapters per draft. Remove one to continue.';return;}
  if(chapterDraft.some(chapter=>chapter.host===chapterPending.host && chapter.text===chapterPending.text)){
    chapterStatus.textContent='This exact passage is already in the draft.';return;
  }
  chapterDraft.push({...chapterPending,name:cleanChapterTitle(chapterTitle.value)||'Untitled chapter'});
  clearChapterPreview();
  renderChapters();
  chapterStatus.textContent='Added to this tab’s draft. Nothing downloaded yet.';
  chapterStatus.focus();
});

const escapeOfflineText=text=>text.replace(/[&<>]/gu,character=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[character]));
const chapterStyle=':root{color-scheme:light dark}body{margin:auto;padding:clamp(1rem,4vw,3rem);max-width:64rem;font:1rem/1.65 system-ui,sans-serif;overflow-wrap:anywhere;background:Canvas;color:CanvasText}h1,h2{line-height:1.2}h1{font-size:clamp(1.85rem,6vw,3rem)}nav{border-block:1px solid;padding-block:1rem}ol{padding-inline-start:1.7rem}article{margin-block:3rem}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;tab-size:4}a{color:LinkText}a:focus-visible{outline:2px solid currentColor;outline-offset:4px}a:hover{text-decoration-thickness:.16em}a:visited{color:VisitedText}[id]{scroll-margin-block-start:1.25rem}small{display:block}';
function offlineChapters(draft){
  const links=[],chapters=[];
  for(const [i,chapter] of draft.entries()){
    const id='chapter-'+(i+1);
    const title=escapeOfflineText(chapter.name);
    links.push('<li><a href="#'+id+'" dir="auto">'+title+'</a></li>');
    chapters.push('<article><h2 id="'+id+'" tabindex="-1" dir="auto">'+title+'</h2><small>Source: '+
      escapeOfflineText(chapter.host)+'</small><pre dir="auto">\n'+escapeOfflineText(chapter.text)+'</pre><a href="#contents">Back to contents</a></article>');
  }
  // The first LF after a PRE tag is stripped by the HTML parser; inserting it
  // explicitly leaves any actual leading newline in the captured passage intact.
  return '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; base-uri &#39;none&#39;; form-action &#39;none&#39;">'+
    '<title>MediaForge chapter collection</title><style>'+chapterStyle+'</style></head><body><main>'+
    '<header><h1>Chapter collection</h1><p>Saved passages for offline reading.</p></header>'+
    '<nav aria-labelledby="contents"><h2 id="contents" tabindex="-1">Contents</h2><ol>'+links.join('')+'</ol></nav>'+
    chapters.join('\n')+'</main></body></html>\n';
}

let chapterSaving=false;
async function saveLocalBlob(blob,filename,label){
  const api=globalThis.chrome?.downloads;
  if(typeof api?.download!=='function' || typeof api.search!=='function' ||
     typeof api.onChanged?.addListener!=='function' || typeof api.onChanged?.removeListener!=='function'){
    throw Error('This browser cannot confirm a file save.');
  }
  const href=URL.createObjectURL(blob);
  try {
    const id=await api.download({url:href,filename,saveAs:false,conflictAction:'uniquify'});
    await globalThis.MediaForgeBrowserSave.verify(api,id,{expectedBytes:blob.size,
      canceledMessage:label+' save canceled. You can retry.'});
  } finally {URL.revokeObjectURL(href);}
}
async function downloadLocalChapters(output,type,filename,label,status=chapterStatus){
  if(chapterSaving)return false;
  chapterSaving=true;
  refreshChapterExports();
  status.textContent='Waiting for the browser to confirm the save. The draft remains in this tab.';
  try {
    await saveLocalBlob(output instanceof Blob?output:new Blob([output],{type}),filename,label);
    status.textContent=label+' saved. The draft remains in this tab.';
    return true;
  } catch(error) {
    status.textContent=label+' save not confirmed. '+String(error?.message||error).slice(0,160)+' The draft remains in this tab.';
    return false;
  } finally {
    chapterSaving=false;
    refreshChapterExports();
  }
}

chapterDownload.addEventListener('click',()=>{
  if(!chapterDraft.length)return;
  const output=chapterDraft.map((chapter,i)=>(i+1)+'. '+chapter.name+'\n\n'+chapter.text).join('\n\n---\n\n')+'\n';
  void downloadLocalChapters(output,'text/plain;charset=utf-8','mediaforge-chapters.txt','Chapter text');
});

chapterDownloadHtml.addEventListener('click',()=>{
  if(!chapterDraft.length)return;
  void downloadLocalChapters(offlineChapters(chapterDraft),'text/html;charset=utf-8','mediaforge-chapters.html','Offline reader');
});

import {buildChaptersEpub} from './src/workshop/chapters-epub.mjs';
chapterDownloadEpub.addEventListener('click',()=>{
  if(chapterSaving||!chapterDraft.length)return;
  try {void downloadLocalChapters(buildChaptersEpub(chapterDraft),'application/epub+zip','mediaforge-chapters.epub','Offline EPUB');}
  catch(error){chapterStatus.textContent=error.message+' The draft remains in this tab.';}
});

import {MAX_PROJECT_BYTES,buildChapterProject,mergeChapterProject} from './src/workshop/chapter-project.mjs';
const projectFile=document.getElementById('chapter-project-file');
const projectStatus=document.getElementById('chapter-project-status');
const projectCancel=document.getElementById('chapter-project-cancel');
const projectAdd=document.getElementById('chapter-project-add');
const projectRows=document.getElementById('chapter-project-rows');
let projectJob=null,projectReview=null;
function clearProjectReview(){
  projectJob?.cancel();projectJob=null;projectReview=null;
  projectRows.replaceChildren();
  projectAdd.hidden=true;projectCancel.hidden=true;
}
chapterProjectSave.addEventListener('click',()=>{
  if(chapterSaving||!chapterDraft.length)return;
  try {void downloadLocalChapters(buildChapterProject(chapterDraft),'application/json;charset=utf-8','mediaforge-chapter-project.json','Chapter project',projectStatus);}
  catch(error){projectStatus.textContent=error.message+' The draft remains in this tab.';}
});
projectFile.addEventListener('change',async()=>{
  const file=projectFile.files[0];
  clearProjectReview();projectFile.value='';
  if(!file){projectStatus.textContent='No file selected. The draft is unchanged.';return;}
  if(!file.size||file.size>MAX_PROJECT_BYTES){
    projectStatus.textContent='Choose a nonempty chapter project under 2.5 MB. The draft is unchanged.';return;
  }
  let worker;
  try {worker=new Worker(new URL('./src/workshop/chapter-project-worker.mjs',import.meta.url),{type:'module'});}
  catch {projectStatus.textContent='Could not start the project review. The draft is unchanged.';return;}
  projectStatus.textContent='Reviewing only the selected file.';
  projectCancel.hidden=false;
  const job=projectJob=runOneShotWorker(worker,file,8000);
  const answer=await job.result;
  if(projectJob!==job)return;
  projectJob=null;
  if(answer.state!=='message'||!answer.data?.ok){
    clearProjectReview();
    projectStatus.textContent=answer.state==='deadline'?'Project review timed out. Select the file to retry.':answer.data?.message||'Could not review the project. The draft is unchanged.';
    return;
  }
  projectReview=answer.data.chapters;
  for(const chapter of projectReview){
    const row=element('li',''),detail=element('details','');
    detail.append(element('summary',chapter.name),element('p','From '+chapter.host));
    detail.addEventListener('toggle',()=>{
      const text=detail.querySelector('pre');
      if(detail.open&&!text){
        const preview=element('pre',chapter.text);
        preview.tabIndex=0;preview.setAttribute('aria-label','Reviewed chapter text');
        detail.append(preview);
      }
      else if(!detail.open&&text)text.remove();
    });
    row.append(detail);projectRows.append(row);
  }
  projectAdd.hidden=false;
  projectStatus.textContent=projectReview.length+' chapters ready to review. Nothing was added.';
});
projectCancel.addEventListener('click',()=>{
  clearProjectReview();projectStatus.textContent='Project review discarded. The draft is unchanged.';projectFile.focus();
});
document.getElementById('chapter-project').addEventListener('toggle',event=>{
  if(!event.currentTarget.open&&(projectReview||projectJob)){
    clearProjectReview();projectStatus.textContent='Project review discarded. The draft is unchanged.';
  }
});
projectAdd.addEventListener('click',()=>{
  if(!projectReview)return;
  try{
    const merged=mergeChapterProject(chapterDraft,projectReview);
    chapterDraft.splice(0,chapterDraft.length,...merged.chapters);
    clearProjectReview();renderChapters();
    projectStatus.textContent=merged.added+' added, '+merged.skipped+' exact duplicates skipped. Existing chapters stayed in order.';
    projectStatus.focus();
  }catch(error){projectStatus.textContent=error.message;}
});

import {SAVED_KEY,SAVED_BACKUP_BYTES,readSaved,setSaved,savedListingKey,manualSavedListing,buildSavedBackup,previewSavedBackup,restoreSavedBackup} from './src/workshop/catalog-saved.mjs';
const remoteForm=document.getElementById('catalog-remote-form');
const remoteProvider=document.getElementById('catalog-remote-provider');
const catalogProviders=Object.freeze({greasyfork:'Greasy Fork',scriptcat:'ScriptCat',github:'GitHub',gitlab:'GitLab',codeberg:'Codeberg',openuserjs:'OpenUserJS',gist:'GitHub Gists',both:'Greasy Fork and ScriptCat',all:'all five catalogs'});
const isRepository=source=>['github','gitlab','codeberg'].includes(source);
const providerName=()=>catalogProviders[remoteProvider.value]||catalogProviders.greasyfork;
const remoteQuery=document.getElementById('catalog-remote-query');
const remoteCancel=document.getElementById('catalog-remote-cancel');
const remoteStatus=document.getElementById('catalog-remote-status');
const remoteRows=document.getElementById('catalog-remote-rows');
let catalogWorker=null;
const savedPanel=document.getElementById('saved-catalog');
const savedRows=document.getElementById('saved-catalog-rows');
const savedSearch=document.getElementById('saved-catalog-search');
const savedStatus=document.getElementById('saved-catalog-status');
const savedActionStatus=document.getElementById('catalog-save-status');
const savedBackupDownload=document.getElementById('saved-catalog-export');
const savedBackupDownloadStatus=document.getElementById('saved-catalog-export-status');
const savedBackupFile=document.getElementById('saved-catalog-import');
const savedBackupStatus=document.getElementById('saved-catalog-backup-status');
const savedBackupRestore=document.getElementById('saved-catalog-restore');
const savedBackupDiscard=document.getElementById('saved-catalog-discard');
const savedBackupRows=document.getElementById('saved-catalog-review');
let savedCache=[],savedMetadataJob=null,savedReadFailed=false;
let savedBackupPreview=null,savedBackupRevision=0,savedBackupWriting=false;
const savedRowViews=new Map();
const visibleSavedRows=()=>[...savedRows.children].filter(row=>!row.hidden);
const savedFilterWords=()=>savedSearch.value.toLowerCase().trim().split(/\s+/u).filter(Boolean);
function applySavedFilter(){
  const words=savedFilterWords();
  let visible=0;
  for(const row of savedCache){
    const view=savedRowViews.get(row.url);
    if(!view)continue;
    const searchable=(row.name+' '+catalogProviders[row.source]).toLowerCase();
    view.node.hidden=!words.every(word=>searchable.includes(word));
    if(!view.node.hidden)visible++;
  }
  savedStatus.textContent=savedReadFailed?'Saved listings could not be read. No changes were made.':words.length?
    (visible?visible+' of '+savedCache.length+' saved listings.':'No saved listings match this filter.'):
    savedCache.length?savedCache.length+' saved '+(savedCache.length===1?'listing.':'listings.'):'No saved listings yet.';
}
savedSearch.addEventListener('input',applySavedFilter);
function focusSavedAfter(index){
  const visible=visibleSavedRows();
  (visible[Math.min(index,visible.length-1)]?.querySelector('button[data-remove-saved]')||
    (savedFilterWords().length?savedSearch:savedPanel.querySelector('summary'))).focus();
}
function finishSavedMetadata(job,message,details){
  if(savedMetadataJob!==job)return;
  savedMetadataJob=null;
  job.worker?.terminate();
  clearTimeout(job.timer);
  job.button.textContent='Check OpenUserJS metadata';
  job.button.setAttribute('aria-label','Check OpenUserJS metadata for '+job.name);
  job.status.textContent=message;
  if(details){
    const fields=[
      ['Public name',details.name],
      ['Declared version',details.version||'Unavailable'],
      ['Declared license',details.license||'Unavailable'],
      ['Description',details.description||'Unavailable'],
    ];
    job.rows.replaceChildren(...fields.map(([label,value])=>element('li',label+': '+value)));
  }
}
function cancelSavedMetadata(){
  if(savedMetadataJob)finishSavedMetadata(savedMetadataJob,'Stopped waiting. A request already sent cannot be recalled.');
}
function requestSavedMetadata(row,button,status,rows){
  if(savedMetadataJob?.button===button){cancelSavedMetadata();return;}
  cancelSavedMetadata();
  const job=savedMetadataJob={name:row.name,button,status,rows};
  rows.replaceChildren();
  status.textContent='Checking public OpenUserJS metadata. No script is downloaded.';
  button.textContent='Cancel metadata check';
  button.setAttribute('aria-label','Cancel OpenUserJS metadata check for '+row.name);
  try{
    const worker=new Worker(new URL('./src/workshop/catalog-search-worker.mjs',import.meta.url),{type:'module'});
    job.worker=worker;
    job.timer=setTimeout(()=>finishSavedMetadata(job,'Metadata check timed out. You can retry.'),10000);
    worker.onmessage=({data})=>finishSavedMetadata(job,data?.ok===true?
      'OpenUserJS metadata only. This does not verify compatibility or safety.':
      String(data?.message||'Metadata check failed. You can retry.'),data?.ok===true?data.metadata:null);
    worker.onerror=()=>finishSavedMetadata(job,'Metadata check failed. You can retry.');
    worker.postMessage({type:'openuserjs-metadata',url:row.url});
  }catch {finishSavedMetadata(job,'Metadata check could not start. You can retry.');}
}
function refreshSaved(rows,readFailed=false){
  savedCache=rows;
  savedReadFailed=readFailed;
  savedBackupDownload.disabled=savedBackupWriting||savedReadFailed||rows.length===0;
  const urls=new Set(rows.map(row=>row.url));
  const keys=new Set(rows.map(row=>savedListingKey(row.url)));
  for(const button of remoteRows.querySelectorAll('[data-save-url]')){
    const saved=keys.has(savedListingKey(button.dataset.saveUrl));
    button.setAttribute('aria-pressed',String(saved));
    button.textContent=saved?'Saved':'Save listing';
  }
  if(!savedPanel.open)return;
  const active=document.activeElement;
  const activeRow=active?.closest('#saved-catalog-rows > li');
  const previousIndex=activeRow?visibleSavedRows().indexOf(activeRow):-1;
  // Retain controls and in-flight metadata for unaffected listings, including
  // edits arriving from another Workshop tab. Remove stale rows before placing
  // new ones so ordinary insertions/deletions never move surviving controls.
  for(const [url,view] of savedRowViews){
    if(urls.has(url))continue;
    if(savedMetadataJob&&view.node.contains(savedMetadataJob.button))cancelSavedMetadata();
    view.node.remove();
    savedRowViews.delete(url);
  }
  const nodes=rows.map(row=>{
    const details=catalogProviders[row.source]+(row.manual?' - added by you; not verified':'');
    const existing=savedRowViews.get(row.url);
    if(existing&&existing.name===row.name&&existing.details===details)return existing.node;
    if(existing){
      if(savedMetadataJob&&existing.node.contains(savedMetadataJob.button))cancelSavedMetadata();
      existing.node.remove();
    }
    const li=element('li',''),link=element('a',row.name);
    link.href=row.url;link.target='_blank';link.rel='noopener noreferrer';
    const remove=element('button','Remove saved listing');
    remove.type='button';remove.className='button button-quiet';remove.dataset.removeSaved='';
    remove.setAttribute('aria-label','Remove saved '+row.name);
    remove.addEventListener('click',()=>changeSaved(row,remove,false));
    li.append(link,element('p',details),remove);
    if(row.source==='openuserjs'){
      const button=element('button','Check OpenUserJS metadata');
      button.type='button';button.className='button button-quiet';
      button.setAttribute('aria-label','Check OpenUserJS metadata for '+row.name);
      const status=element('p',''),metadata=element('ul','');
      status.setAttribute('role','status');
      metadata.className='local-library-rows';
      button.addEventListener('click',event=>{
        if(event.isTrusted)requestSavedMetadata(row,button,status,metadata);
      });
      li.append(button,status,metadata);
    }
    savedRowViews.set(row.url,{node:li,name:row.name,details});
    return li;
  });
  let before=savedRows.firstElementChild;
  for(const node of nodes){
    if(node===before)before=before.nextElementSibling;
    else savedRows.insertBefore(node,before);
  }
  applySavedFilter();
  if(activeRow&&document.activeElement!==active){
    if(active.isConnected&&!activeRow.hidden)active.focus();
    else focusSavedAfter(previousIndex);
  }
}
function readSavedUI(){
  try {refreshSaved(readSaved(localStorage));}
  catch {refreshSaved([],true);}
}
function clearSavedBackupReview(){
  savedBackupPreview=null;
  savedBackupRevision++;
  savedBackupRestore.hidden=savedBackupDiscard.hidden=true;
  savedBackupRows.replaceChildren();
}
savedBackupDownload.addEventListener('click',async event=>{
  if(!event.isTrusted||savedBackupWriting)return;
  savedBackupWriting=true;
  savedBackupDownload.disabled=true;
  try{
    const output=buildSavedBackup(localStorage);
    savedBackupDownloadStatus.textContent='Waiting for the browser to confirm the backup.';
    await saveLocalBlob(new Blob([output],{type:'application/json;charset=utf-8'}),
      'mediaforge-saved-listings.json','Saved-listings backup');
    savedBackupDownloadStatus.textContent='Saved-listings backup saved. All saved links are included.';
  }catch(error){
    savedBackupDownloadStatus.textContent='Backup not confirmed. '+String(error?.message||error).slice(0,150);
  }finally{
    savedBackupWriting=false;
    savedBackupDownload.disabled=savedReadFailed||!savedCache.length;
  }
});
savedBackupFile.addEventListener('change',async()=>{
  const file=savedBackupFile.files[0];
  savedBackupFile.value='';
  clearSavedBackupReview();
  const revision=savedBackupRevision;
  if(!file){savedBackupStatus.textContent='No file selected. Saved listings are unchanged.';return;}
  if(!file.size||file.size>SAVED_BACKUP_BYTES){
    savedBackupStatus.textContent='Choose a nonempty saved-listings backup under 150 KB.';
    return;
  }
  savedBackupStatus.textContent='Reading the selected backup locally.';
  try{
    const rows=previewSavedBackup(new Uint8Array(await file.arrayBuffer()));
    if(revision!==savedBackupRevision)return;
    savedBackupPreview=rows;
    savedBackupRows.replaceChildren(...rows.map(({name,source,url})=>{
      const row=element('li','');
      row.append(element('strong',name),element('p',catalogProviders[source]),element('code',url));
      return row;
    }));
    savedBackupRestore.hidden=savedBackupDiscard.hidden=false;
    savedBackupStatus.textContent=rows.length+' '+(rows.length===1?'listing':'listings')+
      ' ready to review. Nothing has been added or opened.';
  }catch(error){
    if(revision===savedBackupRevision)
      savedBackupStatus.textContent=String(error?.message||error).slice(0,160)+' Saved listings are unchanged.';
  }
});
savedBackupDiscard.addEventListener('click',()=>{
  clearSavedBackupReview();
  savedBackupStatus.textContent='Backup review discarded. Saved listings are unchanged.';
  savedBackupStatus.focus();
});
savedBackupRestore.addEventListener('click',async event=>{
  const reviewed=savedBackupPreview;
  if(!event.isTrusted||!reviewed||savedBackupRestore.disabled)return;
  savedBackupFile.disabled=savedBackupRestore.disabled=savedBackupDiscard.disabled=true;
  try{
    const commit=()=>restoreSavedBackup(localStorage,reviewed);
    const result=navigator.locks?.request?await navigator.locks.request(SAVED_KEY,commit):commit();
    clearSavedBackupReview();
    refreshSaved(result.rows);
    savedBackupStatus.textContent=result.added+' added, '+result.skipped+' already saved. Existing names and order kept.';
  }catch(error){
    savedBackupStatus.textContent=String(error?.message||error).slice(0,160)+' You can retry this review.';
  }finally{
    savedBackupFile.disabled=savedBackupRestore.disabled=savedBackupDiscard.disabled=false;
    savedBackupStatus.focus();
  }
});
async function changeSaved(row,button,wanted){
  const fromShelf=savedPanel.contains(button), focused=button===document.activeElement;
  const index=fromShelf?visibleSavedRows().indexOf(button.closest('li')):-1;
  button.disabled=true;
  try{
    const update=()=>setSaved(localStorage,row,wanted);
    const result=navigator.locks?.request?await navigator.locks.request(SAVED_KEY,update):update();
    refreshSaved(result.rows);
    const message=(result.saved?'Saved ':'Removed ')+row.name+'.';
    savedActionStatus.textContent=message;
    if(fromShelf){
      savedStatus.textContent=message+' '+savedStatus.textContent;
      if(focused&&(document.activeElement===document.body||document.activeElement===button)){
        focusSavedAfter(index);
      }
    }
  }catch(error){
    savedActionStatus.textContent=String(error?.message||'Saved listings could not be changed.').slice(0,120);
  }finally{
    button.disabled=false;
    if(focused&&button.isConnected&&document.activeElement===document.body)button.focus();
  }
}
const savedLinkForm=document.getElementById('saved-link-form');
const savedLinkName=document.getElementById('saved-link-name');
const savedLinkUrl=document.getElementById('saved-link-url');
const savedLinkStatus=document.getElementById('saved-link-status');
savedLinkForm.addEventListener('input',()=>{savedLinkStatus.textContent='';});
savedLinkForm.addEventListener('submit',async event=>{
  event.preventDefault();
  const submit=savedLinkForm.querySelector('button');
  if(submit.disabled)return;
  const inputName=savedLinkName.value,inputUrl=savedLinkUrl.value;
  submit.disabled=true;
  try{
    const row=manualSavedListing(inputName,inputUrl);
    const save=()=>setSaved(localStorage,row,true);
    const result=navigator.locks?.request?await navigator.locks.request(SAVED_KEY,save):save();
    refreshSaved(result.rows);
    savedLinkStatus.textContent=result.changed?'Link saved locally. Nothing was opened.':'This link is already saved. The original name was kept.';
    if(result.changed&&savedLinkName.value===inputName&&savedLinkUrl.value===inputUrl)savedLinkForm.reset();
  }catch(error){savedLinkStatus.textContent=String(error?.message||'This link could not be saved.').slice(0,140);}
  finally{submit.disabled=false;}
});
savedPanel.addEventListener('toggle',()=>{if(savedPanel.open)readSavedUI();else cancelSavedMetadata();});
window.addEventListener('storage',event=>{if(event.key===SAVED_KEY||event.key===null)readSavedUI();});
readSavedUI();
remoteProvider.addEventListener('change',()=>{
  stopRemoteCatalog();resetHistory();remoteRows.replaceChildren();remoteStatus.textContent='';
  document.getElementById('catalog-remote-query-label').textContent=providerName()+' search words';
  document.getElementById('catalog-remote-submit').textContent='Search '+providerName();
  document.getElementById('catalog-remote-disclosure').textContent=remoteProvider.value==='all'?
    'This search sends the submitted words to Greasy Fork, ScriptCat, GitHub, GitLab, and Codeberg. Listings and repositories stay separate. No script is downloaded, installed, or run.':
    remoteProvider.value==='both'?
    'This search sends the submitted words to both Greasy Fork and ScriptCat. Results keep their listing sources. No script is downloaded, installed, or run.':
    'An explicit search sends these words only to the selected catalog. It loads public listings only. Nothing is downloaded, installed, or run.';
});
function stopRemoteCatalog(){
  catalogWorker?.terminate();catalogWorker=null;remoteCancel.hidden=true;
}
remoteCancel.addEventListener('click',()=>{
  stopRemoteCatalog();remoteStatus.textContent='Stopped waiting. A search already sent cannot be recalled.';remoteQuery.focus();
});
remoteQuery.addEventListener('input',()=>{
  stopRemoteCatalog();remoteRows.replaceChildren();remoteStatus.textContent='';
});
document.getElementById('catalog-remote').addEventListener('toggle',event=>{
  if(!event.currentTarget.open){cancelSavedMetadata();if(catalogWorker){stopRemoteCatalog();remoteStatus.textContent='Search canceled.';}}
});
window.addEventListener('pagehide',()=>{stopRemoteCatalog();cancelSavedMetadata();});
function appendCatalogRows(source,rows){
  const provider=catalogProviders[source];
  if(!provider||Object.hasOwn(catalogGroups,source))return;
  for(const row of rows){
      const item=element('li',''), name=element('strong',row.name);
      const byline=element('p',provider+(row.authors.length?' · '+row.authors.join(', '):'')+(row.version?' · '+row.version:''));
      const review=element('a',(isRepository(source)?'Review repository on ':'Review listing on ')+provider);
      review.href=row.url;review.target='_blank';review.rel='noopener noreferrer';
      const key=savedListingKey(row.url);
      const saved=savedCache.some(entry=>savedListingKey(entry.url)===key);
      const save=element('button',saved?'Saved':'Save listing');
      save.type='button';save.className='button button-quiet';save.dataset.saveUrl=row.url;
      save.setAttribute('aria-label','Save '+row.name);save.setAttribute('aria-pressed',String(saved));
      save.addEventListener('click',()=>changeSaved({source,name:row.name,url:row.url},save,save.getAttribute('aria-pressed')!=='true'));
      item.append(name,byline,element('p',row.description),review,save);
      if(isRepository(source)){
        item.append(element('p',row.license?provider+' reports repository license: '+row.license:'Repository license not reported.'));
        if(row.archived)item.append(element('p','Repository archived on '+provider+'.'));
      }
      if(row.slug||source==='scriptcat'||source==='github'){
        const history=element('button',source==='scriptcat'?'Check ScriptCat versions':source==='github'?'Check GitHub releases':'Check revision history');
        history.type='button';history.className='button button-quiet';
        history.setAttribute('aria-controls','catalog-history');
        history.addEventListener('click',()=>source==='github'?checkListingHistory(row,history,null,source):checkFromSearch(row,history,source));
        item.append(history);
      }
      remoteRows.append(item);
    }
}
remoteForm.addEventListener('submit',event=>{
  event.preventDefault();stopRemoteCatalog();remoteRows.replaceChildren();
  const query=remoteQuery.value.trim(),source=remoteProvider.value,provider=providerName();
  const groupSources=Object.hasOwn(catalogGroups,source)?catalogGroups[source]:null;
  if(query.length<2||query.length>80){remoteStatus.textContent='Enter 2 to 80 search characters.';return;}
  let worker;
  try {
    worker=new Worker(new URL('./src/workshop/catalog-search-worker.mjs',import.meta.url),{type:'module'});
  } catch {remoteStatus.textContent='The catalog search could not start. Try again.';return;}
  catalogWorker=worker;remoteCancel.hidden=false;
  remoteStatus.textContent='Searching '+provider+'…';
  const progress=new Map();
  function addCatalogGroup(group){
    if(!groupSources?.includes(group?.source)||progress.has(group.source))return;
    const label=catalogProviders[group.source];
    if(Array.isArray(group.rows)){
      appendCatalogRows(group.source,group.rows);
      const count=group.rows.length;
      const noun=isRepository(group.source)?(count===1?'repository':'repositories'):(count===1?'listing':'listings');
      progress.set(group.source,label+': '+count+' public '+noun+'.');
    }else progress.set(group.source,label+': '+(group.error||'Search unavailable.'));
  }
  function finish(reply){
    if(catalogWorker!==worker)return;
    const wasCancel=document.activeElement===remoteCancel;
    stopRemoteCatalog();
    if(wasCancel)remoteQuery.focus();
    if(groupSources&&reply?.ok===true&&Array.isArray(reply.groups)){
      for(const group of reply.groups)addCatalogGroup(group);
      const messages=groupSources.map(key=>progress.get(key)).filter(Boolean);
      remoteStatus.textContent=messages.length?messages.join(' ')+' Review the source before installing.':'No catalog result was available.';
      return;
    }
    if(reply?.ok!==true || !Array.isArray(reply.rows)){
      const interruption=reply?.message || 'The catalog search did not finish.';
      remoteStatus.textContent=groupSources&&progress.size?
        [...progress.values()].join(' ')+' '+interruption+' Results already shown are kept.':
        reply?.message || 'Could not read the '+provider+' catalog.';
      return;
    }
    appendCatalogRows(source,reply.rows);
    const noun=isRepository(source)?(reply.rows.length===1?'repository':'repositories'):(reply.rows.length===1?'listing':'listings');
    remoteStatus.textContent=reply.rows.length ? reply.rows.length+' public '+noun+' for \u201c'+query+'\u201d. Review before installing any script.' :
      'No public '+noun+' matched \u201c'+query+'\u201d.';
  }
  worker.addEventListener('message',event=>{
    if(catalogWorker!==worker)return;
    if(groupSources&&event.data?.kind==='catalog-group'){
      addCatalogGroup(event.data.group);
      const waiting=groupSources.filter(key=>!progress.has(key)).map(key=>catalogProviders[key]);
      if(waiting.length)remoteStatus.textContent=[...progress.values()].join(' ')+' Still waiting for '+waiting.join(', ')+'.';
    }else finish(event.data);
  });
  worker.addEventListener('error',()=>finish(null),{once:true});
  worker.addEventListener('messageerror',()=>finish(null),{once:true});
  try {worker.postMessage(source==='greasyfork'?query:{type:source,query});} catch {finish(null);}
});

const nextFind=document.getElementById('chapter-next-find');
const nextSelector=document.getElementById('chapter-next-selector');
const nextReview=document.getElementById('chapter-next-review');
const nextStatus=document.getElementById('chapter-next-status');
const nextDestination=document.getElementById('chapter-next-destination');
const nextOpen=document.getElementById('chapter-next-open');
const nextPreview=document.getElementById('chapter-next-preview');
const nextStop=document.getElementById('chapter-next-stop');
let nextChoice=null,nextPreviewJob=null;
let nextRuleExample=null;
const supportsNextPreview=Boolean(chrome.tabs?.onUpdated?.addListener&&chrome.tabs?.onUpdated?.removeListener&&
  chrome.tabs?.onRemoved?.addListener&&chrome.tabs?.onRemoved?.removeListener);
nextPreview.hidden=!supportsNextPreview;
nextFind.hidden=selectionTab===null;
document.getElementById('chapter-next-custom').hidden=selectionTab===null;
if(selectionTab===null)nextStatus.textContent='Open Workshop from the source tab to review its next-page link.';
function clearNextPage(){nextChoice=null;nextReview.hidden=true;nextDestination.textContent='';}
nextSelector.addEventListener('input',()=>{
  nextRuleExample=null;
  clearNextPage();
  nextStatus.textContent='Link selector changed. Check the page again before opening anything.';
});
function stageNextLinkExample(rule){
  if(nextPreviewJob||nextFind.disabled)return;
  clearNextPage();
  nextRuleExample=rule.example;
  nextSelector.value=rule.selector;
  const custom=document.getElementById('chapter-next-custom');
  custom.open=true;
  document.getElementById('chapter-export').open=true;
  document.getElementById('chapter-navigation').open=true;
  nextStatus.textContent='Selector staged for '+rule.example+'. Check the open source tab before navigating.';
  nextFind.focus();
}
nextFind.addEventListener('click',async()=>{
  if(selectionTab===null)return;
  const selector=nextSelector.value.trim();
  const expectedExample=nextRuleExample;
  clearNextPage();nextFind.disabled=true;
  nextStatus.textContent=selector?'Checking whether the visible links share one destination.':'Checking the declared next link on the source page.';
  try {
    const reply=await chrome.tabs.sendMessage(selectionTab,{type:'mfgx:reviewedNextPage',selector,
      ...(expectedExample?{expectedExample}:{})},{frameId:0});
    if(nextSelector.value.trim()!==selector||nextRuleExample!==expectedExample)return;
    if(reply?.ok!==true){
      nextStatus.textContent={
        'no-next':'This page has no declared next link.',
        'invalid-selector':'Use one simple link ID or class, like #next or a.chapter-next.',
        'selector-not-found':'No visible link matched this selector.',
        'ambiguous-selector':'Visible links match this selector but lead to different addresses. Nothing was opened.',
        'ambiguous':'This page declares more than one next destination. Nothing was opened.',
        'unsupported':'This next link is not an exact, same-site browser destination.',
        'same-page':'The declared next link stays on this page.',
        'complex':'This page is too complex to read reliably. Nothing was opened.',
        'changed':'The source tab is not on the exact example page. Nothing was opened.',
      }[reply?.reason]||'The source tab is unavailable.';
      return;
    }
    if(typeof reply.source!=='string'||typeof reply.target!=='string'||reply.source.length>2048||reply.target.length>2048)throw Error();
    const from=new URL(reply.source),to=new URL(reply.target);
    if(!/^https?:$/.test(from.protocol)||from.origin!==to.origin||from.protocol!==to.protocol||to.username||to.password)throw Error();
    nextChoice={source:from.href,target:to.href,selector};
    nextDestination.textContent=to.href;nextReview.hidden=false;
    nextStatus.textContent='Next destination ready to review. Nothing was opened.';
    nextOpen.focus();
  } catch {nextStatus.textContent='The source tab is unavailable.';}
  finally {nextFind.disabled=false;}
});
document.getElementById('chapter-next-cancel').addEventListener('click',()=>{
  clearNextPage();nextStatus.textContent='Next-page review canceled. Nothing was opened.';nextFind.focus();
});
nextOpen.addEventListener('click',async()=>{
  if(!nextChoice||selectionTab===null)return;
  const choice=nextChoice;clearNextPage();nextFind.disabled=true;
  try {
    const reply=await chrome.tabs.sendMessage(selectionTab,{type:'mfgx:openReviewedNextPage',...choice},{frameId:0});
    nextStatus.textContent=reply?.ok===true?'Asked the source tab to open the reviewed page.':'The page or next link changed. Check it again before opening.';
  } catch {nextStatus.textContent='Could not confirm navigation. Check the source tab.';}
  finally {nextFind.disabled=false;nextFind.focus();}
});

function watchReviewedNext(tabId,choice){
  let resolve,finished=false;
  const ready=new Promise(done=>{resolve=done;});
  function finish(state){
    if(finished)return;
    finished=true;
    chrome.tabs.onUpdated.removeListener(updated);
    chrome.tabs.onRemoved.removeListener(removed);
    resolve(state);
  }
  function updated(id,change,tab){
    if(id!==tabId||change.status!=='complete'||tab?.status!=='complete')return;
    if(tab.url===choice.target)finish('arrived');
    else if(tab.url&&tab.url!==choice.source)finish('different');
  }
  function removed(id){if(id===tabId)finish('closed');}
  chrome.tabs.onUpdated.addListener(updated);
  chrome.tabs.onRemoved.addListener(removed);
  return {ready,stop:()=>finish('canceled')};
}
nextPreview.addEventListener('click',async()=>{
  if(!nextChoice||selectionTab===null||!supportsNextPreview||nextPreviewJob)return;
  if(chapterPending||articleRead.disabled){
    nextStatus.textContent='Finish the current chapter review before previewing another article.';
    return;
  }
  const choice=nextChoice;
  clearNextPage();nextFind.disabled=chapterRead.disabled=articleRead.disabled=true;
  let job,timer,showed=false;
  try {
    // Register before dispatch so fast cached page loads can't race the observer.
    const watch=watchReviewedNext(selectionTab,choice);
    let interrupt;
    const interrupted=new Promise(resolve=>{interrupt=resolve;});
    job=nextPreviewJob={watch,interrupt,stopped:false};nextStop.hidden=false;
    const bounded=promise=>Promise.race([promise,interrupted]);
    timer=setTimeout(()=>stopNextPreview(true),12000);
    nextStatus.textContent='Opening the reviewed page and waiting for its article. Nothing will be added automatically.';
    const navigation=await bounded(chrome.tabs.sendMessage(selectionTab,{type:'mfgx:openReviewedNextPage',...choice},{frameId:0}));
    if(job.stopped)return;
    if(navigation?.ok!==true){
      nextStatus.textContent='The page or next link changed. Check it again before opening.';
      return;
    }
    const state=await watch.ready;
    if(job.stopped)return;
    if(state!=='arrived'){
      nextStatus.textContent={
        different:'The site opened a different address. No article was captured.',
        closed:'The source tab closed. No article was captured.',
      }[state]||'No article was captured.';
      return;
    }
    const r=await bounded(chrome.tabs.sendMessage(selectionTab,{type:'mfgx:reviewedReadableArticle',expectedDocument:choice.target},{frameId:0}));
    if(job.stopped)return;
    showed=showChapterReview(r,true);
    nextStatus.textContent=showed?'Next article ready to review. Nothing was added.':'The reviewed page opened. Nothing was added.';
  } catch {
    if(!job?.stopped)nextStatus.textContent='Could not confirm the next article. Check the source tab; your draft is unchanged.';
  }finally{
    clearTimeout(timer);
    job?.watch.stop();nextPreviewJob=null;nextStop.hidden=true;
    nextFind.disabled=chapterRead.disabled=articleRead.disabled=false;
    if(!showed)nextFind.focus();
  }
});
function stopNextPreview(timedOut=false){
  const job=nextPreviewJob;
  if(!job||job.stopped)return;
  job.stopped=true;
  job.watch.stop();
  job.interrupt(null);
  nextStatus.textContent=timedOut?'The reviewed article was not ready in time. Your draft is unchanged.':
    'Stopped waiting for the article. The page may still open; your draft is unchanged.';
}
nextStop.addEventListener('click',()=>stopNextPreview());
window.addEventListener('pagehide',()=>stopNextPreview());

const historyPanel=document.getElementById('catalog-history');
const historyTitle=document.getElementById('catalog-history-title');
const historyStatus=document.getElementById('catalog-history-status');
const historyRows=document.getElementById('catalog-history-rows');
const historyCancel=document.getElementById('catalog-history-cancel');
const followAction=document.getElementById('catalog-history-follow-action');
const followStatus=document.getElementById('catalog-history-follow-status');
let historyJob=null,historyTrigger=null,historyChoice=0;
function stopHistory(){
  historyJob?.cancel();historyJob=null;historyCancel.hidden=true;
}
function resetHistory(){
  ++historyChoice;
  stopHistory();historyPanel.hidden=true;historyRows.replaceChildren();historyTrigger=null;
  followAction.replaceChildren();followStatus.textContent='';
}
historyCancel.addEventListener('click',()=>{
  stopHistory();historyStatus.textContent='Stopped waiting. A request already sent cannot be recalled.';historyTrigger?.focus();
});
remoteQuery.addEventListener('input',resetHistory);
remoteForm.addEventListener('submit',resetHistory);
document.getElementById('catalog-remote').addEventListener('toggle',event=>{
  if(!event.currentTarget.open)resetHistory();
});
window.addEventListener('pagehide',stopHistory);

function checkListingHistory(listing,trigger,follow=null,source='greasyfork'){
  const scriptCat=source==='scriptcat';
  const github=source==='github';
  const provider=github?'GitHub':scriptCat?'ScriptCat':'Greasy Fork';
  resetHistory();historyTrigger=trigger;historyPanel.hidden=false;
  historyTitle.textContent=listing.name+(github?' · published releases':' · revision history');historyTitle.focus();
  historyStatus.textContent=github?'Checking one page of published GitHub releases.':'Checking '+provider+' for published revisions.';
  let worker;
  try {worker=new Worker(new URL('./src/workshop/catalog-search-worker.mjs',import.meta.url),{type:'module'});}
  catch {historyStatus.textContent='The history check could not start. Try again.';return;}
  const job=historyJob=runOneShotWorker(worker,{type:github?'github-releases':scriptCat?'scriptcat-history':'history',id:listing.id,slug:listing.slug,repository:github?listing.name:undefined},10000);
  historyCancel.hidden=false;
  function finish({state,data:reply}){
    if(historyJob!==job)return;
    const restoreFocus=document.activeElement===historyCancel;
    stopHistory();if(restoreFocus)trigger.focus();
    if(state==='deadline'){
      historyStatus.textContent=provider+' history did not finish. You can retry.';
      return;
    }
    if(reply?.ok!==true||!Array.isArray(reply.history?.rows)){
      historyStatus.textContent=reply?.message||'Could not read '+provider+' revision history.';return;
    }
    const {rows,total,historyUrl}=reply.history;
    historyStatus.textContent=rows.length?
      (total>rows.length?'Showing '+rows.length+' of '+total:rows.length+(rows.length===1?' revision':' revisions'))+' from '+provider+'. No script files downloaded.':
      provider+' returned no published revisions.';
    if(github)historyStatus.textContent=rows.length?
      'Showing '+rows.length+' published releases returned on this page. No release assets or source files downloaded.':
      'GitHub returned no published releases on this page. Tags without a release are not included.';
    else if(!scriptCat)addFollowAction(listing,rows[0],follow,source);
    else if(historyUrl==='https://scriptcat.org/en/script-show-page/'+listing.id+'/version'){
      const stable=rows.find(row=>row.channel==='Stable');
      if(stable)addFollowAction(listing,stable,follow,source);
      else historyStatus.textContent+=' No stable revision in this page of results; your saved baseline was not changed.';
      const versions=element('a','Review version history on ScriptCat');
      versions.href=historyUrl;versions.target='_blank';versions.rel='noopener noreferrer';
      followAction.append(versions);
    }
    for(const row of rows){
      const item=element('li','');
      item.append(element('strong',row.label),element('p',row.date.slice(0,10)+(row.reusedLabel?' — Version label reused':'')));
      if(github){
        item.append(element('p',row.channel));
        const link=element('a','Review '+row.label+' on GitHub');
        link.href=row.url;link.target='_blank';link.rel='noopener noreferrer';item.append(link);
      }else if(scriptCat){
        item.append(element('p',row.channel+' · Revision '+row.revision));
      }else{
        const link=element('a','View revision '+row.revision+' on Greasy Fork');
        link.href=row.url;link.target='_blank';link.rel='noopener noreferrer';
        item.append(link);
      }
      historyRows.append(item);
    }
  }
  void job.result.then(finish);
}

const followsPanel=document.getElementById('catalog-follows');
const followsStatus=document.getElementById('catalog-follows-status');
const followsRows=document.getElementById('catalog-follows-rows');
let followsRead=0;
async function renderFollows(focusId,notice){
  const request=++followsRead;
  let followed;
  try {followed=await listFollows();}
  catch {if(request===followsRead)followsStatus.textContent='Could not read local follows. Reopen to retry.';return;}
  if(request!==followsRead||!followsPanel.open)return;
  followsRows.replaceChildren();
  followsStatus.textContent=notice||(followed.length?'Choose a script to check its history.':'No follows yet. Open a listing’s revision history to follow it.');
  for(const item of followed){
    const row=element('li','');
    const from=item.source==='scriptcat'?' on ScriptCat':'';
    const check=element('button','Check '+item.name+from+' for updates');
    const remove=element('button','Unfollow '+item.name+from);
    check.type='button';remove.type='button';check.className='button button-quiet';remove.className='button button-quiet';
    check.addEventListener('click',()=>checkListingHistory(item,check,item,item.source));
    remove.addEventListener('click',async()=>{
      remove.disabled=true;
      try {
        await removeFollow(item.id,item.revision,item.source);
        if(historyTrigger===check)resetHistory();
        await renderFollows(null,'Removed '+item.name+' from this browser’s follows.');
        followsPanel.querySelector('summary').focus();
      } catch(error) {
        remove.disabled=false;
        followsStatus.textContent=error?.message||'Could not unfollow this script.';
      }
    });
    row.append(element('strong',item.name),element('p','Remembered revision '+item.revision+' · '+item.label),check,remove);
    followsRows.append(row);
    if(item.id===focusId?.id&&item.source===focusId?.source)check.focus();
  }
}
followsPanel.addEventListener('toggle',()=>{
  if(followsPanel.open)void renderFollows();
  else {++followsRead;followsRows.replaceChildren();}
});

async function checkFromSearch(listing,trigger,source='greasyfork'){
  let follow=null;
  const choice=++historyChoice;
  try {follow=(await listFollows()).find(row=>row.id===listing.id&&row.source===source)||null;} catch {}
  if(trigger.isConnected&&document.getElementById('catalog-remote').open&&historyChoice===choice)
    checkListingHistory(listing,trigger,follow,source);
}

function addFollowAction(listing,latest,follow,source){
  if(!latest)return;
  const state=follow?compareFollow(follow,latest):null;
  const notices={
    unchanged:'The latest published revision matches the one you remembered.',
    'same-label':'A newer published revision has the same version label.',
    'new-revision':'A newer published revision is available.',
    different:'The latest listed revision is older than the one you remembered. Your baseline is unchanged.'
  };
  if(state)historyStatus.textContent=notices[state]+' '+historyStatus.textContent;
  if(state==='unchanged'||state==='different')return;
  const stableOnly=source==='scriptcat';
  const remember=element('button',follow?(stableOnly?'Remember newer stable revision':'Remember newer revision'):
    (stableOnly?'Follow stable from revision ':'Follow from revision ')+latest.revision);
  remember.type='button';remember.className='button button-quiet';
  remember.addEventListener('click',async()=>{
    remember.disabled=true;
    try {
      const saved=await rememberRevision(listing,latest,follow?.revision??null,source);
      if(remember.isConnected){
        remember.remove();
        followStatus.textContent='Remembered revision '+saved.revision+' on this browser.';
        if(followsPanel.open)await renderFollows({id:saved.id,source});
        else {followsPanel.open=true;followsPanel.querySelector('summary').focus();}
      }
    } catch(error) {
      if(remember.isConnected){remember.disabled=false;followStatus.textContent=error?.message||'Could not save this follow.';}
    }
  });
  followAction.append(remember);
}

const sourceCompare=document.getElementById('source-diff');
const sourceDiffForm=document.getElementById('source-diff-form');
const sourceBefore=document.getElementById('source-diff-before');
const sourceAfter=document.getElementById('source-diff-after');
const sourceDiffStatus=document.getElementById('source-diff-status');
const sourceDiffRows=document.getElementById('source-diff-rows');
const sourceDiffPage=document.getElementById('source-diff-page');
const sourceDiffClassReview=document.getElementById('source-diff-class-review');
const sourceDiffCancel=document.getElementById('source-diff-cancel');
const sourceDiffSubmit=document.getElementById('source-diff-submit');
let sourceDiffJob=null,finishSourceTiming=null;
const sourceBeforeSaved=document.getElementById('source-diff-before-saved');
const sourceAfterSaved=document.getElementById('source-diff-after-saved');
const sourceDiffLibraryStatus=document.getElementById('source-diff-library-status');
let sourceLibraryGeneration=0;
async function fillSourceChoices(){
  const generation=++sourceLibraryGeneration;
  try {
    const entries=await listLocalCopies();
    if(generation!==sourceLibraryGeneration||!sourceCompare.open)return;
    for(const [select,file] of [[sourceBeforeSaved,sourceBefore],[sourceAfterSaved,sourceAfter]]){
      const current=select.value;
      select.replaceChildren(new Option('Choose a file below',''));
      if(current&&!entries.some(entry=>entry.id===current)){
        const stale=new Option('Removed or unavailable saved revision',current);
        select.add(stale);
      }
      for(const entry of entries)select.add(new Option(storedName(entry)+(entry.version?' · '+entry.version:'')+' · '+entry.id.slice(0,12),entry.id));
      select.value=current;file.disabled=Boolean(select.value);
    }
    sourceDiffLibraryStatus.textContent=entries.length?'Saved revisions are read only when you compare.':'No saved revisions. You can compare files from disk.';
  } catch {
    if(generation===sourceLibraryGeneration&&sourceCompare.open)sourceDiffLibraryStatus.textContent='The saved library is unavailable. You can still compare files from disk.';
  }
}
for(const [select,file] of [[sourceBeforeSaved,sourceBefore],[sourceAfterSaved,sourceAfter]]){
  select.addEventListener('change',()=>{file.disabled=Boolean(select.value);clearSourceDiff();});
}
function stopSourceDiff(outcome='canceled',workerMs=null){
  sourceDiffJob?.cancel();sourceDiffJob=null;
  const finish=finishSourceTiming;finishSourceTiming=null;
  if(finish)finish(outcome,workerMs);
  sourceDiffCancel.hidden=true;
}
function clearSourceDiff(){
  stopSourceDiff();
  sourceDiffRows.replaceChildren();
  sourceDiffClassReview.replaceChildren();
  sourceDiffStatus.textContent='';
}
sourceDiffPage.addEventListener('input',clearSourceDiff);
sourceBefore.addEventListener('change',clearSourceDiff);
sourceAfter.addEventListener('change',clearSourceDiff);
sourceCompare.addEventListener('toggle',()=>{
  if(sourceCompare.open)void fillSourceChoices();
  else {++sourceLibraryGeneration;if(sourceDiffJob)clearSourceDiff();}
});
window.addEventListener('pagehide',()=>stopSourceDiff());
sourceDiffCancel.addEventListener('click',()=>{
  clearSourceDiff();sourceDiffStatus.textContent='Comparison canceled. No files were saved.';
  sourceDiffSubmit.focus();
});
sourceDiffForm.addEventListener('submit',event=>{
  event.preventDefault();clearSourceDiff();
  finishSourceTiming=measured('source-diff');
  const before=sourceBeforeSaved.value?{saved:sourceBeforeSaved.value}:sourceBefore.files[0],
    after=sourceAfterSaved.value?{saved:sourceAfterSaved.value}:sourceAfter.files[0];
  if([before,after].some(file=>!file?.saved&&(!file?.size||file.size>256*1024))){
    stopSourceDiff('refused');sourceDiffStatus.textContent='Choose both complete UTF-8 files up to 256 KiB each.';return;
  }
  let worker;
  try {worker=new Worker(new URL('./src/workshop/source-diff-worker.mjs',import.meta.url),{type:'module'});}
  catch {stopSourceDiff('refused');sourceDiffStatus.textContent='Could not start local comparison. Try again.';return;}
  const job=sourceDiffJob=runOneShotWorker(worker,{before,after,page:sourceDiffPage.value.trim()},7500);
  sourceDiffCancel.hidden=false;
  sourceDiffStatus.textContent='Comparing both files locally…';
  function finish(report){
    if(sourceDiffJob!==job)return;
    const restore=document.activeElement===sourceDiffCancel;
    const completed=report?.state==='same'||(report?.state==='changed'&&Array.isArray(report.rows));
    stopSourceDiff(completed?'complete':'refused',report?.workerMs);if(restore)sourceDiffSubmit.focus();
    if(completed&&report.classReview)showClassReview(report.classReview);
    if(report?.state==='same'){sourceDiffStatus.textContent='No differences in the two UTF-8 files.';return;}
    if(report?.state==='too-complex'){
      sourceDiffStatus.textContent='The changed region is too large for an exact comparison. No partial result was shown.';return;
    }
    if(report?.state!=='changed'||!Array.isArray(report.rows)){
      sourceDiffStatus.textContent=report?.message||'Local comparison failed. Try again.';return;
    }
    const omitted=report.added+report.removed-report.rows.length;
    sourceDiffStatus.textContent=report.added+' added '+(report.added===1?'line':'lines')+', '+report.removed+' removed '+(report.removed===1?'line.':'lines.')+
      (omitted?' Showing the first '+report.rows.length+' changed lines; '+omitted+' more omitted.':'');
    for(const row of report.rows){
      const line=element('li','');
      line.append(element('strong',(row.kind==='added'?'Added line ':'Removed line ')+row.line+' · '+row.ending),
        element('pre',row.text+(row.clipped?' … [line preview shortened]':'')));
      sourceDiffRows.append(line);
    }
  }
  void job.result.then(({state,data})=>finish(state==='deadline'
    ? {message:'Comparison timed out. No partial result was shown. Retry the same files or saved revisions.'}
    : data));
});

function showClassReview(review){
  const labels={
    large:'Class-overlap check unavailable for sources over 64 KiB.',
    unknown:'Class-overlap check unavailable. Both files need supported, exact page declarations and valid classic JavaScript.',
    separate:'The supported declarations do not place both scripts on this page.',
    'same-identity':'These are versions of the same script, not two separate scripts.',
  };
  const results=element('div','');
  results.className='compare-file-evidence';
  results.append(element('strong','Class-overlap check'));
  if(review.state!=='checked')results.append(element('p',labels[review.state]||'Not assessed.'));
  else {
    results.append(element('p',review.total?
      'The sources show '+review.total+' opposite direct class operations on the same target. Review before using both scripts together.':
      'No opposite direct class operations found in the supported forms.'));
    if(review.rows.length){
      const list=element('ul','');
      for(const row of review.rows)list.append(element('li',row.root+' class '+row.name+
        ': current line '+row.current.line+' '+row.current.action+'; proposed line '+row.proposed.line+' '+row.proposed.action+'.'));
      results.append(list);
      if(review.total>review.rows.length)results.append(element('p','Showing the first '+review.rows.length+' findings.'));
    }
  }
  results.append(element('p','Static clue only. It does not show whether either script ran, in which order, or what the page actually did.'));
  sourceDiffClassReview.append(results);
}

import {summarizeWorkshopPermissions,workshopHostPattern,workshopEngineState} from './src/workshop/permission-receipt.mjs';
const permissionCheck=document.getElementById('workshop-permissions-check');
const permissionStatus=document.getElementById('workshop-permissions-status');
const permissionRows=document.getElementById('workshop-permissions-rows');
const permissionPanel=document.getElementById('workshop-permissions');
let permissionGeneration=0;
function clearPermissionReceipt(){
  ++permissionGeneration;permissionStatus.textContent='';permissionRows.replaceChildren();permissionCheck.disabled=false;
}
permissionPanel.addEventListener('toggle',()=>{if(!permissionPanel.open)clearPermissionReceipt();});
permissionCheck.addEventListener('click',async event=>{
  if(!event.isTrusted)return;
  clearPermissionReceipt();
  const generation=permissionGeneration;
  permissionCheck.disabled=true;
  permissionStatus.textContent='Reading browser permissions for this extension.';
  try{
    const manifest=chrome.runtime.getManifest();
    let receipt;
    try {
      if(typeof chrome.permissions?.getAll!=='function')throw Error();
      receipt=summarizeWorkshopPermissions(manifest,await chrome.permissions.getAll());
    }catch{receipt=summarizeWorkshopPermissions(manifest,null);}
    if(generation!==permissionGeneration)return;
    const show=items=>items.length?items.join(', '):'none listed';
    permissionRows.append(element('li','Manifest permissions: '+show(receipt.required)),
      element('li','Optional permissions: '+show(receipt.optional)));
    if(!receipt.granted){
      permissionStatus.textContent='Current browser grants are unavailable. Only manifest declarations are shown.';
      return;
    }
    const coverage={
      'none':'No host access patterns were returned.',
      'all-supported':'Browser grant includes all supported URLs.',
      'all-web':'Browser grant includes all HTTP and HTTPS sites.',
      'limited-patterns':'Browser returned limited host access patterns.',
    }[receipt.webCoverage];
    permissionRows.append(element('li','Current browser permissions: '+show(receipt.granted)),
      element('li',coverage+' Pattern count: '+receipt.originCount+'. Individual origins are not shown.'),
      element('li',receipt.userscripts?'Native userscript permission is granted. This does not mean a script is installed or running.':
        'No native userscript permission was reported for this extension.'));
    permissionStatus.textContent='Current browser grant snapshot. Host access is not evidence of activity on a page.';
  }catch{if(generation===permissionGeneration)permissionStatus.textContent='This extension permission receipt could not be read.';}
  finally{if(generation===permissionGeneration)permissionCheck.disabled=false;}
});

const capabilityPanel=document.getElementById('workshop-capability');
const siteForm=document.getElementById('workshop-site-check');
const siteOrigin=document.getElementById('workshop-site-origin');
const siteStatus=document.getElementById('workshop-site-status');
const engineStatus=document.getElementById('workshop-engine-status');
let siteGeneration=0;
function resetSiteCheck(){++siteGeneration;siteStatus.textContent='';}
function readEngineCapability(){
  try{
    const manifest=chrome.runtime.getManifest();
    let visible=false;
    try{visible=typeof chrome.userScripts?.getScripts==='function';}catch{}
    return workshopEngineState(manifest,visible);
  }catch{return 'unavailable';}
}
function displayEngineCapability(){
  const state=readEngineCapability();
  engineStatus.textContent={
      'not-declared':'Script execution is not part of this build, so it cannot ask to run userscripts. A separately installed reviewed companion has its own browser controls and site grants. Workshop cannot check that companion here.',
      'api-unavailable':'Script capability is declared, but the browser API is unavailable here. Check this extension’s browser controls and support for User Scripts. No access has been requested.',
      'api-visible':'The browser exposes a userscript API here. That does not confirm a site grant, registration, or running script.',
    unavailable:'This browser could not report script capability for the extension.',
  }[state];
}
function discardSiteCheck(){resetSiteCheck();siteOrigin.value='';}
for(const panel of [capabilityPanel,permissionPanel]){
  // A trusted summary activation can close and reopen before queued toggle
  // events run. Clear the entered origin on the actual close action.
  panel.querySelector(':scope > summary').addEventListener('click',event=>{
    if(event.isTrusted&&panel.open)discardSiteCheck();
  });
}
capabilityPanel.addEventListener('toggle',()=>{
  if(capabilityPanel.open)displayEngineCapability();
  else discardSiteCheck();
});
permissionPanel.addEventListener('toggle',()=>{
  if(!permissionPanel.open)discardSiteCheck();
});
siteOrigin.addEventListener('input',resetSiteCheck);
siteForm.addEventListener('submit',async event=>{
  event.preventDefault();
  if(!event.isTrusted)return;
  resetSiteCheck();
  const generation=siteGeneration;
  let pattern;
  try{pattern=workshopHostPattern(siteOrigin.value);}
  catch(error){siteStatus.textContent=error.message;return;}
  siteStatus.textContent='Checking the browser’s reported access.';
  let timer;
  try{
    if(typeof chrome.permissions?.contains!=='function')throw Error();
    const answer=await Promise.race([chrome.permissions.contains({origins:[pattern]}),
      new Promise(resolve=>{timer=setTimeout(()=>resolve(null),4000);})]);
    if(typeof answer!=='boolean')throw Error();
    if(generation===siteGeneration)siteStatus.textContent=answer?
      'The browser reports host permission for this origin. This does not mean a script can run here.':
      'The browser does not report host permission for this origin. No access was requested.';
  }catch{
    if(generation===siteGeneration)siteStatus.textContent='The browser could not verify reported access for this origin. No access was requested.';
  }finally{clearTimeout(timer);}
});

const editorFile=document.getElementById('source-editor-file');
const editorPanel=document.getElementById('source-editor-draft');
const editorText=document.getElementById('source-editor-text');
const editorEndings=document.getElementById('source-editor-endings');
const editorStatus=document.getElementById('source-editor-status');
const editorSave=document.getElementById('source-editor-save');
const editorDiscard=document.getElementById('source-editor-discard');
const editorDownload=document.getElementById('source-editor-download');
let sourceDraft, lastSavedDraft, editorGeneration=0, draftLeaveGuardActive=false;
const editorSummary=document.getElementById('source-editor');
function showEditorDraft(draft,provenance){
  clearDraftReview();clearDraftSyntax();clearCompanionCheck();sourceDraft=draft;lastSavedDraft=undefined;
  editorText.value=draft.normalized;editorEndings.value='preserve';
  syncDraftLeaveGuard();
  editorPanel.hidden=false;editorSummary.open=true;
  const mixed=draft.endings==='mixed'?' Mixed endings require a format choice after editing.':'';
  editorStatus.textContent=provenance+mixed;
  editorText.focus();
}
async function editSavedLocalCopy(entry,button){
  if(editorSave.disabled||hasDraftEdits()){
    editorSummary.open=true;
    editorStatus.textContent=editorSave.disabled?'Finish saving the current draft first.':'The edited draft is still open. Save or discard it before opening another revision.';
    return;
  }
  const generation=++editorGeneration;
  button.disabled=true;
  try {
    const bytes=await readLocalCopy(entry.id);
    if(!(bytes instanceof ArrayBuffer))throw Error('The saved revision was removed. Nothing opened.');
    const fingerprint=await fingerprintLocalBytes(bytes);
    if(fingerprint.id!==entry.id||fingerprint.size!==entry.size)throw Error('The saved revision did not match its fingerprint. Nothing opened.');
    const draft=openSourceDraft(bytes);
    if(generation!==editorGeneration||editorSave.disabled||hasDraftEdits())return;
    editorFile.value='';
    showEditorDraft(draft,'Draft opened from your saved revision '+entry.id.slice(0,12)+'. The saved original is unchanged.');
  } catch(error){if(generation===editorGeneration)sayLocal(error.message);}
  finally{button.disabled=false;}
}
function hasDraftEdits(){
  return Boolean(sourceDraft&&(editorText.value!==sourceDraft.normalized||editorEndings.value!=='preserve')&&
    (editorText.value!==lastSavedDraft?.text||editorEndings.value!==lastSavedDraft?.endings));
}
// No draft is persisted. Ask the browser to protect only actual unsaved edits.
function warnUnsavedDraft(event){
  event.preventDefault();
  event.returnValue=true; // Legacy desktop browser support.
}
function syncDraftLeaveGuard(){
  const needed=hasDraftEdits();
  if(needed===draftLeaveGuardActive)return;
  draftLeaveGuardActive=needed;
  if(needed)window.addEventListener('beforeunload',warnUnsavedDraft);
  else window.removeEventListener('beforeunload',warnUnsavedDraft);
}
editorText.addEventListener('input',syncDraftLeaveGuard);
editorEndings.addEventListener('change',syncDraftLeaveGuard);
function editorSnapshot(){
  return {text:editorText.value,endings:editorEndings.value};
}
function setEditorSaving(busy){
  editorSave.disabled=editorDiscard.disabled=editorFile.disabled=editorDownload.disabled=busy;
}
function rememberEditorSave(snapshot){
  lastSavedDraft=snapshot;
  syncDraftLeaveGuard();
  if(draftLeaveGuardActive)editorStatus.textContent+=' Newer edits are still unsaved.';
}
editorFile.addEventListener('change',async()=>{
  const selected=editorFile.files[0];
  if(!selected)return;
  if(editorSave.disabled){editorFile.value='';return;}
  if(hasDraftEdits()){editorFile.value='';editorStatus.textContent='The edited draft is still open. Save or discard it before opening another file.';return;}
  const generation=++editorGeneration;
  if(!selected.size||selected.size>DRAFT_LIMIT){editorStatus.textContent='Choose a UTF-8 file between 1 byte and 256 KiB.';return;}
  editorStatus.textContent='Reading the selected file locally.';
  try {
    const draft=openSourceDraft(await selected.arrayBuffer());
    if(generation!==editorGeneration||editorSave.disabled||hasDraftEdits())return;
    showEditorDraft(draft,'Draft opened locally. The original is unchanged.');
  } catch(error){if(generation===editorGeneration)editorStatus.textContent=error.message;}
});
editorDiscard.addEventListener('click',()=>{
  clearDraftReview();clearDraftSyntax();clearCompanionCheck();++editorGeneration;sourceDraft=lastSavedDraft=undefined;
  editorText.value='';editorFile.value='';editorEndings.value='preserve';
  syncDraftLeaveGuard();
  editorPanel.hidden=true;editorStatus.textContent='Draft discarded. No original was changed.';editorFile.focus();
});
editorDownload.addEventListener('click',async()=>{
  if(!sourceDraft||editorSave.disabled)return;
  if(chapterSaving){editorStatus.textContent='A local file is already being saved. Try again when that save is confirmed.';return;}
  const generation=editorGeneration;
  const snapshot=editorSnapshot();
  setEditorSaving(true);
  try {
    const bytes=exportSourceDraft(sourceDraft,snapshot.text,snapshot.endings);
    if(await downloadLocalChapters(bytes,'application/octet-stream','mediaforge-script-draft.user.js','Script draft',editorStatus)&&
       generation===editorGeneration)
      rememberEditorSave(snapshot);
  } catch(error){editorStatus.textContent=error.message;}
  finally{setEditorSaving(false);}
});
editorSave.addEventListener('click',async()=>{
  if(!sourceDraft||editorSave.disabled)return;
  setEditorSaving(true);
  const generation=editorGeneration;
  const draft=editorSnapshot();
  try {
    const bytes=exportSourceDraft(sourceDraft,draft.text,draft.endings);
    const snapshot=await previewLibraryFile(new Blob([bytes]));
    if(generation!==editorGeneration)return;
    const result=await saveLocalCopy(snapshot);
    if(generation!==editorGeneration)return;
    if(result==='duplicate'){
      const existing=await readLocalCopy(snapshot.entry.id);
      if(!(existing instanceof ArrayBuffer)||(await fingerprintLocalBytes(existing)).id!==snapshot.entry.id)
        throw Error('The existing inactive copy could not be verified. The draft remains open; download a fresh copy.');
    }
    editorStatus.textContent={
      saved:'Saved a separate inactive copy. Nothing was installed or run.',
      duplicate:'This exact inactive copy already exists. Nothing was overwritten.',
       recovered:recoveredLibraryCopy,
       'integrity-conflict':conflictedLibraryCopy,
      full:'The inactive library is full. Download a copy or remove an unused one first.'
    }[result]||'The inactive copy could not be saved.';
    if(result==='saved'||result==='duplicate'||result==='recovered')rememberEditorSave(draft);
    if((result==='saved'||result==='recovered')&&document.getElementById('local-library').open)void renderLocalCopies();
  } catch(error){if(generation===editorGeneration)editorStatus.textContent=error.message;}
  finally {setEditorSaving(false);}
});

const draftReviewStatus=document.getElementById('source-editor-review-status');
const draftReviewRows=document.getElementById('source-editor-review-rows');
function clearDraftReview(){
  draftReviewStatus.textContent='';
  draftReviewRows.replaceChildren();
}
editorText.addEventListener('input',clearDraftReview);
document.getElementById('source-editor-review').addEventListener('click',()=>{
  clearDraftReview();
  if(!sourceDraft)return;
  const proposed=extractUserscriptHeader(editorText.value);
  if(!proposed){
    draftReviewStatus.textContent='The draft has no complete userscript header. No scope comparison was shown.';return;
  }
  const original=extractUserscriptHeader(sourceDraft.normalized);
  if(!original){
    draftReviewStatus.textContent='The original has no complete userscript header. Review this draft’s declarations without a baseline.';
    const inspection=inspectUserscriptMetadata(proposed);
    if(inspection.status==='ok'){
      showDeclarationChanges(draftReviewRows,{changes:Object.entries(inspection.fields).map(([key,after])=>({key,before:[],after,review:true}))});
    }
    return;
  }
  const report=compareUserscriptMetadata(original,proposed);
  if(report.status!=='compared'){
    draftReviewStatus.textContent='The draft header could not be compared. Check the full declarations.';return;
  }
  const important=report.changes.filter(change=>change.review).length;
  draftReviewStatus.textContent=report.changes.length?
    report.changes.length+' declaration changes; '+important+' marked for review. No code was run.':
    'No declaration changes. This does not check the JavaScript body.';
  if(report.identityChanged)draftReviewRows.append(element('p','The name or namespace changed. Check the script identity.'));
  if(report.unknown.length)draftReviewRows.append(element('p','Unrecognized declarations: '+report.unknown.map(key=>'@'+key).join(', ')+'.'));
  showDeclarationChanges(draftReviewRows,report);
});

const companionPane=document.getElementById('source-editor-companion');
const companionOrigin=document.getElementById('source-editor-companion-origin');
const companionCheck=document.getElementById('source-editor-companion-check');
const companionStatus=document.getElementById('source-editor-companion-status');
const companionRows=document.getElementById('source-editor-companion-rows');
const companionReceiptButton=document.getElementById('source-editor-companion-receipt');
const companionSaveStatus=document.getElementById('source-editor-companion-save-status');
let companionJob=null, companionReceipt=null, companionSaving=false;
function clearCompanionCheck(){
  companionJob?.cancel();companionJob=null;companionReceipt=null;
  companionStatus.textContent='';companionRows.replaceChildren();companionCheck.disabled=false;
  companionReceiptButton.hidden=true;companionSaveStatus.textContent='';
}
companionReceiptButton.addEventListener('click',async event=>{
  const receipt=companionReceipt;
  if(!event.isTrusted||!receipt||companionSaving||!companionPane.open||!editorSummary.open)return;
  companionSaving=true;companionReceiptButton.disabled=true;
  companionSaveStatus.textContent='Waiting for the browser to confirm the receipt save.';
  try{
    const body=new Blob([JSON.stringify(receipt,null,2)+'\n'],{type:'application/json'});
    await saveLocalBlob(body,'mediaforge-workshop-review.json','Review receipt');
    if(companionReceipt===receipt)companionSaveStatus.textContent='Review receipt saved. No script or site address is included.';
  }catch{
    if(companionReceipt===receipt)companionSaveStatus.textContent='Review receipt save not confirmed. You can retry.';
  }finally{companionSaving=false;companionReceiptButton.disabled=false;}
});
editorText.addEventListener('input',clearCompanionCheck);
editorEndings.addEventListener('change',clearCompanionCheck);
companionOrigin.addEventListener('input',clearCompanionCheck);
for(const panel of [companionPane,editorSummary]){
  panel.querySelector(':scope > summary').addEventListener('click',event=>{
    if(event.isTrusted&&panel.open)clearCompanionCheck();
  });
}
companionPane.addEventListener('toggle',()=>{if(!companionPane.open)clearCompanionCheck();});
editorSummary.addEventListener('toggle',()=>{if(!editorSummary.open)clearCompanionCheck();});
window.addEventListener('pagehide',clearCompanionCheck);
companionCheck.addEventListener('click',async()=>{
  clearCompanionCheck();
  if(!sourceDraft)return;
  const origin=companionOrigin.value.trim();
  try{
    const url=new URL(origin);
    if(url.origin!==origin||url.protocol!=='https:'||url.port||url.username||url.password||origin.includes('*'))throw Error();
  }catch{companionStatus.textContent='Enter an exact HTTPS origin without a path, port, or wildcard.';return;}
  const reviewedText=editorText.value;
  let bytes;
  try{bytes=exportSourceDraft(sourceDraft,reviewedText,editorEndings.value);}
  catch(error){companionStatus.textContent=error.message;return;}
  let worker;
  try{worker=new Worker(new URL('./src/workshop/native-compatibility-worker.mjs',import.meta.url),{type:'module'});}
  catch{companionStatus.textContent='Could not start the local compatibility check.';return;}
  const job=companionJob=runOneShotWorker(worker,{bytes,origin},5000);
  companionCheck.disabled=true;companionStatus.textContent='Checking declarations and classic JavaScript syntax locally.';
  const result=await job.result;
  if(companionJob!==job)return;
  companionJob=null;companionCheck.disabled=false;
  if(result.state!=='message'||result.data?.ok!==true){
    companionStatus.textContent=result.state==='deadline'?'Compatibility check timed out. No verdict was made.':
      result.data?.message||'The draft could not be checked. Nothing was installed.';
    if(Number.isInteger(result.data?.line)&&Number.isInteger(result.data?.column)){
      const jump=draftLocationButton(reviewedText,result.data,'Go to syntax error at ');
      if(jump){const row=element('li');row.append(jump);companionRows.append(row);}
    }
    return;
  }
  const {grants,timing,matches,excluded,fingerprint}=result.data;
  if(!/^[a-f0-9]{64}$/u.test(fingerprint)||!Array.isArray(grants)||grants.length>16||
     grants.some(grant=>typeof grant!=='string'||!/^(?:none|GM[_.][A-Za-z0-9_]{1,35})$/u.test(grant))||
     !['document-start','document-end','document-idle'].includes(timing)||
     ![matches,excluded].every(count=>Number.isSafeInteger(count)&&count>=0)){
    companionStatus.textContent='The local check returned an unsupported result. No receipt was made.';
    return;
  }
  const engine=readEngineCapability();
  companionReceipt={
    format:'mediaforge-workshop-local-review',version:1,draftSha256:fingerprint,draftBytes:bytes.byteLength,
    scopedCompanionCheck:'declarations-and-classic-syntax-passed',
    matchingPathCount:matches,excludedPathCount:excluded,declaredGrants:grants,timing,
    mediaForgeScriptEngine:engine,externalManager:'not-inspected',hybridExecution:'not-coordinated',
    scriptSafety:'not-assessed',executedByReview:false,
  };
  const engineText={
    'not-declared':'MediaForge userscript engine: not included in this build.',
    'api-unavailable':'MediaForge userscript engine: declared; browser API unavailable.',
    'api-visible':'MediaForge userscript engine: API visible; no site grant or registration checked.',
    unavailable:'MediaForge userscript engine: status unavailable.',
  }[engine];
  companionStatus.textContent='This draft passes local declaration and classic syntax checks. Browser access, runtime behavior, and script safety are not verified.';
  const digestRow=element('li',''),digestLabel=element('label','Draft SHA-256'),digestField=document.createElement('input');
  digestField.id='source-companion-digest';digestField.value=fingerprint;digestField.readOnly=true;
  digestField.spellcheck=false;digestField.autocomplete='off';
  digestLabel.htmlFor=digestField.id;
  digestRow.append(digestLabel,digestField);
  companionRows.append(element('li','Matching paths: '+matches+'; exclusions: '+excluded),
    element('li','Timing: '+timing),element('li','Declared grants: '+grants.join(', ')),
    digestRow,element('li',engineText),
    element('li','External userscript manager: not inspected. Use its own review and permission controls.'),
    element('li','Hybrid execution: not coordinated. This check does not rule out duplicate execution.'));
  companionReceiptButton.hidden=false;
});

const draftSyntaxStatus=document.getElementById('source-editor-syntax-status');
const draftSyntaxNavigation=document.getElementById('source-editor-syntax-navigation');
const draftSyntaxMode=document.getElementById('source-editor-syntax-mode');
let draftSyntaxJob;
function stopDraftSyntax(){
  const job=draftSyntaxJob;
  draftSyntaxJob=null;
  if(job && job.worker.cancel())job.complete('canceled');
}
const draftPerformance=document.getElementById('source-performance');
const draftPerformanceNote=document.getElementById('source-performance-note');
const draftPerformanceRows=document.getElementById('source-performance-warnings');
const performanceHints={
  'open-loop':'Open-ended loop: review its exit or yield path.',
  'short-interval':'Interval at 16 ms or less: check whether events or a longer interval would do the same work.',
  'self-scheduled-timeout':'Named function passes its own name to a short timeout. Check whether an event or a stop condition can replace repeated polling.',
  'whole-document-query':'Query selects every element: narrow it to the relevant container or selector where possible.',
  'repeated-document-query':'This loop or interval queries the page repeatedly. Check whether you can reuse results, query a smaller container, or react only to relevant changes.',
  'repeated-layout-read':'This loop or interval reads page layout repeatedly. Check whether reads can be grouped or reused without changing results.',
  'repeated-layout-write-read':'A layout-affecting style write is followed by a read on the same document element. Check whether grouping reads and writes preserves the result.',
  'repeated-fetch':'This loop or interval can repeat a request for the same literal URL. Check whether the data must refresh on each pass.',
  'duplicate-parallel-fetch':'The same literal request appears twice in this parallel batch. Check whether the response can be shared without changing behavior.',
  'document-observer':'Subtree observation across the page: review its options and disconnect it when the work ends.',
  'repeated-inline-listener':'A new event handler can be added on each pass. Check whether it should be attached once and removed during cleanup.',
};
const callbackLabels={mutation:'Inside a mutation observer callback',event:'Inside a high-frequency event handler'};
function clearDraftSyntax(){
  stopDraftSyntax();draftSyntaxStatus.textContent='';
  draftSyntaxNavigation.replaceChildren();
  draftPerformance.hidden=true;draftPerformanceNote.textContent='';draftPerformanceRows.replaceChildren();
}
function draftLocationButton(text,{line,column},label){
  const offset=draftDiagnosticOffset(text,line,column);
  if(offset===null)return null;
  const button=element('button',label+'line '+line+', column '+column);
  button.className='button button-quiet';
  button.type='button';
  button.addEventListener('click',()=>{
    if(!sourceDraft||editorText.value!==text)return;
    editorText.focus({preventScroll:true});
    const point=text.codePointAt(offset);
    editorText.setSelectionRange(offset,offset+(point===undefined?0:point>0xffff?2:1));
    const prefix=text.slice(0,offset);
    const style=getComputedStyle(editorText);
    const lineHeight=parseFloat(style.lineHeight);
    if(Number.isFinite(lineHeight)){
      const rows=prefix.split('\n');
      editorText.scrollTop=(rows.length-1)*lineHeight-editorText.clientHeight/2;
      if(editorText.scrollWidth>editorText.clientWidth){
        const measure=document.createElement('canvas').getContext('2d');
        if(measure){
          measure.font=style.fontSize+' '+style.fontFamily;
          const tabWidth=(parseFloat(style.tabSize)||8)*measure.measureText(' ').width;
          const parts=rows.at(-1).split('\t');
          let width=0;
          for(let i=0;i<parts.length;i++){
            width+=measure.measureText(parts[i]).width;
            if(i<parts.length-1&&tabWidth>0)width=(Math.floor(width/tabWidth)+1)*tabWidth;
          }
          editorText.scrollLeft=width-editorText.clientWidth/2;
        }
      }
    }
    editorText.scrollIntoView({block:'center',inline:'nearest'});
  });
  return button;
}
function showDraftPerformance(report,text){
  if(!report || (!report.findings.length && !report.truncated))return;
  draftPerformance.hidden=false;
  draftPerformanceNote.textContent='Source patterns only. No performance measurement or script execution.'+
    (report.count>report.findings.length?' Showing '+report.findings.length+' of '+report.count+' findings.':'')+
    (report.truncated?' Large syntax tree; inspection stopped early.':'');
  for(const hint of report.findings){
    const original=performanceHints[hint.code];
    if(!original)continue;
    const label=callbackLabels[hint.trigger];
    const nested=label&&original.startsWith('This loop or interval')?
      original.replace('This loop or interval','This callback'):original;
    const row=element('li','Line '+hint.line+', column '+hint.column+': '+(label?label+'. ':'')+nested);
    const button=draftLocationButton(text,hint,'Go to ');
    if(button)row.append(button);
    draftPerformanceRows.append(row);
  }
}
editorText.addEventListener('input',clearDraftSyntax);
draftSyntaxMode.addEventListener('change',clearDraftSyntax);
editorSummary.addEventListener('toggle',()=>{if(!editorSummary.open)clearDraftSyntax();});
window.addEventListener('pagehide',stopDraftSyntax);
document.getElementById('source-editor-syntax-check').addEventListener('click',()=>{
  clearDraftSyntax();
  if(!sourceDraft)return;
  const mode=draftSyntaxMode.value;
  const text=editorText.value;
  const complete=measured('syntax');
  if(text.length>DRAFT_LIMIT){complete('refused');draftSyntaxStatus.textContent='Choose a JavaScript draft up to 256 KiB.';return;}
  let worker;
  try {worker=new Worker(new URL('./src/workshop/source-syntax-worker.mjs',import.meta.url),{type:'module'});}
  catch {complete('refused');draftSyntaxStatus.textContent='Could not start the syntax parser.';return;}
  const job=draftSyntaxJob={worker:runOneShotWorker(worker,{text,mode},2500),complete};
  draftSyntaxStatus.textContent='Checking JavaScript syntax locally…';
  function finish(answer){
    if(draftSyntaxJob!==job)return;
    draftSyntaxJob=null;
    if(editorText.value!==text||draftSyntaxMode.value!==mode){complete('canceled');return;}
    complete(answer?.state==='valid'?'complete':'refused',answer?.workerMs);
    if(answer?.state==='valid'){
      draftSyntaxStatus.textContent='Valid '+mode+' syntax (Acorn '+answer.version+'). No code was run.';
      showDraftPerformance(answer.performance,text);
    }
    else if(answer?.state==='syntax'){
      draftSyntaxStatus.textContent='Syntax error at line '+answer.line+', column '+answer.column+': '+answer.message;
      const button=draftLocationButton(text,answer,'Go to syntax error at ');
      if(button)draftSyntaxNavigation.append(button);
    }
    else draftSyntaxStatus.textContent=answer?.message||'Could not check syntax. No verdict was made.';
  }
  void job.worker.result.then(({state,data})=>finish(state==='deadline'
    ? {message:'Syntax check timed out. No verdict was made.'}
    : data));
});
