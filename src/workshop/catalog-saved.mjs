import {codebergOrigin,isCodebergRepositoryPath} from './codeberg-listing.mjs';

// Workshop bookmarks store listing identities only, never script content.
export const SAVED_KEY='mediaforge.workshop.saved-listings.v1';
export const MAX_SAVED=48;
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
  return rows.map(row=>{
    const listing=allowed(row);
    if(!listing||seen.has(listing.url))throw Error('Saved list could not be read.');
    seen.add(listing.url);
    return listing;
  });
}
export function setSaved(storage,record,save){
  const listing=allowed(record);
  if(!listing)throw Error('This catalog link could not be verified.');
  const rows=readSaved(storage);
  const index=rows.findIndex(row=>row.url===listing.url);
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
