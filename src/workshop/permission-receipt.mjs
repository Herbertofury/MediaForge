const validPermission=/^[A-Za-z][A-Za-z0-9._-]{0,79}$/u;
const patternLimit=512;
function names(value,emptyAllowed){
  if(value===undefined&&emptyAllowed)return [];
  if(!Array.isArray(value)||value.length>patternLimit||value.some(name=>typeof name!=='string'||!validPermission.test(name)))
    throw Error('Permission names were not available in the expected format.');
  return [...new Set(value)].sort();
}

export function summarizeWorkshopPermissions(manifest, grants){
  if(!manifest||typeof manifest!=='object')throw Error('Manifest not available.');
  const required=names(manifest.permissions,true);
  const optional=names(manifest.optional_permissions,true);
  if(grants===null)return {required,optional,granted:null,originCount:null,webCoverage:null,userscripts:null};
  const granted=names(grants?.permissions,false),supplied=grants?.origins;
  if(!Array.isArray(supplied)||supplied.length>patternLimit||
     supplied.some(pattern=>typeof pattern!=='string'||!pattern||pattern.length>4096))
    throw Error('Browser host access was not available in the expected format.');
  const origins=new Set(supplied);
  const coverage=!origins.size?'none':
    origins.has('<all_urls>')?'all-supported':
    origins.has('*://*/*')||origins.has('http://*/*')&&origins.has('https://*/*')?'all-web':
    'limited-patterns';
  return {required,optional,granted,originCount:origins.size,webCoverage:coverage,
    userscripts:granted.includes('userScripts')};
}

const dnsLabel='[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const exactDns=new RegExp('^(?:'+dnsLabel+'\\.)+'+dnsLabel+'$','u');
export function workshopHostPattern(value){
  try{
    if(typeof value!=='string'||value.length>261)throw Error();
    const parsed=new URL(value.trim());
    const host=parsed.hostname;
    if(parsed.protocol!=='https:'||parsed.origin!==value.trim()||
       !exactDns.test(host)||!/[a-z]/u.test(host.split('.').at(-1)))throw Error();
    return parsed.origin+'/*';
  }catch {throw Error('Enter one exact HTTPS origin with no path, query, port, credentials, or wildcard.');}
}
export function workshopEngineState(manifest,hasApi){
  const {required,optional}=summarizeWorkshopPermissions(manifest,null);
  if(!required.includes('userScripts')&&!optional.includes('userScripts'))return 'not-declared';
  return hasApi===true?'api-visible':'api-unavailable';
}
