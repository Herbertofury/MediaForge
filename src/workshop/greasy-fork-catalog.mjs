import {codebergOrigin,isCodebergRepositoryPath} from './codeberg-listing.mjs';
import {manualSavedListing} from './catalog-saved.mjs';
import {catalogGroups} from './catalog-groups.mjs';

const apiBase='https://api.greasyfork.org';
const endpoint=apiBase+'/en/scripts.json';
const listingBase='https://greasyfork.org/en/scripts/';
const publicOrigin='https://greasyfork.org';
export const MAX_QUERY=80;
const responseLimit=256*1024;
const visibleLimit=12;
const historyLimit=50;

const safeText=(value,limit)=>typeof value==='string'?
  value.slice(0,limit).replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,' ').trim():'';
const idOk=value=>Number.isSafeInteger(value)&&value>0;
const parseUrl=value=>{try{return new URL(value);}catch{return null;}};

function canonicalSlug(value,id){
  if(!idOk(id)||typeof value!=='string'||value.length>360)return null;
  const url=parseUrl(value);
  if(!url||url.origin!==publicOrigin||url.username||url.password||url.search||url.hash)return null;
  const slug=/^\/(?:en\/)?scripts\/([1-9]\d{0,15}-[a-z0-9][a-z0-9-]{0,189})$/.exec(url.pathname)?.[1];
  return slug?.startsWith(id+'-') ? slug : null;
}

export function catalogUrl(query){
  if(typeof query!=='string' || query.trim().length<2 || query.length>MAX_QUERY)throw Error('Enter 2 to 80 search characters.');
  const url=new URL(endpoint);url.searchParams.set('q',query.trim());return url;
}

export function catalogRows(data){
  if(!Array.isArray(data))throw Error('Greasy Fork did not return a listing array.');
  const found=[];const seen=new Set();
  for(const row of data){
    if(!idOk(row?.id)||seen.has(row.id))continue;
    const name=safeText(row.name,160);
    if(!name)continue;
    seen.add(row.id);
    const authors=Array.isArray(row.users)?row.users.slice(0,4).map(author=>safeText(author?.name,60)).filter(Boolean):[];
    const slug=canonicalSlug(row.url,row.id);
    found.push({id:row.id,name,description:safeText(row.description,320),version:safeText(row.version,48),authors,url:listingBase+row.id,...(slug?{slug}:{})});
    if(found.length===visibleLimit)break;
  }
  if(data.length && !found.length)throw Error('Greasy Fork did not return a usable listing.');
  return found;
}

export function revisionHistoryUrl(id,slug){
  if(typeof slug!=='string' || canonicalSlug(listingBase+slug,id)!==slug)throw Error('No verified Greasy Fork history route for this listing.');
  return new URL(apiBase+'/en/scripts/'+slug+'/versions.json');
}

// Date.parse normalizes an impossible calendar date (such as February 30)
// rather than rejecting it. That would create a history entry we never saw.
function checkedRevisionDate(value,allowFraction=false){
  if(typeof value!=='string')return null;
  const parts=/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,3}))?Z$/u.exec(value);
  if(!parts||(!allowFraction&&parts[2]))return null;
  const canonical=parts[1]+'.'+(parts[2]||'').padEnd(3,'0')+'Z';
  const parsed=new Date(canonical);
  return Number.isFinite(parsed.getTime())&&parsed.toISOString()===canonical?
    (allowFraction?canonical:value):null;
}

function appendVerifiedRevision(seen,rows,row,provider){
  const previous=seen.get(row.revision);
  if(previous){
    if(previous.label!==row.label||previous.date!==row.date||
       previous.channel!==row.channel||previous.url!==row.url)
      throw Error(provider+' returned conflicting records for the same revision. Retry the history check.');
    return false;
  }
  seen.set(row.revision,row);
  rows.push(row);
  return true;
}

export function revisionRows(data,id,slug){
  revisionHistoryUrl(id,slug);
  if(!Array.isArray(data))throw Error('Greasy Fork did not return a revision array.');
  const seen=new Map(),rows=[],labels=new Map();
  const path='/en/scripts/'+slug;
  for(const row of data){
    if(typeof row?.url!=='string'||row.url.length>360)continue;
    const url=parseUrl(row.url);
    if(!url||url.origin!==apiBase||url.pathname!==path||url.username||url.password||url.hash)continue;
    const revision=/^\?version=([1-9]\d{0,15})$/.exec(url.search)?.[1];
    const label=safeText(row.version,48);
    const date=checkedRevisionDate(row.created_at,true);
    if(!revision||!idOk(Number(revision))||!label||!date)continue;
    if(appendVerifiedRevision(seen,rows,{revision,label,date,url:publicOrigin+path+'?version='+revision},'Greasy Fork'))
      labels.set(label,(labels.get(label)||0)+1);
  }
  if(data.length&&!rows.length)throw Error('Greasy Fork did not return usable revision metadata.');
  rows.sort((a,b)=>b.date.localeCompare(a.date)||Number(b.revision)-Number(a.revision));
  return {total:rows.length,rows:rows.slice(0,historyLimit).map(row=>({...row,reusedLabel:labels.get(row.label)>1}))};
}

async function requestJson(url,operation,fetchFn,provider='Greasy Fork'){
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),8500);
  try {
    const response=await fetchFn(url,{method:'GET',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',cache:'no-store',headers:{Accept:provider==='GitHub'?'application/vnd.github+json':'application/json'},signal:controller.signal});
    if(response.status===429||(provider==='GitHub'&&response.status===403&&
      (response.headers.get('x-ratelimit-remaining')==='0'||response.headers.has('retry-after'))))throw Error(operation==='search'?provider+' is limiting searches. Try again later.':provider+' is limiting '+(operation==='history'?'history':'metadata')+' requests. Try again later.');
    if(!response.ok)throw Error(provider+' did not allow or complete this request.');
    if(!/^application\/json(?:\s*;|$)/iu.test(response.headers.get('content-type')||'') || !response.body)
      throw Error(provider+' did not return JSON.');
    const length=Number(response.headers.get('content-length'));
    if(length>responseLimit)throw Error('The '+operation+' response is too large to display safely.');
    const reader=response.body.getReader(); let received=0,text='';
    const decoder=new TextDecoder('utf-8',{fatal:true});
    try {
      for(;;){
        const {done,value}=await reader.read();
        if(done)break;
        received+=value.byteLength;
        if(received>responseLimit)throw Error('The '+operation+' response is too large to display safely.');
        text+=decoder.decode(value,{stream:true});
      }
      text+=decoder.decode();
    } catch(error) {await reader.cancel().catch(()=>{});throw error;}
    finally {reader.releaseLock();}
    try {return JSON.parse(text);} catch {throw Error(provider+' did not return valid JSON.');}
  } catch(error) {
    if(controller.signal.aborted)throw Error(provider+' '+operation+' timed out. You can retry.');
    if(error instanceof TypeError)throw Error('Could not connect to '+provider+' for '+operation+'.');
    throw error;
  } finally {clearTimeout(timeout);}
}

export async function checkOpenUserJsMetadata(listingUrl,fetchFn=fetch){
  const provider='OpenUserJS';
  const listing=manualSavedListing(provider,listingUrl);
  if(listing.source!=='openuserjs')throw Error('Choose a canonical OpenUserJS listing.');
  const url=new URL(listing.url);
  url.pathname='/meta/'+url.pathname.slice('/scripts/'.length)+'.meta.json';
  const data=await requestJson(url,'metadata request',fetchFn,provider);
  const fields=data?.UserScript;
  if(!fields||typeof fields!=='object'||Array.isArray(fields))
    throw Error('OpenUserJS did not return usable script metadata.');
  const value=(key,limit)=>{
    const entries=Object.hasOwn(fields,key)?fields[key]:null;
    return Array.isArray(entries)&&entries.length===1?safeText(entries[0]?.value,limit):'';
  };
  const name=value('name',160);
  if(!name)throw Error('OpenUserJS did not return a unique script name.');
  // A license declaration is text evidence, not a verified license or link.
  const license=value('license',160).split(';',1)[0].trim();
  return {name,version:value('version',48),description:value('description',320),license};
}

export async function searchCatalog(query,fetchFn=fetch){
  return catalogRows(await requestJson(catalogUrl(query),'search',fetchFn));
}

export async function checkRevisionHistory(id,slug,fetchFn=fetch){
  return revisionRows(await requestJson(revisionHistoryUrl(id,slug),'history',fetchFn),id,slug);
}

export function scriptCatUrl(query){
  if(typeof query!=='string'||query.trim().length<2||query.length>MAX_QUERY)throw Error('Enter 2 to 80 search characters.');
  const url=new URL('https://scriptcat.org/api/v2/scripts');
  url.search=new URLSearchParams({page:'1',size:String(visibleLimit),script_type:'0',sort:'today_download',keyword:query.trim()}).toString();
  return url;
}

export function scriptCatRows(data){
  if(data?.code!==0||!Array.isArray(data?.data?.list))throw Error('ScriptCat did not return a public listing array.');
  const source=data.data.list, found=[], seen=new Set();
  for(const row of source){
    if(!idOk(row?.id)||seen.has(row.id))continue;
    const name=safeText(row.name,160);
    if(!name)continue;
    const author=safeText(row.username,60);
    seen.add(row.id);
    found.push({id:row.id,name,description:safeText(row.description,320),version:safeText(row.script?.version,48),
      authors:author?[author]:[],url:'https://scriptcat.org/en/script-show-page/'+row.id});
    if(found.length===visibleLimit)break;
  }
  if(source.length&&!found.length)throw Error('ScriptCat did not return a usable listing.');
  return found;
}

export async function searchScriptCat(query,fetchFn=fetch){
  return scriptCatRows(await requestJson(scriptCatUrl(query),'search',fetchFn,'ScriptCat'));
}

const scriptCatHistoryLimit=20;
export function scriptCatHistoryUrl(id){
  if(!idOk(id))throw Error('No verified ScriptCat history route for this listing.');
  return new URL('https://scriptcat.org/api/v2/scripts/'+id+'/versions?page=1&size='+scriptCatHistoryLimit);
}

export function scriptCatHistoryRows(data,id){
  scriptCatHistoryUrl(id);
  const list=data?.data?.list,total=data?.data?.total;
  if(data?.code!==0||!Array.isArray(list)||list.length>scriptCatHistoryLimit||
     !Number.isSafeInteger(total)||total<list.length)
    throw Error('ScriptCat did not return a bounded public version list.');
  const seen=new Map(),labels=new Map(),rows=[];
  for(const row of list){
    if(typeof row?.code==='string'&&row.code.length)
      throw Error('ScriptCat returned source where only version metadata was expected.');
    if(!idOk(row?.id)||row.script_id!==id||row.status!==1||![1,2].includes(row.is_pre_release)||
       !Number.isSafeInteger(row.createtime)||row.createtime<0||row.createtime>253402300799)continue;
    const label=safeText(row.version,48);
    if(!label)continue;
    if(appendVerifiedRevision(seen,rows,{revision:String(row.id),label,date:new Date(row.createtime*1000).toISOString(),
      channel:row.is_pre_release===1?'Prerelease':'Stable'},'ScriptCat'))
      labels.set(label,(labels.get(label)||0)+1);
  }
  if(list.length&&!rows.length)throw Error('ScriptCat did not return usable public version metadata.');
  rows.sort((a,b)=>b.date.localeCompare(a.date)||Number(b.revision)-Number(a.revision));
  return {total,rows:rows.map(row=>({...row,reusedLabel:labels.get(row.label)>1})),
    historyUrl:'https://scriptcat.org/en/script-show-page/'+id+'/version'};
}

export async function checkScriptCatHistory(id,fetchFn=fetch){
  return scriptCatHistoryRows(await requestJson(scriptCatHistoryUrl(id),'history',fetchFn,'ScriptCat'),id);
}
export function githubCatalogUrl(query){
  const phrase=typeof query==='string'?query.trim().replace(/\s+/gu,' '):'';
  if(phrase.length<2 || phrase.length>MAX_QUERY || !/^[\p{L}\p{M}\p{N} ._+-]+$/u.test(phrase) ||
     !/[\p{L}\p{N}]/u.test(phrase)){
    throw Error('For GitHub, enter 2 to 80 plain search characters without search qualifiers.');
  }
  const url=new URL('https://api.github.com/search/repositories');
  url.searchParams.set('q','"'+phrase+'" topic:userscript in:name,description is:public');
  url.searchParams.set('per_page',String(visibleLimit));
  return url;
}

export function githubCatalogRows(data){
  if(data?.incomplete_results===true)throw Error('GitHub could not finish this search. Try fewer words.');
  const source=data?.items;
  if(!Array.isArray(source))throw Error('GitHub did not return a public repository list.');
  const found=[],seenIds=new Set(),seenNames=new Set();
  for(const row of source){
    if(!idOk(row?.id)||row.private!==false||row.visibility!=='public'||
       !Array.isArray(row.topics)||!row.topics.includes('userscript'))continue;
    const full=row.full_name, owner=row.owner?.login;
    if(typeof full!=='string' || !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/u.test(full) ||
       typeof owner!=='string'||!full.startsWith(owner+'/') || /\/\.{1,2}$/u.test(full))continue;
    const link='https://github.com/'+full;
    if(row.html_url!==link || seenIds.has(row.id) || seenNames.has(full.toLowerCase()))continue;
    seenIds.add(row.id);seenNames.add(full.toLowerCase());
    const spdx=row.license?.spdx_id;
    const license=typeof spdx==='string'&&/^[A-Za-z0-9][A-Za-z0-9.+-]{0,79}$/u.test(spdx)&&
      !['NOASSERTION','OTHER','NONE'].includes(spdx)?spdx:null;
    found.push({id:row.id,name:full,description:safeText(row.description,320),version:'',authors:[],url:link,
      ...(license?{license}:{}),...(row.archived===true?{archived:true}:{})});
    if(found.length===visibleLimit)break;
  }
  if(source.length&&!found.length)throw Error('GitHub did not return a usable public userscript repository.');
  return found;
}

export async function searchGithubCatalog(query,fetchFn=fetch){
  return githubCatalogRows(await requestJson(githubCatalogUrl(query),'search',fetchFn,'GitHub'));
}

const githubReleaseLimit=10;
const githubApiOrigin='https://api.github.com';
const githubWebOrigin='https://github.com';
const githubName=/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/u;
export function githubReleasesUrl(name){
  if(typeof name!=='string'||!githubName.test(name)||/\/\.{1,2}$/u.test(name))
    throw Error('No verified GitHub release route for this repository.');
  const url=new URL('/repos/'+name+'/releases',githubApiOrigin);
  url.searchParams.set('per_page',String(githubReleaseLimit));
  return url;
}

export function githubReleaseRows(data,name){
  const releases=githubReleasesUrl(name);
  if(!Array.isArray(data)||data.length>githubReleaseLimit)
    throw Error('GitHub did not return a bounded release list.');
  const githubPath='/'+name+'/releases/tag/';
  const seen=new Map(),rows=[];
  for(const row of data){
    if(!idOk(row?.id)||row.draft!==false||typeof row.prerelease!=='boolean')continue;
    if(row.url!==releases.origin+releases.pathname+'/'+row.id||typeof row.html_url!=='string'||row.html_url.length>480)continue;
    const href=parseUrl(row.html_url);
    if(!href||href.origin!==githubWebOrigin||href.username||href.password||href.search||href.hash||
       !href.pathname.startsWith(githubPath))continue;
    const tag=row.tag_name,label=safeText(tag,96),date=checkedRevisionDate(row.published_at);
    if(!label||label!==tag||tag.split('/').some(part=>!part||part==='.'||part==='..')||!date)continue;
    try {if(decodeURIComponent(href.pathname.slice(githubPath.length))!==tag)continue;}catch {continue;}
    appendVerifiedRevision(seen,rows,{revision:String(row.id),label,date,channel:row.prerelease?'Prerelease':'Stable',
      url:href.href},'GitHub');
  }
  if(data.some(row=>row?.draft!==true)&&!rows.length)
    throw Error('GitHub did not return a verifiable release listing.');
  return {rows,total:rows.length};
}
export async function checkGithubReleases(name,fetchFn=fetch){
  return githubReleaseRows(await requestJson(githubReleasesUrl(name),'history',fetchFn,'GitHub'),name);
}

const gitlabOrigin='https://gitlab.com';
export function gitlabCatalogUrl(query){
  if(typeof query!=='string'||query.trim().length<2||query.length>MAX_QUERY||
     /[\u0000-\u001f\u007f-\u009f]/u.test(query))throw Error('Enter 2 to 80 search characters.');
  const url=new URL('/api/v4/projects',gitlabOrigin);
  url.search=new URLSearchParams({search:query.trim(),visibility:'public',simple:'true',
    per_page:String(visibleLimit)}).toString();
  return url;
}

export function gitlabCatalogRows(data){
  if(!Array.isArray(data))throw Error('GitLab did not return a public repository list.');
  const found=[],ids=new Set(),names=new Set();
  for(const row of data){
    if(!idOk(row?.id)||row.visibility!=='public'||typeof row.path_with_namespace!=='string')continue;
    const full=row.path_with_namespace;
    if(full.length>400)continue;
    const parts=full.split('/');
    if(parts.length<2||!parts.every(part=>/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}$/u.test(part)))continue;
    if(row.path!==parts.at(-1)||row.namespace?.full_path!==parts.slice(0,-1).join('/'))continue;
    const url=gitlabOrigin+'/'+full, key=full.toLowerCase();
    if(row.web_url!==url||ids.has(row.id)||names.has(key))continue;
    ids.add(row.id);names.add(key);
    found.push({id:row.id,name:full,description:safeText(row.description,320),version:'',authors:[],url,
      ...(row.archived===true?{archived:true}:{})});
    if(found.length===visibleLimit)break;
  }
  if(data.length&&!found.length)throw Error('GitLab did not return a usable public repository.');
  return found;
}

export async function searchGitlabCatalog(query,fetchFn=fetch){
  return gitlabCatalogRows(await requestJson(gitlabCatalogUrl(query),'search',fetchFn,'GitLab'));
}

export function codebergCatalogUrl(query){
  if(typeof query!=='string'||query.trim().length<2||query.length>MAX_QUERY||
     /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(query))
    throw Error('Enter 2 to 80 plain search characters.');
  const url=new URL('/api/v1/repos/search',codebergOrigin);
  url.search=new URLSearchParams({q:query.trim(),limit:String(visibleLimit),private:'false'}).toString();
  return url;
}

export function codebergCatalogRows(data){
  const rows=data?.data;
  if(data?.ok!==true||!Array.isArray(rows)||rows.length>visibleLimit)
    throw Error('Codeberg did not return a bounded public repository list.');
  const found=[],ids=new Set(),names=new Set();
  for(const row of rows){
    if(!idOk(row?.id)||row.private!==false||row.internal===true||typeof row.full_name!=='string')continue;
    const full=row.full_name,key=full.toLowerCase();
    if(!isCodebergRepositoryPath('/'+full))continue;
    const [owner,repo]=full.split('/');
    const url=codebergOrigin+'/'+full;
    if(row.owner?.login!==owner||row.name!==repo||row.html_url!==url||ids.has(row.id)||names.has(key))continue;
    ids.add(row.id);names.add(key);
    found.push({id:row.id,name:full,description:safeText(row.description,320),version:'',authors:[],url,
      ...(row.archived===true?{archived:true}:{})});
  }
  if(rows.length&&!found.length)throw Error('Codeberg did not return a verifiable public repository.');
  return found;
}
export async function searchCodebergCatalog(query,fetchFn=fetch){
  return codebergCatalogRows(await requestJson(codebergCatalogUrl(query),'search',fetchFn,'Codeberg'));
}

const catalogSearches=Object.freeze({
  greasyfork:searchCatalog,scriptcat:searchScriptCat,github:searchGithubCatalog,
  gitlab:searchGitlabCatalog,codeberg:searchCodebergCatalog,
});

export async function searchCatalogGroup(mode,query,fetchFn=fetch,onGroup=()=>{}){
  if(!Object.hasOwn(catalogGroups,mode))throw Error('Unknown catalog group.');
  // Validate for every destination before the first network request.
  if(mode==='all'){githubCatalogUrl(query);gitlabCatalogUrl(query);codebergCatalogUrl(query);}
  catalogUrl(query);
  return Promise.all(catalogGroups[mode].map(async source=>{
    let group;
    try {group={source,rows:await catalogSearches[source](query,fetchFn)};}
    catch(error){group={source,error:String(error?.message||'Request failed.').slice(0,150)};}
    onGroup(group);
    return group;
  }));
}
export const searchTwoScriptCatalogs=(query,fetchFn,onGroup)=>searchCatalogGroup('both',query,fetchFn,onGroup);
