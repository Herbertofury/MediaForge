import {inspectUserscriptMetadata} from './script-metadata.js';

export const MAX_LIBRARY_BYTES = 256 * 1024;
export const MAX_COPIES = 12;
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

export async function previewLibraryFile(file) {
  if (!file || !file.size || file.size > MAX_LIBRARY_BYTES) throw Error('Choose between 1 byte and 256 KiB.');
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength !== file.size) throw Error('Could not read the complete selected file.');
  let text;
  try { text = new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
  catch { throw Error('Choose a UTF-8 userscript file.'); }
  const report = inspectUserscriptMetadata(text);
  if (report.status !== 'ok' || report.fields.name?.length !== 1) throw Error('Choose a complete userscript with one declared name.');
  const safeText = value => value.slice(0,160).replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,'\ufffd');
  const fingerprint = await fingerprintLocalBytes(bytes);
  return {bytes, entry:{...fingerprint,name:safeText(report.fields.name[0]),version:safeText(report.fields.version?.[0] || ''),
    addedAt:Date.now()}};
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
    const find=tx.objectStore(metadata).getAll(undefined,MAX_COPIES);
    find.onsuccess=()=>done(find.result.sort((a,b)=>b.addedAt-a.addedAt || a.id.localeCompare(b.id)));
  });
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
