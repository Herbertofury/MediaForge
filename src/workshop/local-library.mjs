import {inspectUserscriptMetadata} from './script-metadata.js';

export const MAX_LIBRARY_BYTES = 256 * 1024;
export const MAX_COPIES = 120;
export const MAX_BACKUP_COPIES = 12;
const DB = 'mediaforge-workshop-inactive-v1';
const metadata = 'metadata';
const originals = 'originals';

export async function fingerprintLocalBytes(bytes) {
  if (!(bytes instanceof ArrayBuffer) || !bytes.byteLength || bytes.byteLength > MAX_LIBRARY_BYTES) {
    throw Error('Choose between 1 byte and 256 KiB.');
  }
  const size = bytes.byteLength;
  const sha = await crypto.subtle.digest('SHA-256', bytes);
  return {id:[...new Uint8Array(sha)].map(n=>n.toString(16).padStart(2,'0')).join(''),size};
}

function inspectLibrarySource(bytes) {
  let text;
  try {text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
  catch {throw Error('Choose a UTF-8 userscript file.');}
  const report=inspectUserscriptMetadata(text);
  if(report.status!=='ok'||report.fields.name?.length!==1) throw Error('Choose a complete userscript with one declared name.');
  return report.fields;
}
async function librarySnapshot(bytes,fields=inspectLibrarySource(bytes)) {
  const safeText=value=>value.slice(0,160).replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,'\ufffd');
  const fingerprint=await fingerprintLocalBytes(bytes);
  return {bytes,entry:{...fingerprint,name:safeText(fields.name[0]),version:safeText(fields.version?.[0]||''),addedAt:Date.now()}};
}
export async function previewLibraryFile(file) {
  if(!file||!file.size||file.size>MAX_LIBRARY_BYTES)throw Error('Choose between 1 byte and 256 KiB.');
  const bytes=await file.arrayBuffer();
  if(bytes.byteLength!==file.size)throw Error('Could not read the complete selected file.');
  return librarySnapshot(bytes);
}

function connect() {
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(DB,1);
    request.onupgradeneeded=()=>{
      request.result.createObjectStore(metadata,{keyPath:'id'});
      request.result.createObjectStore(originals);
    };
    request.onblocked=()=>reject(Error('Close other Workshop tabs and try again.'));
    request.onerror=()=>reject(Error('Local browser storage is unavailable.'));
    request.onsuccess=()=>resolve(request.result);
  });
}

async function transaction(stores,mode,action) {
  const db=await connect();
  try {
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction(stores,mode);
      let result;
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(Error('Local library storage did not complete. No partial copy was saved.'));
      try { action(tx,value=>{result=value;}); }
      catch (error) { tx.abort(); reject(error); }
    });
  } finally { db.close(); }
}

export function listLocalCopies() {
  return transaction([metadata],'readonly',(tx,done)=>{
    const find=tx.objectStore(metadata).getAll(undefined,MAX_COPIES+1);
    find.onsuccess=()=>{
      if(find.result.length>MAX_COPIES){tx.abort();return;}
      done(find.result.sort((a,b)=>b.addedAt-a.addedAt || a.id.localeCompare(b.id)));
    };
  });
}

// Runs over bounded metadata only. No script bodies, locale-specific fuzzy
// guesses, external search or debounce/polling is needed for this library.
const foldLibrary=value=>String(value??'').normalize('NFKC').toLowerCase();
export function viewLocalCopies(entries,query='',order='recent'){
  const words=foldLibrary(query).slice(0,160).trim().split(/\s+/u).filter(Boolean)
    .map(value=>({value,fingerprint:/^[0-9a-f]{6,64}$/u.test(value)}));
  const shown=words.length?entries.filter(entry=>{
    const name=foldLibrary(entry.name),version=foldLibrary(entry.version);
    // A short number should match a name or version, not random SHA bytes.
    return words.every(({value,fingerprint})=>name.includes(value)||version.includes(value)||
      (fingerprint&&entry.id.startsWith(value)));
  }):entries;
  const recent=(a,b)=>b.addedAt-a.addedAt||String(a.id).localeCompare(b.id);
  if(order==='name'){
    const names=new Intl.Collator(undefined,{numeric:true,sensitivity:'base'});
    return [...shown].sort((a,b)=>names.compare(a.name,b.name)||recent(a,b));
  }
  if(order==='size')return [...shown].sort((a,b)=>b.size-a.size||recent(a,b));
  return shown;
}

export function saveLocalCopy(snapshot, {preserveId} = {}) {
  return transaction([metadata,originals],'readwrite',(tx,done)=>{
    const entries=tx.objectStore(metadata);
    const files=tx.objectStore(originals);
    function addNewCopy() {
      const existing=entries.getKey(snapshot.entry.id);
      existing.onsuccess=()=>{
        if (existing.result) { done('duplicate'); return; }
        const count=entries.count();
        count.onsuccess=()=>{
          if (count.result>=MAX_COPIES) { done('full'); return; }
          entries.add(snapshot.entry);
          files.add(snapshot.bytes,snapshot.entry.id);
          done('saved');
        };
      };
    }
    if (!preserveId) { addNewCopy(); return; }
    // Check inside the same transaction so another tab cannot remove the
    // saved baseline just before we promise to keep both versions.
    const prior=entries.getKey(preserveId);
    prior.onsuccess=()=>{
      if (!prior.result) { done('baseline-missing'); return; }
      const original=files.getKey(preserveId);
      original.onsuccess=()=>original.result ? addNewCopy() : done('baseline-missing');
    };
  });
}

export function removeLocalCopy(id) {
  return transaction([metadata,originals],'readwrite',tx=>{
    tx.objectStore(metadata).delete(id);
    tx.objectStore(originals).delete(id);
  });
}

export function readLocalCopy(id) {
  return transaction([originals],'readonly',(tx,done)=>{
    const request=tx.objectStore(originals).get(id);
    request.onsuccess=()=>done(request.result);
  });
}

const backupFormat='mediaforge-inactive-library';
export const MAX_BACKUP_BYTES=4*1024*1024+4096;

export async function exportInactiveBackup(selected) {
  const ids=Array.isArray(selected)&&selected.length<=MAX_BACKUP_COPIES?Array.from(selected):null;
  if(selected!==undefined&&(!ids?.length||ids.some(id=>typeof id!=='string'||!/^[a-f0-9]{64}$/u.test(id))||
     new Set(ids).size!==ids.length))
    throw Error('Choose 1 to 12 different saved originals for this backup.');
  const {copies,overLimit}=await transaction([metadata,originals],'readonly',(tx,done)=>{
    const entries=tx.objectStore(metadata),files=tx.objectStore(originals);
    if(ids){
      const result=ids.map(id=>({id}));
      for(const copy of result){
        const entryRequest=entries.get(copy.id),sourceRequest=files.get(copy.id);
        entryRequest.onsuccess=()=>{copy.entry=entryRequest.result;};
        sourceRequest.onsuccess=()=>{copy.bytes=sourceRequest.result;};
      }
      done({copies:result});return;
    }
    const found=entries.getAll(undefined,MAX_BACKUP_COPIES+1);
    found.onsuccess=()=>{
      const result=found.result.map(entry=>({entry}));
      // A default whole-library backup must never silently omit originals.
      if(result.length>MAX_BACKUP_COPIES){done({overLimit:true});return;}
      for(const copy of result) {
        const request=files.get(copy.entry.id);
        request.onsuccess=()=>{copy.bytes=request.result;};
      }
      done({copies:result});
    };
  });
  if(overLimit)throw Error('This library exceeds one portable backup. Select up to 12 copies. Nothing was downloaded.');
  if(copies.some(({entry,bytes})=>!entry||!(bytes instanceof ArrayBuffer)))
    throw Error('A selected original is missing. Refresh the library and try again. Nothing was downloaded.');
  copies.sort((a,b)=>a.entry.id.localeCompare(b.entry.id));
  const files=[];
  for(const {entry,bytes} of copies) {
    const checked=await fingerprintLocalBytes(bytes);
    if(checked.id!==entry.id || checked.size!==entry.size) throw Error('A saved copy no longer matches its fingerprint.');
    const raw=new Uint8Array(bytes);
    let binary='';
    for(let start=0;start<raw.length;start+=8192) binary+=String.fromCharCode(...raw.subarray(start,start+8192));
    files.push({sha256:entry.id,base64:btoa(binary)});
  }
  return JSON.stringify({format:backupFormat,version:1,files});
}

// JSON.parse validates JSON grammar; this separate lexical pass refuses
// ambiguous duplicate keys (including escaped spellings) and excessive nesting.
function verifyBackupKeys(text){
  const stack=[];
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(c==='{'||c==='['){
      if(stack.length>=64)throw Error('Backup contains too many nested sections.');
      stack.push(c==='{'?new Set():null);
    }else if(c==='}'||c===']')stack.pop();
    else if(c==='"'){
      const start=i++;
      for(;text[i]!=='"';i++)if(text[i]==='\\')i++;
      let next=i+1;
      while(text[next]===' '||text[next]==='\t'||text[next]==='\n'||text[next]==='\r')next++;
      if(text[next]!==':')continue;
      const key=JSON.parse(text.slice(start,i+1)),seen=stack.at(-1);
      if(seen.has(key))throw Error('Backup contains duplicate JSON fields. Nothing was restored.');
      seen.add(key);
    }
  }
}
export function parseBackupJSON(bytes){
  let data,text;
  try {text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);data=JSON.parse(text);}
  catch {throw Error('This is not a valid backup JSON document.');}
  verifyBackupKeys(text);
  return data;
}
function decodeOriginal(encoded){
  if(typeof encoded!=='string'||!encoded.length||encoded.length>4*Math.ceil(MAX_LIBRARY_BYTES/3))
    throw Error('Backup contains missing or oversized file data.');
  try {
    const binary=atob(encoded);
    if(!binary.length||binary.length>MAX_LIBRARY_BYTES||btoa(binary)!==encoded)throw Error('Noncanonical Base64');
    return Uint8Array.from(binary,char=>char.charCodeAt(0)).buffer;
  }catch {throw Error('Backup contains invalid file data.');}
}
async function reviewTampermonkey(data) {
  if(data.version!=='1'||!Array.isArray(data.scripts)||!data.scripts.length||data.scripts.length>MAX_BACKUP_COPIES)
    throw Error('Choose a Tampermonkey File export version 1 with 1 to 12 originals.');
  return reviewManagerOriginals(data.scripts.map(record=>decodeOriginal(record?.source)),'tampermonkey');
}
async function reviewManagerOriginals(originals,source) {
  const identities=new Set(),copies=[];
  for(const bytes of originals){
    const fields=inspectLibrarySource(bytes);
    const identity=JSON.stringify([fields.namespace?.[0]||'',fields.name[0]]);
    if(identities.has(identity))throw Error('Manager backup contains a duplicate script identity. Nothing was restored.');
    identities.add(identity);
    copies.push(await librarySnapshot(bytes,fields));
  }
  return {copies,source};
}
export async function previewInactiveBackup(file) {
  if(!file?.size||file.size>MAX_BACKUP_BYTES)throw Error('Choose a local backup under 4.01 MiB.');
  const bytes=await file.arrayBuffer();
  if(bytes.byteLength!==file.size)throw Error('Could not read the complete backup.');
  if(bytes.byteLength>=4&&new DataView(bytes).getUint32(0,true)===0x04034b50){
    const {managerZipOriginals}=await import('./manager-backup-zip.mjs');
    const {originals,source}=await managerZipOriginals(bytes,MAX_BACKUP_COPIES,parseBackupJSON,inspectLibrarySource);
    return reviewManagerOriginals(originals,source);
  }
  const data=parseBackupJSON(bytes);
  if(data&&Object.hasOwn(data,'scripts')&&!Object.hasOwn(data,'format')&&!Object.hasOwn(data,'files')){
    if(bytes.byteLength>4*1024*1024)throw Error('Choose a Tampermonkey JSON backup of at most 4 MiB.');
    return reviewTampermonkey(data);
  }
  if(!data||data.format!==backupFormat||data.version!==1||!Array.isArray(data.files)||
    data.files.length>MAX_BACKUP_COPIES||Object.keys(data).length!==3)throw Error('Unsupported Workshop backup.');
  const copies=[],seen=new Set();
  for(const record of data.files){
    if(!record||Object.keys(record).length!==2||typeof record.sha256!=='string'||
      !/^[0-9a-f]{64}$/.test(record.sha256)||seen.has(record.sha256))throw Error('Backup contains an invalid or duplicate entry.');
    const snapshot=await librarySnapshot(decodeOriginal(record.base64));
    if(snapshot.entry.id!==record.sha256)throw Error('A backup file does not match its fingerprint. Nothing was restored.');
    seen.add(record.sha256);
    copies.push(snapshot);
  }
  return {copies,source:'workshop'};
}

export function restoreInactiveBackup(copies) {
  if(!Array.isArray(copies)||copies.length>MAX_BACKUP_COPIES)
    return Promise.reject(Error('Restore no more than 12 originals in one backup.'));
  return transaction([metadata,originals],'readwrite',(tx,done)=>{
    const entries=tx.objectStore(metadata), files=tx.objectStore(originals);
    const find=entries.getAllKeys(undefined,MAX_COPIES+1);
    find.onsuccess=()=>{
      const known=new Set(find.result);
      const additions=copies.filter(({entry})=>!known.has(entry.id));
      if(known.size+additions.length>MAX_COPIES) {done({full:true});return;}
      for(const {entry,bytes} of additions) {
        entries.add(entry);
        files.add(bytes,entry.id);
      }
      done({added:additions.length,skipped:copies.length-additions.length});
    };
  });
}
