import {codebergOrigin,isCodebergRepositoryPath} from './codeberg-listing.mjs';
import {parseStrictJSON} from './strict-json.mjs';

// Workshop bookmarks store listing identities only, never script content.
export const SAVED_KEY='mediaforge.workshop.saved-listings.v1';
export const MAX_SAVED=48;
export const SAVED_BACKUP_BYTES=150_000;
const backupFormat='mediaforge-saved-listings';
const exactKeys=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const providers={
  codeberg:{origin:codebergOrigin,accept:isCodebergRepositoryPath},
  greasyfork:{origin:'https://greasyfork.org',path:/^\/en\/scripts\/[1-9]\d{0,15}$/u},
  scriptcat:{origin:'https://scriptcat.org',path:/^\/en\/script-show-page\/[1-9]\d{0,15}$/u},
  github:{origin:'https://github.com',path:/^\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/u},
  openuserjs:{origin:'https://openuserjs.org',path:/^\/scripts\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}\/[A-Za-z0-9_][A-Za-z0-9_.+-]{0,127}$/u},
  gist:{origin:'https://gist.github.com',path:/^\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[a-f0-9]{32}$/u},
  gitlab:{origin:'https://gitlab.com',path:/^\/(?:[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}\/)+[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}$/u},
};
const allowed=(record)=>{
  const {source,name,url}=record??{};
  const site=Object.hasOwn(providers,source)?providers[source]:null;
  if(!site||typeof name!=='string'||!name.trim()||name.length>400||
     /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\uD800-\uDFFF]/u.test(name)||
     typeof url!=='string'||url.length>512||!url.startsWith(site.origin+'/'))return null;
  const path=url.slice(site.origin.length);
  if(!(site.accept?site.accept(path):site.path.test(path)))return null;
  // Match the literal string, not a normalized URL that could hide a path
  // change, credentials or an encoded redirect.
  const manual=record.manual===true;
  if((source==='gist'||source==='openuserjs')&&!manual)return null;
  return {source,name,url,...(manual?{manual:true}:{})};
};
// Validation stays literal; only GitHub's accepted owner/repository names
// are case-insensitive. Keep the original URL for display and backups.
export function savedListingKey(url){
  const {origin,path}=providers.github;
  return typeof url==='string'&&url.startsWith(origin+'/')&&path.test(url.slice(origin.length))?
    url.toLowerCase():url;
}
export function manualSavedListing(name,url){
  if(typeof name!=='string'||name.length>160||typeof url!=='string'||url.length>512)
    throw Error('Enter a listing name and a supported HTTPS listing page.');
  const trimmed=url.trim();
  const source=Object.keys(providers).find(key=>trimmed.startsWith(providers[key].origin+'/'));
  const listing=allowed({source,name:name.trim(),url:trimmed,manual:true});
  if(!listing)throw Error('Use a canonical listing page, not a raw file, installer, or link with extra parameters.');
  return listing;
};
export function readSaved(storage){
  const raw=storage.getItem(SAVED_KEY);
  if(raw===null)return [];
  if(raw.length>74000)throw Error('Saved list could not be read.');
  const rows=JSON.parse(raw);
  if(!Array.isArray(rows)||rows.length>MAX_SAVED)throw Error('Saved list could not be read.');
  const seen=new Set();
  const identities=new Set(),listings=[];
  for(const row of rows){
    const listing=allowed(row);
    if(!listing||seen.has(listing.url))throw Error('Saved list could not be read.');
    seen.add(listing.url);
    // Older versions allowed aliases. Retain the first shelf entry without
    // rewriting storage on read. Invalid rows or exact repeats still fail.
    const key=savedListingKey(listing.url);
    if(!identities.has(key)){
      identities.add(key);
      listings.push(listing);
    }
  }
  return listings;
}
export function setSaved(storage,record,save){
  const listing=allowed(record);
  if(!listing)throw Error('This catalog link could not be verified.');
  const rows=readSaved(storage);
  const key=savedListingKey(listing.url);
  const index=rows.findIndex(row=>savedListingKey(row.url)===key);
  const changed=save?index===-1:index!==-1;
  if(changed){
    if(save){
      if(rows.length>=MAX_SAVED)throw Error('Saved list is full. Remove a listing before adding another.');
      rows.unshift(listing);
    }else rows.splice(index,1);
    storage.setItem(SAVED_KEY,JSON.stringify(rows));
  }
  return {rows,saved:Boolean(save),changed};
}

function verifiedBackupRows(rows){
  if(!Array.isArray(rows)||!rows.length||rows.length>MAX_SAVED)
    throw Error('A saved-listings backup must contain one to 48 listings.');
  const seen=new Set();
  return rows.map(row=>{
    const keys=['source','name','url'];
    if(row?.manual===true)keys.push('manual');
    const listing=exactKeys(row,keys)&&allowed(row);
    if(!listing||seen.has(listing.url))
      throw Error('The backup contains an invalid or repeated listing. Nothing was added.');
    seen.add(listing.url);
    return listing;
  });
}

export function buildSavedBackup(storage){
  const listings=verifiedBackupRows(readSaved(storage));
  const json=JSON.stringify({format:backupFormat,version:1,listings})+'\n';
  if(new TextEncoder().encode(json).byteLength>SAVED_BACKUP_BYTES)
    throw Error('The saved-listings backup is too large.');
  return json;
}

export function previewSavedBackup(bytes){
  if(!ArrayBuffer.isView(bytes)||!bytes.byteLength||bytes.byteLength>SAVED_BACKUP_BYTES)
    throw Error('Choose a saved-listings backup under 150 KB.');
  const backup=parseStrictJSON(bytes,{
    invalid:'The saved-listings backup is not valid UTF-8 JSON.',
    tooDeep:'The saved-listings backup has too many nested sections.',
    duplicate:'The saved-listings backup contains duplicate JSON fields.',
  });
  if(!exactKeys(backup,['format','version','listings'])||backup.format!==backupFormat||backup.version!==1)
    throw Error('This is not a supported saved-listings backup.');
  return verifiedBackupRows(backup.listings);
}

export function restoreSavedBackup(storage,reviewed){
  const incoming=verifiedBackupRows(reviewed);
  const rows=readSaved(storage),existing=new Set(rows.map(row=>savedListingKey(row.url)));
  const newRows=incoming.filter(row=>{
    const key=savedListingKey(row.url);
    if(existing.has(key))return false;
    existing.add(key);
    return true;
  });
  if(rows.length+newRows.length>MAX_SAVED)
    throw Error('This backup would exceed 48 saved listings. Nothing was added.');
  const merged=[...rows,...newRows];
  if(newRows.length)storage.setItem(SAVED_KEY,JSON.stringify(merged));
  return {rows:merged,added:newRows.length,skipped:incoming.length-newRows.length};
}
