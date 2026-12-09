const endpoint='https://api.greasyfork.org/en/scripts.json';
const listingBase='https://greasyfork.org/en/scripts/';
export const MAX_QUERY=80;
const responseLimit=256*1024;
const visibleLimit=12;

const safeText=(value,limit)=>typeof value==='string'?
  value.slice(0,limit).replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,' ').trim():'';

export function catalogUrl(query){
  if(typeof query!=='string' || query.trim().length<2 || query.length>MAX_QUERY)throw Error('Enter 2 to 80 search characters.');
  const url=new URL(endpoint);url.searchParams.set('q',query.trim());return url;
}

export function catalogRows(data){
  if(!Array.isArray(data))throw Error('Greasy Fork did not return a listing array.');
  const found=[];const seen=new Set();
  for(const row of data){
    if(!Number.isSafeInteger(row?.id)||row.id<=0||seen.has(row.id))continue;
    const name=safeText(row.name,160);
    if(!name)continue;
    seen.add(row.id);
    const authors=Array.isArray(row.users)?row.users.slice(0,4).map(author=>safeText(author?.name,60)).filter(Boolean):[];
    found.push({id:row.id,name,description:safeText(row.description,320),version:safeText(row.version,48),authors,url:listingBase+row.id});
    if(found.length===visibleLimit)break;
  }
  if(data.length && !found.length)throw Error('Greasy Fork did not return a usable listing.');
  return found;
}

export async function searchCatalog(query,fetchFn=fetch){
  const url=catalogUrl(query);
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),8500);
  try {
    const response=await fetchFn(url,{method:'GET',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',cache:'no-store',headers:{Accept:'application/json'},signal:controller.signal});
    if(response.status===429)throw Error('Greasy Fork is limiting searches. Try again later.');
    if(!response.ok)throw Error('Greasy Fork did not allow or complete this request.');
    if(!/^application\/json(?:\s*;|$)/iu.test(response.headers.get('content-type')||'') || !response.body)
      throw Error('Greasy Fork did not return JSON.');
    const length=Number(response.headers.get('content-length'));
    if(length>responseLimit)throw Error('The search response is too large. Try a more specific search.');
    const reader=response.body.getReader(); let received=0,text='';
    const decoder=new TextDecoder('utf-8',{fatal:true});
    try {
      for(;;){
        const {done,value}=await reader.read();
        if(done)break;
        received+=value.byteLength;
        if(received>responseLimit)throw Error('The search response is too large. Try a more specific search.');
        text+=decoder.decode(value,{stream:true});
      }
      text+=decoder.decode();
    } catch(error) {await reader.cancel().catch(()=>{});throw error;}
    finally {reader.releaseLock();}
    let data;
    try {data=JSON.parse(text);} catch {throw Error('Greasy Fork did not return valid JSON.');}
    return catalogRows(data);
  } catch(error) {
    if(controller.signal.aborted)throw Error('Greasy Fork search timed out. You can retry.');
    if(error instanceof TypeError)throw Error('Could not connect to the Greasy Fork catalog.');
    throw error;
  } finally {clearTimeout(timeout);}
}
