import {revisionHistoryUrl} from './greasy-fork-catalog.mjs';
const DB='mediaforge-workshop-follows';
const STORE='greasy-fork-scripts';
const MAX_FOLLOWS=48;

const positive=value=>Number.isSafeInteger(value)&&value>0;
const safeString=(value,limit)=>typeof value==='string'&&value.length>0&&value.length<=limit&&
  !/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(value);

function record(listing,baseline){
  revisionHistoryUrl(listing?.id,listing?.slug);
  if(!safeString(listing.name,160)||!safeString(baseline?.label,48)||
    typeof baseline?.revision!=='string'||!/^[1-9]\d{0,15}$/.test(baseline.revision)||
    !positive(Number(baseline.revision))||typeof baseline?.date!=='string'||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(baseline.date)||!Number.isFinite(Date.parse(baseline.date)))
    throw Error('This revision cannot be remembered.');
  return {id:listing.id,slug:listing.slug,name:listing.name,
    revision:baseline.revision,label:baseline.label,date:baseline.date};
}

function open(){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(DB,1);
    req.onupgradeneeded=()=>req.result.createObjectStore(STORE,{keyPath:'id'});
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
    req.onblocked=()=>reject(Error('Close any older Workshop tabs and retry.'));
  });
}

async function transaction(mode,run){
  const db=await open();
  try {
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction(STORE,mode);
      let result,failure;
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(failure||tx.error||Error('Could not save the follow list.'));
      const finish=value=>{result=value;};
      const fail=error=>{failure=error;tx.abort();};
      try {run(tx.objectStore(STORE),finish,fail);} catch(error){fail(error);}
    });
  } finally {db.close();}
}

export async function listFollows(){
  return transaction('readonly',(store,done)=>{
    const req=store.getAll(undefined,MAX_FOLLOWS);
    req.onsuccess=()=>done(req.result.filter(row=>{
      try {record(row,row);return true;} catch {return false;}
    }).sort((a,b)=>a.name.localeCompare(b.name)||a.id-b.id));
  });
}

export async function rememberRevision(listing,baseline,expected){
  const candidate=record(listing,baseline);
  return transaction('readwrite',(store,done,fail)=>{
    const current=store.get(candidate.id);
    current.onsuccess=()=>{
      if((current.result?.revision??null)!==expected){
        fail(Error('This follow changed in another tab. Reload the list before saving.'));return;
      }
      if(current.result){store.put(candidate);done(candidate);return;}
      const count=store.count();
      count.onsuccess=()=>{
        if(count.result>=MAX_FOLLOWS){fail(Error('Remove a followed script before adding another.'));return;}
        store.add(candidate);done(candidate);
      };
    };
  });
}

export async function removeFollow(id,expected){
  if(!positive(id))throw Error('Invalid script identity.');
  return transaction('readwrite',(store,done,fail)=>{
    const current=store.get(id);
    current.onsuccess=()=>{
      if(!current.result){done(false);return;}
      if(current.result.revision!==expected){fail(Error('This follow changed in another tab. Reload the list before removing.'));return;}
      store.delete(id);done(true);
    };
  });
}

export function compareFollow(follow,latest){
  if(!latest)return 'unknown';
  if(follow.revision===latest.revision)return 'unchanged';
  if(latest.date<follow.date||(latest.date===follow.date&&Number(latest.revision)<Number(follow.revision)))return 'different';
  return follow.label===latest.label?'same-label':'new-revision';
}
