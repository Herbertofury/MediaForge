import {inspectUserscriptMetadata} from './script-metadata.js';
import {parseStrictJSON} from './strict-json.mjs';
import '../zip-core.js';

export const MAX_LIBRARY_BYTES = 256 * 1024;
export const MAX_COPIES = 120;
export const MAX_BACKUP_COPIES = 12;
const maxInventoryChars=MAX_COPIES*66;
export function parseBackupInventory(text) {
  if(typeof text!=='string'||!text.length||text.length>maxInventoryChars)
    throw Error('Use an inventory of 1 to 120 SHA-256 fingerprints.');
  const lines=text.replaceAll('\r\n','\n').replace(/\n$/u,'').split('\n');
  if(lines.length>MAX_COPIES||lines.some(line=>!/^[0-9a-f]{64}$/iu.test(line)))
    throw Error('Use one SHA-256 fingerprint per line, with no filenames.');
  const expected=new Set(lines.map(line=>line.toLowerCase()));
  if(expected.size!==lines.length)throw Error('The inventory contains a duplicate fingerprint.');
  return expected;
}
export function compareBackupInventory(expected,copies) {
  const remaining=new Set(expected);
  let unexpected=0;
  for(const {entry} of copies)if(!remaining.delete(entry.id))unexpected++;
  return {missing:remaining.size,unexpected};
}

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

export function saveLocalCopy(snapshot, {preserveBaseline} = {}) {
  return transaction([metadata,originals],'readwrite',(tx,done)=>{
    const entries=tx.objectStore(metadata);
    const files=tx.objectStore(originals);
    function whenOriginalSlotIsFree(write) {
      // Detached bodies and retained entries have independent capacity limits.
      const count=files.count();
      count.onsuccess=()=>count.result>=MAX_COPIES ? done('full') : write();
    }
    function addNewCopy() {
      const id=snapshot.entry.id;
      const existing=entries.get(id);
      existing.onsuccess=()=>{
        if(existing.result!==undefined){
          if(existing.result?.size!==snapshot.entry.size){done('integrity-conflict');return;}
          const known=files.openCursor(id);
          known.onsuccess=()=>{
            if(known.result){
              const value=known.result.value;
              if(!(value instanceof ArrayBuffer)||value.byteLength!==snapshot.entry.size){
                done('integrity-conflict');return;
              }
              const requested=new Uint8Array(snapshot.bytes);
              const identical=new Uint8Array(value).every((byte,index)=>byte===requested[index]);
              done(identical?'duplicate':'integrity-conflict');
            }else whenOriginalSlotIsFree(()=>{
              // Restore only the exact absent body; never change its saved metadata.
              files.add(snapshot.bytes,id);
              done('recovered');
            });
          };
          return;
        }
        const count=entries.count();
        count.onsuccess=()=>{
          if(count.result>=MAX_COPIES){done('full');return;}
          whenOriginalSlotIsFree(()=>{
            entries.add(snapshot.entry);
            files.add(snapshot.bytes,id);
            done('saved');
          });
        };
      };
    }
    if (!preserveBaseline) { addNewCopy(); return; }
    // The caller verified the reviewed SHA-256 before this transaction. Check
    // those exact bytes again inside it, not just the key: a concurrent
    // deletion or replacement must not turn into a claim that both are intact.
    const prior=entries.get(preserveBaseline.id);
    prior.onsuccess=()=>{
      if (!prior.result) { done('baseline-missing'); return; }
      if (prior.result.size!==preserveBaseline.bytes?.byteLength) { done('baseline-changed'); return; }
      const original=files.get(preserveBaseline.id);
      original.onsuccess=()=>{
        if (original.result===undefined) { done('baseline-missing'); return; }
        if (!sameOriginalBytes(original.result,preserveBaseline.bytes)) { done('baseline-changed'); return; }
        addNewCopy();
      };
    };
  });
}

export function removeLocalCopy(id) {
  return transaction([metadata,originals],'readwrite',tx=>{
    tx.objectStore(metadata).delete(id);
    tx.objectStore(originals).delete(id);
  });
}

export function removeReviewedLocalCopy(entry) {
  return transaction([metadata,originals],'readwrite',(tx,done)=>{
    const entries=tx.objectStore(metadata), files=tx.objectStore(originals);
    const current=entries.get(entry.id);
    current.onsuccess=()=>{
      const saved=current.result;
      if(!saved||['id','name','size','version','addedAt'].some(key=>saved[key]!==entry[key])){
        done(null);return;
      }
      const source=files.get(entry.id);
      source.onsuccess=()=>{
        entries.delete(entry.id);files.delete(entry.id);
        const bytes=source.result;
        done({entry:saved,bytes:bytes instanceof ArrayBuffer&&bytes.byteLength<=MAX_LIBRARY_BYTES?bytes:undefined});
      };
    };
  });
}

export async function undoLocalRemoval(snapshot) {
  if(await localOriginalIssue(snapshot.entry,snapshot.bytes))return 'unverified';
  return transaction([metadata,originals],'readwrite',(tx,done)=>{
    const entries=tx.objectStore(metadata), files=tx.objectStore(originals);
    const id=snapshot.entry.id, metadataKey=entries.getKey(id), sourceKey=files.getKey(id);
    sourceKey.onsuccess=()=>{
      if(metadataKey.result!==undefined||sourceKey.result!==undefined){done('occupied');return;}
      const entryCount=entries.count(), sourceCount=files.count();
      sourceCount.onsuccess=()=>{
        if(entryCount.result>=MAX_COPIES||sourceCount.result>=MAX_COPIES){done('full');return;}
        entries.add(snapshot.entry);files.add(snapshot.bytes,id);done('restored');
      };
    };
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
export const MAX_LIBRARY_BACKUP_BYTES=MAX_COPIES*(4*Math.ceil(MAX_LIBRARY_BYTES/3)+96)+4096;
const largeBackupPrefix='{"format":"mediaforge-inactive-library","version":2,"files":[';

async function readBackupSnapshot(selected,{includeStorage=false}={}) {
  const ids=Array.isArray(selected)&&selected.length<=MAX_BACKUP_COPIES?Array.from(selected):null;
  if(selected!==undefined&&(!ids?.length||ids.some(id=>typeof id!=='string'||!/^[a-f0-9]{64}$/u.test(id))||
     new Set(ids).size!==ids.length))
    throw Error('Choose 1 to 12 different saved originals for this backup.');
  const snapshot=await transaction([metadata,originals],'readonly',(tx,done)=>{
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
    const found=entries.getAll(undefined,MAX_COPIES+1);
    found.onsuccess=()=>{
      const result=found.result.map(entry=>({entry}));
      // A default whole-library backup must never silently omit originals.
      if(result.length>MAX_COPIES){done({overLimit:true});return;}
      for(const copy of result) {
        const request=files.get(copy.entry.id);
        request.onsuccess=()=>{copy.bytes=request.result;};
      }
      const snapshot={copies:result};
      if(includeStorage){
        // Unlisted keys still occupy capacity. Never read their contents.
        const listed=new Set(result.map(({entry})=>entry.id));
        const keys=files.getAllKeys(undefined,MAX_COPIES+1);
        keys.onsuccess=()=>{
          snapshot.storage={occupied:keys.result.length,unmatched:keys.result.filter(key=>!listed.has(key)).length};
        };
      }
      done(snapshot);
    };
  });
  if(snapshot.overLimit)throw Error('This library exceeds the local capacity limit. Nothing was downloaded.');
  return snapshot;
}
async function readBackupCopies(selected) {
  const {copies}=await readBackupSnapshot(selected);
  if(copies.some(({entry,bytes})=>!entry||!(bytes instanceof ArrayBuffer)))
    throw Error('A selected original is missing. Refresh the library and try again. Nothing was downloaded.');
  copies.sort((a,b)=>a.entry.id.localeCompare(b.entry.id));
  for(const {entry,bytes} of copies) {
    const checked=await fingerprintLocalBytes(bytes);
    if(checked.id!==entry.id || checked.size!==entry.size) throw Error('A saved copy no longer matches its fingerprint.');
  }
  return copies;
}

export async function localOriginalIssue(entry,bytes){
  if(bytes===undefined)return 'missing';
  if(!(bytes instanceof ArrayBuffer)||!bytes.byteLength||bytes.byteLength>MAX_LIBRARY_BYTES||bytes.byteLength!==entry.size)
    return 'mismatch';
  return (await fingerprintLocalBytes(bytes)).id===entry.id?null:'mismatch';
}

export async function auditInactiveLibrary(){
  const {copies,storage}=await readBackupSnapshot(undefined,{includeStorage:true});
  const issues=[];
  for(const {entry,bytes} of copies){
    const state=await localOriginalIssue(entry,bytes);
    if(state)issues.push({state,id:String(entry.id).slice(0,64),name:String(entry.name??'').slice(0,160)});
  }
  return {count:copies.length,issues,storage};
}

export async function exportSourceArchive(selected) {
  const copies=await readBackupCopies(selected);
  if(!copies.length)throw Error('Save an inactive original before exporting a source ZIP.');
  return globalThis.MediaForgeZipCore.buildStoredZip(copies.map(({entry,bytes})=>{
    // ASCII and a fixed prefix keep each name a flat, portable path. Full
    // fingerprints distinguish revisions even if names are identical.
    const label=String(entry.name??'').replace(/[^a-z0-9]+/giu,'-').slice(0,60).replace(/^-+|-+$/gu,'');
    return {name:'script-'+(label?label+'-':'')+entry.id+'.user.js',data:bytes};
  }));
}

export async function exportInactiveBackup(selected) {
  const copies=await readBackupCopies(selected);
  const files=[];
  for(const {entry,bytes} of copies) {
    const raw=new Uint8Array(bytes);
    let binary='';
    for(let start=0;start<raw.length;start+=8192) binary+=String.fromCharCode(...raw.subarray(start,start+8192));
    files.push({sha256:entry.id,base64:btoa(binary)});
  }
  return JSON.stringify({format:backupFormat,version:files.length>MAX_BACKUP_COPIES?2:1,files});
}

export function parseBackupJSON(bytes){
  return parseStrictJSON(bytes,{
    invalid:'This is not a valid backup JSON document.',
    tooDeep:'Backup contains too many nested sections.',
    duplicate:'Backup contains duplicate JSON fields. Nothing was restored.',
  });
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
  if(data.version!=='1'||!Array.isArray(data.scripts)||!data.scripts.length||data.scripts.length>MAX_COPIES)
    throw Error('Choose a Tampermonkey File export version 1 with 1 to '+MAX_COPIES+' originals.');
  return reviewManagerOriginals(data.scripts.map(record=>decodeOriginal(record?.source)),'tampermonkey');
}
// FireMonkey 3.12 Settings export is a flat preference snapshot, with each
// local script under '_' plus its logical name. Never treat app options,
// URLs, styles, script values or enable flags as source or permissions.
const fireRecord=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
function isFireMonkeyBackup(data){
  return fireRecord(data)&&!['format','files','scripts'].some(key=>Object.hasOwn(data,key))&&
    typeof data.sync==='boolean'&&typeof data.counter==='boolean'&&
    typeof data.globalExclude==='string'&&typeof data.cspExclude==='string'&&
    Number.isInteger(data.autoUpdateInterval)&&fireRecord(data.template)&&
    typeof data.template.js==='string'&&typeof data.template.css==='string';
}
async function reviewFireMonkey(data){
  const records=Object.entries(data).filter(([key])=>key.startsWith('_'));
  if(!records.length||records.length>MAX_COPIES)
    throw Error('Choose a FireMonkey Settings export with 1 to '+MAX_COPIES+' entries.');
  const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  let omittedStyles=0;
  const originals=[];
  for(const [key,record] of records){
    if(!fireRecord(record)||typeof record.name!=='string'||key!=='_'+record.name||
       typeof record.enabled!=='boolean'||
       !['js','css'].every(type=>!Object.hasOwn(record,type)||typeof record[type]==='string')||
       Boolean(record.js)===Boolean(record.css))
      throw Error('FireMonkey export has an ambiguous script or style entry. Nothing was restored.');
    if(record.css){omittedStyles++;continue;}
    if(record.js.length>MAX_LIBRARY_BYTES)throw Error('FireMonkey contains an oversized original.');
    const bytes=encoder.encode(record.js);
    if(bytes.byteLength>MAX_LIBRARY_BYTES||decoder.decode(bytes)!==record.js)
      throw Error('FireMonkey contains an oversized or invalid Unicode original.');
    originals.push(bytes.buffer);
  }
  if(!originals.length)throw Error('FireMonkey contains no userscript originals. Userstyles are not supported.');
  return {...await reviewManagerOriginals(originals,'firemonkey'),omittedStyles};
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
  if(!file?.size||file.size>MAX_LIBRARY_BACKUP_BYTES)throw Error('Choose a Workshop backup within the local size limit.');
  const large=file.size>MAX_BACKUP_BYTES;
  // A large ordinary manager backup remains out of scope. The large native
  // format is recognized by our own compact header before reading its body.
  if(large&&!(await file.slice(0,largeBackupPrefix.length).text()).startsWith(largeBackupPrefix))
    throw Error('Large backup files must be a complete Workshop library export.');
  const bytes=await file.arrayBuffer();
  if(bytes.byteLength!==file.size)throw Error('Could not read the complete backup.');
  if(!large&&bytes.byteLength>=4&&new DataView(bytes).getUint32(0,true)===0x04034b50){
    const {managerZipOriginals}=await import('./manager-backup-zip.mjs');
    const {originals,source}=await managerZipOriginals(bytes,MAX_COPIES,parseBackupJSON,inspectLibrarySource);
    return reviewManagerOriginals(originals,source);
  }
  const data=parseBackupJSON(bytes);
  if(!large&&data&&Object.hasOwn(data,'scripts')&&!Object.hasOwn(data,'format')&&!Object.hasOwn(data,'files')){
    if(bytes.byteLength>4*1024*1024)throw Error('Choose a Tampermonkey JSON backup of at most 4 MiB.');
    return reviewTampermonkey(data);
  }
  if(!large&&isFireMonkeyBackup(data)){
    if(bytes.byteLength>4*1024*1024)throw Error('Choose a FireMonkey JSON export of at most 4 MiB.');
    return reviewFireMonkey(data);
  }
  const limit=data?.version===2?MAX_COPIES:data?.version===1&&!large?MAX_BACKUP_COPIES:0;
  if(!limit||!data||data.format!==backupFormat||!Array.isArray(data.files)||
    data.files.length>limit||Object.keys(data).length!==3)throw Error('Unsupported Workshop backup.');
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

function sameOriginalBytes(left,right){
  if(!(left instanceof ArrayBuffer)||!(right instanceof ArrayBuffer)||
     !left.byteLength||left.byteLength>MAX_LIBRARY_BYTES||left.byteLength!==right.byteLength)return false;
  const expected=new Uint8Array(right);
  return new Uint8Array(left).every((byte,index)=>byte===expected[index]);
}

export function restoreInactiveBackup(copies) {
  if(!Array.isArray(copies)||copies.length>MAX_COPIES)
    return Promise.reject(Error('Restore no more than 120 originals in one backup.'));
  return transaction([metadata,originals],'readwrite',(tx,done)=>{
    const entries=tx.objectStore(metadata), files=tx.objectStore(originals);
    const find=entries.getAllKeys(undefined,MAX_COPIES+1);
    find.onsuccess=()=>{
      const known=new Set(find.result);
      const additions=copies.filter(({entry})=>!known.has(entry.id));
      if(known.size+additions.length>MAX_COPIES) {done({full:true});return;}
      const sourceKeys=files.getAllKeys(undefined,MAX_COPIES+1);
      sourceKeys.onsuccess=()=>{
        const existing=new Set(sourceKeys.result);
        if(existing.size>MAX_COPIES){done({inconsistent:true});return;}
        const relinks=additions.filter(({entry})=>existing.has(entry.id));
        const recoveries=copies.filter(({entry})=>known.has(entry.id)&&!existing.has(entry.id));
        if(existing.size+additions.length-relinks.length+recoveries.length>MAX_COPIES){done({full:true});return;}
        function restoreVerified(){
          for(const {entry,bytes} of additions){
            entries.add(entry);
            if(!existing.has(entry.id))files.add(bytes,entry.id);
          }
          for(const {entry,bytes} of recoveries)files.add(bytes,entry.id);
          done({added:additions.length,recovered:recoveries.length,
            skipped:copies.length-additions.length-recoveries.length});
        }
        // Read only selected orphan originals; verify every match before making any writes.
        function verifyRelink(index){
          if(index===relinks.length){restoreVerified();return;}
          const {entry,bytes}=relinks[index];
          const original=files.get(entry.id);
          original.onsuccess=()=>{
            if(!sameOriginalBytes(original.result,bytes)){done({inconsistent:true});return;}
            verifyRelink(index+1);
          };
        }
        verifyRelink(0);
      };
    };
  });
}
