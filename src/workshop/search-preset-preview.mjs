// Imports never provide a navigation address. In the explicit search step
// only recognized first-party templates can select a compiled-in provider.
export const MAX_PRESET_BYTES = 512 * 1024;
const MAX_GROUPS = 128, MAX_ENTRIES = 1200;
const known=Object.freeze({
  google:['https://www.google.com/search','q'],
  duckduckgo:['https://duckduckgo.com/','q'],
  wikipedia:['https://en.wikipedia.org/wiki/Special:Search','search'],
});
export function knownPresetTarget(id,query) {
  if(typeof id!=='string' || !Object.hasOwn(known,id) || typeof query!=='string' ||
      !query.trim() || query.length>240) return null;
  const [base,key]=known[id], url=new URL(base);
  url.searchParams.set(key,query.trim());
  return url.href;
}
const GROUP_FIELDS = new Set(['type','icon','openInNewTab','sites']);
const SITE_FIELDS = new Set(['name','url','icon','description']);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const cleanLabel = value => typeof value === 'string' ?
  value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,' ').trim().slice(0,120) : '';

function classify(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 4096 || /[\s\\\u0000-\u001f\u007f]/u.test(raw)) return {state:'invalid'};
  if (!raw.startsWith('https://')) return {state:'advanced'};
  const authority=raw.slice(8).split(/[/?#]/u,1)[0];
  if (!/^[a-z0-9.-]+$/iu.test(authority) || !authority.includes('.') || authority.endsWith('.')) return {state:'advanced'};
  let parsed;
  try { parsed = new URL(raw); } catch { return {state:'invalid'}; }
  if (parsed.username || parsed.password || parsed.port || parsed.protocol!=='https:' || parsed.hostname==='localhost' ||
      /^[\d.]+$/u.test(parsed.hostname) || /\.(?:local|localhost|internal|test)$/u.test(parsed.hostname)) return {state:'advanced'};
  const host=parsed.hostname; // normalized ASCII, no history/path/token/header reflection
  const sharp=raw.includes('#'), hasDynamic=/%(?![a-fA-F0-9]{2})|[{}]/u;
  if (sharp || /[{}]/u.test(raw)) return {state:'advanced',host};
  if (!raw.includes('%s')) return {state:hasDynamic.test(raw)?'advanced':'bookmark',host};
  const q=raw.indexOf('?');
  if (q<0 || hasDynamic.test(raw.slice(0,q)) || raw.split('%s').length!==2) return {state:'advanced',host};
  const fields=raw.slice(q+1).split('&');
  const field=fields.find(entry=>/^[a-zA-Z0-9_.-]{1,64}=%s$/u.test(entry));
  if (!field || fields.some(entry=>entry!==field && hasDynamic.test(entry))) return {state:'advanced',host};
  const pairs=[...parsed.searchParams];
  if (new Set(pairs.map(([name])=>name)).size!==pairs.length) return {state:'advanced',host};
  const provider=pairs.length===1 && Object.entries(known).find(([, [base,key]])=>raw===base+'?'+key+'=%s');
  return {state:'keyword',host,...(provider?{provider:provider[0]}:{})};
}

export function inspectSearchPresetCollection(bytes) {
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength>MAX_PRESET_BYTES) return {status:'too-large'};
  let data;
  try { data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)); }
  catch { return {status:'invalid-json'}; }
  if (!Array.isArray(data) || data.some(group=>!record(group) || !Array.isArray(group.sites))) return {status:'expected-groups'};
  if (data.length>MAX_GROUPS || data.reduce((sum,group)=>sum+group.sites.length,0)>MAX_ENTRIES) return {status:'too-many'};
  const counts={keyword:0,bookmark:0,advanced:0,invalid:0}, rows=[];
  for(const [g,group] of data.entries()){
    const groupName=cleanLabel(group.type)||'Group '+(g+1);
    const groupAdvanced=Object.keys(group).some(key=>!GROUP_FIELDS.has(key));
    for(const site of group.sites){
      const name=record(site)?cleanLabel(site.name):'';
      const row={index:rows.length+1,group:groupName,name:name||'Unnamed preset',state:'invalid'};
      if(name) {
        const info=classify(site.url);
        row.state=info.state!=='invalid' && (groupAdvanced || Object.keys(site).some(key=>!SITE_FIELDS.has(key))) ? 'advanced' : info.state;
        if(info.host) row.host=info.host;
        if(row.state==='keyword' && info.provider) row.provider=info.provider;
      }
      counts[row.state]++;
      rows.push(row);
    }
  }
  return {status:'reviewed',counts,rows};
}
