import { extractUserscriptHeader, inspectUserscriptMetadata } from './script-metadata.js';

export const MAX_NATIVE_SCRIPT_BYTES = 256 * 1024;
export const idPrefix = 'mfgx-reviewed-';
const descriptive = new Set([
  'name','namespace','version','description','author','copyright','license','tag',
  'match','exclude-match','grant','run-at','noframes',
]);
const schedules = new Set(['document-start','document-end','document-idle']);
const styleBridge=Object.freeze({
  GM_addStyle:`var GM_addStyle = (css) => {
  const style = document.createElement('style');
  style.textContent = css;
  return (document.head || document.documentElement).appendChild(style);
};`,
  'GM.addStyle':`var GM = Object.freeze({addStyle: async (css) => {
  const style = document.createElement('style');
  style.textContent = css;
  return (document.head || document.documentElement).appendChild(style);
}});`
});

const infoGrants=new Set(['GM_info','GM.info']);
const logGrant='GM_log';
const logBridge='var GM_log = (message) => { console.log(message); };';
const grantHelp='Declare @grant none or only the supported style, script metadata and console APIs.';
function acceptsGrant(grant){
  return Object.hasOwn(styleBridge,grant)||infoGrants.has(grant)||grant===logGrant;
}
// Only known declaration names and syntactically bounded GM identifiers appear
// in a refusal. Never echo metadata values, destinations, or script content.
function declarationRefusal(known){
  const names=known.slice(0,5).map(key=>'@'+key).join(', ');
  return 'This preview cannot honor '+(names?names+(known.length>5?', and others':''):'one or more script declarations')+'. Nothing was installed.';
}
function unsupportedGrantRefusal(grants){
  const names=grants.filter(key=>/^GM(?:_|\.)[a-zA-Z][a-zA-Z0-9_]{0,35}$/u.test(key));
  const shown=names.slice(0,3);
  const others=grants.length-shown.length;
  const detail=shown.join(', ')+(others?(shown.length?' and ':'')+others+' other declaration'+(others===1?'':'s'):'');
  return 'Declare @grant none or only the supported APIs. Unsupported: '+detail+'.';
}
function metadataBridge({code,fields,grants,matches,excludeMatches,timing}){
  const info={scriptHandler:'MediaForge Workshop',version:'0.1.0',scriptWillUpdate:false,
    scriptMetaStr:extractUserscriptHeader(code),
    script:{name:fields.name[0],namespace:fields.namespace?.[0]??'',version:fields.version?.[0]??'',
      description:fields.description?.[0]??'',matches,excludeMatches,grant:grants,runAt:timing,noframes:true}};
  // Serialized JSON is parsed as data, never as source from a declaration.
  const read=`(() => { const data = JSON.parse(${JSON.stringify(JSON.stringify(info))});
    for (const field of ['matches','excludeMatches','grant']) Object.freeze(data.script[field]);
    Object.freeze(data.script); return Object.freeze(data); })()`;
  const legacy=grants.includes('GM_info'),modern=grants.includes('GM.info');
  const sources=[legacy?`var GM_info = ${read};`:'',
    modern?`var GM = Object.freeze({...((typeof GM === 'object' && GM) || {}),info:${legacy?'GM_info':read}});`:''];
  const bridge=sources.filter(Boolean).join('\n');
  if(new TextEncoder().encode(bridge).byteLength>MAX_NATIVE_SCRIPT_BYTES)
    throw Error('Script metadata exceeds the companion bridge budget');
  return {code:bridge};
}

export function scope(origin) {
  const parsed = new URL(origin);
  // HTTP is reserved for the loopback acceptance fixture, never a remote host.
  if (parsed.origin !== origin || parsed.port ||
      !(parsed.protocol === 'https:' || parsed.origin === 'http://127.0.0.1') ||
      !/^[a-z0-9.-]+$/u.test(parsed.hostname)) throw Error('Invalid exact site');
  return parsed.origin;
}

export function executionOrigin(origin, exactHttpsPort=false) {
  const accepted=scope(origin);
  return exactHttpsPort && accepted.startsWith('https:') ? accepted+':443' : accepted;
}

function patterns(values, site) {
  if (values.length > 32) throw Error('Too many site patterns');
  const prefix = site + '/';
  for (const pattern of values) {
    if (!pattern.startsWith(prefix) ||
        !/^[a-zA-Z0-9_~!$&'()+,;=@%.*\/-]*$/u.test(pattern.slice(prefix.length))) {
      throw Error('Only exact accepted host and path patterns are supported');
    }
  }
  return [...new Set(values)];
}

export async function reviewNativeScript(buffer, site, exactHttpsPort=false) {
  if (!(buffer instanceof ArrayBuffer) || !buffer.byteLength || buffer.byteLength > MAX_NATIVE_SCRIPT_BYTES) {
    throw Error('Choose a local script of up to 256 KiB');
  }
  const origin = scope(site);
  const bytes = buffer.slice(0);
  const code = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const rules = inspectUserscriptMetadata(code);
  const requestedGrants=rules.fields.grant??[];
  if(requestedGrants.includes('none')&&requestedGrants.some(grant=>grant!=='none'))
    throw Error(grantHelp+' @grant none cannot be combined with another API.');
  if (rules.status !== 'ok' || rules.fields.name?.length !== 1) {
    throw Error('This preview cannot honor missing, malformed or ambiguous script metadata.');
  }
  const unknown=new Set(rules.unknown);
  const unsupported=Object.keys(rules.fields).filter(key=>!unknown.has(key)&&!descriptive.has(key)&&!/^(name|description):/.test(key));
  if(unknown.size||unsupported.length)throw Error(declarationRefusal(unsupported));
  const grants=[...new Set(requestedGrants)].sort();
  const noApis=grants.length===1 && grants[0]==='none';
  if(!grants.length)throw Error(grantHelp);
  if(grants.length!==requestedGrants.length)throw Error(grantHelp+' Remove duplicate @grant declarations.');
  if(!noApis){
    const refused=grants.filter(grant=>!acceptsGrant(grant));
    if(refused.length)throw Error(unsupportedGrantRefusal(refused));
  }
  const matches = patterns(rules.fields.match ?? [], origin);
  if (!matches.length) throw Error('Declare at least one exact-site @match');
  const excludeMatches = patterns(rules.fields['exclude-match'] ?? [], origin);
  const execution=executionOrigin(origin,exactHttpsPort);
  const browserMatches=rows=>execution===origin?rows:rows.map(path=>execution+path.slice(origin.length));
  const requested = rules.fields['run-at'] ?? [];
  const timing = requested[0] ?? 'document-idle';
  if (requested.length > 1 || !schedules.has(timing)) throw Error('Unsupported startup timing');
  const styles=grants.filter(grant=>Object.hasOwn(styleBridge,grant));
  if(styles.length&&timing==='document-start')throw Error('Style APIs require document-end or document-idle in this companion');
  const runAt = timing.replace('-', '_');
  const helpers=styles.map(grant=>({code:styleBridge[grant]}));
  if(grants.includes(logGrant))helpers.push({code:logBridge});
  const effectiveMatches=browserMatches(matches),effectiveExclusions=browserMatches(excludeMatches);
  if(grants.some(grant=>infoGrants.has(grant)))helpers.push(metadataBridge({code,fields:rules.fields,grants,
    matches:effectiveMatches,excludeMatches:effectiveExclusions,timing}));
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map(n => n.toString(16).padStart(2,'0')).join('');
  return {
    name:rules.fields.name[0], origin, digest, grants,
    registration:{
      id:idPrefix + digest, world:'USER_SCRIPT', worldId:idPrefix + digest, allFrames:false,
      matches:effectiveMatches, excludeMatches:effectiveExclusions, runAt,
      js:[...helpers,{code}],
    }
  };
}
