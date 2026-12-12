import {revisionHistoryUrl,scriptCatHistoryUrl} from './greasy-fork-catalog.mjs';
// Separate databases preserve the original Greasy Fork store and keep the
// same numeric ID on two providers from sharing a baseline.
const spaces={
  greasyfork:['mediaforge-workshop-follows','greasy-fork-scripts'],
  scriptcat:['mediaforge-workshop-follow-scriptcat','stable-scripts'],
};
const MAX_FOLLOWS=48;

const positive=value=>Number.isSafeInteger(value)&&value>0;
const safeString=(value,limit)=>typeof value==='string'&&value.length>0&&value.length<=limit&&
  !/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(value);

function record(listing,baseline,source){
  if(source==='scriptcat'){
    scriptCatHistoryUrl(listing?.id);
    if(baseline?.channel!=='Stable')throw Error('Choose a published stable ScriptCat revision.');
  }else if(source==='greasyfork')revisionHistoryUrl(listing?.id,listing?.slug);
  else throw Error('Unknown follow provider.');
  if(!safeString(listing.name,160)||!safeString(baseline?.label,48)||
    typeof baseline?.revision!=='string'||!/^[1-9]\d{0,15}$/.test(baseline.revision)||
    !positive(Number(baseline.revision))||typeof baseline?.date!=='string'||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(baseline.date)||!Number.isFinite(Date.parse(baseline.date)))
    throw Error('This revision cannot be remembered.');
  return {id:listing.id,...(source==='scriptcat'?{channel:'Stable'}:{slug:listing.slug}),name:listing.name,
    revision:baseline.revision,label:baseline.label,date:baseline.date};
}

function open(dbName,storeName){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(dbName,1);
    req.onupgradeneeded=()=>req.result.createObjectStore(storeName,{keyPath:'id'});
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
    req.onblocked=()=>reject(Error('Close any older Workshop tabs and retry.'));
  });
}

async function transaction(source,mode,run){
  if(!Object.hasOwn(spaces,source))throw Error('Unknown follow provider.');
  const [dbName,storeName]=spaces[source];
  const db=await open(dbName,storeName);
  try {
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction(storeName,mode);
      let result,failure;
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(failure||tx.error||Error('Could not save the follow list.'));
      const finish=value=>{result=value;};
      const fail=error=>{failure=error;tx.abort();};
      try {run(tx.objectStore(storeName),finish,fail);} catch(error){fail(error);}
    });
  } finally {db.close();}
}

export async function listFollows(){
  const rows=await Promise.all(Object.keys(spaces).map(source=>transaction(source,'readonly',(store,done)=>{
    const req=store.getAll(undefined,MAX_FOLLOWS);
    req.onsuccess=()=>done(req.result.flatMap(row=>{
      try {return [{...record(row,row,source),source}];} catch {return [];}
    }));
  })));
  return rows.flat().sort((a,b)=>a.name.localeCompare(b.name)||a.source.localeCompare(b.source)||a.id-b.id);
}

export async function rememberRevision(listing,baseline,expected,source='greasyfork'){
  const candidate=record(listing,baseline,source);
  return transaction(source,'readwrite',(store,done,fail)=>{
    const current=store.get(candidate.id);
    current.onsuccess=()=>{
      if((current.result?.revision??null)!==expected){
        fail(Error('This follow changed in another tab. Reload the list before saving.'));return;
      }
      if(current.result){store.put(candidate);done(candidate);return;}
      const count=store.count();
      count.onsuccess=()=>{
        if(count.result>=MAX_FOLLOWS){fail(Error('Remove a script followed on this provider before adding another.'));return;}
        store.add(candidate);done(candidate);
      };
    };
  });
}

export async function removeFollow(id,expected,source='greasyfork'){
  if(!positive(id))throw Error('Invalid script identity.');
  return transaction(source,'readwrite',(store,done,fail)=>{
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
