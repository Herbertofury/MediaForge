import { extractUserscriptHeader, inspectUserscriptMetadata } from './script-metadata.js';

export const MAX_NATIVE_SCRIPT_BYTES = 256 * 1024;
const idPrefix = 'mfgx-reviewed-';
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

function scope(origin) {
  const parsed = new URL(origin);
  // HTTP is reserved for the loopback acceptance fixture, never a remote host.
  if (parsed.origin !== origin || parsed.port ||
      !(parsed.protocol === 'https:' || parsed.origin === 'http://127.0.0.1') ||
      !/^[a-z0-9.-]+$/u.test(parsed.hostname)) throw Error('Invalid exact site');
  return parsed.origin;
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

export async function reviewNativeScript(buffer, site) {
  if (!(buffer instanceof ArrayBuffer) || !buffer.byteLength || buffer.byteLength > MAX_NATIVE_SCRIPT_BYTES) {
    throw Error('Choose a local script of up to 256 KiB');
  }
  const origin = scope(site);
  const bytes = buffer.slice(0);
  const code = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const rules = inspectUserscriptMetadata(code);
  if (rules.status !== 'ok' || rules.fields.name?.length !== 1 || rules.unknown.length ||
      Object.keys(rules.fields).some(key => !descriptive.has(key) && !/^(name|description):/.test(key))) {
    throw Error('This preview cannot honor one or more script declarations');
  }
  const requestedGrants=rules.fields.grant??[];
  const grants=[...new Set(requestedGrants)].sort();
  const noApis=grants.length===1 && grants[0]==='none';
  if(!grants.length||grants.length!==requestedGrants.length||
     (!noApis&&grants.some(grant=>!Object.hasOwn(styleBridge,grant)&&!infoGrants.has(grant)&&grant!==logGrant))) {
    throw Error('Declare @grant none or only the supported style, script metadata and console APIs');
  }
  const matches = patterns(rules.fields.match ?? [], origin);
  if (!matches.length) throw Error('Declare at least one exact-site @match');
  const excludeMatches = patterns(rules.fields['exclude-match'] ?? [], origin);
  const requested = rules.fields['run-at'] ?? [];
  const timing = requested[0] ?? 'document-idle';
  if (requested.length > 1 || !schedules.has(timing)) throw Error('Unsupported startup timing');
  const styles=grants.filter(grant=>Object.hasOwn(styleBridge,grant));
  if(styles.length&&timing==='document-start')throw Error('Style APIs require document-end or document-idle in this companion');
  const runAt = timing.replace('-', '_');
  const helpers=styles.map(grant=>({code:styleBridge[grant]}));
  if(grants.includes(logGrant))helpers.push({code:logBridge});
  if(grants.some(grant=>infoGrants.has(grant)))helpers.push(metadataBridge({code,fields:rules.fields,grants,matches,excludeMatches,timing}));
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map(n => n.toString(16).padStart(2,'0')).join('');
  return {
    name:rules.fields.name[0], origin, digest, grants,
    registration:{
      id:idPrefix + digest, world:'USER_SCRIPT', worldId:idPrefix + digest, allFrames:false, matches, excludeMatches, runAt,
      js:[...helpers,{code}],
    }
  };
}

// The user-facing caller must separately request and obtain browser site
// permission from an explicit gesture. This function never requests access,
// expands scope, silently replaces an existing registration, or uses another
// injection API if browser User Scripts is unavailable.
export async function activateReviewedNativeScript({api, permissions, bytes, expectedDigest, origin}) {
  const plan = await reviewNativeScript(bytes, origin);
  if (expectedDigest !== plan.digest) throw Error('The reviewed script bytes changed');
  if (!await permissions.contains({origins:[plan.origin + '/*']})) throw Error('Site access has not been granted');
  if(typeof api?.getWorldConfigurations!=='function'||typeof api.getScripts!=='function'||
     typeof api.unregister!=='function'){
    throw Error('This browser cannot verify a separate execution world for each script');
  }
  const id = plan.registration.id;
  await api.register([plan.registration]);
  try {
    const actual = await readSlot(api,id,origin);
    if(actual.digest!==plan.digest)throw Error('Registered script bytes could not be verified');
  } catch {
    try {
      await api.unregister({ids:[id]});
      const remaining = await api.getScripts({ids:[id]});
      if(!Array.isArray(remaining)||remaining.length)throw Error('Removal not verified');
    } catch {
      throw Error('Browser did not verify this registration or its removal. Remove the developer companion before reloading the site.');
    }
    throw Error('Browser did not verify a separate execution world. Removal was verified.');
  }
  return id;
}

export async function deactivateReviewedNativeScript(api, id) {
  if (typeof id !== 'string' || !/^mfgx-reviewed-[0-9a-f]{64}$/u.test(id)) {
    throw Error('A reviewed script ID is required');
  }
  // The browser can report an error after removing the slot. Verify absence
  // separately, and never report success based on the mutation call alone.
  try {await api.unregister({ids:[id]});}catch {}
  const remaining=await api.getScripts({ids:[id]});
  if(!Array.isArray(remaining)||remaining.length)throw Error('Browser did not verify removal');
}

// Keep the browser registration ID stable across reviewed versions. The ID
// names the original slot; only a fresh digest describes its current bytes.
// The isolated caller serializes all slot edits under the same browser lock.
function sameScope(a,b) {
  const samePatterns=(left,right)=>Array.isArray(left) && Array.isArray(right) &&
    JSON.stringify([...left].sort())===JSON.stringify([...right].sort());
  return a?.world==='USER_SCRIPT' && a.allFrames===false && a.runAt===b.runAt &&
    samePatterns(a.matches,b.matches) && samePatterns(a.excludeMatches??[],b.excludeMatches??[]);
}

async function readSlot(api,id,origin) {
  const entries=await api.getScripts({ids:[id]});
  const current=Array.isArray(entries)&&entries.length===1?entries[0]:null;
  if(current?.id!==id)throw Error('The existing registration could not be verified');
  return inspectReviewedNativeRegistration(current,origin);
}

export async function inspectReviewedNativeRegistration(current,origin) {
  const sources=current?.js;
  if(!/^mfgx-reviewed-[0-9a-f]{64}$/u.test(current?.id)||
     !Array.isArray(sources)||sources.length<1||sources.length>5||
     sources.some(source=>typeof source?.code!=='string'||source.code.length>MAX_NATIVE_SCRIPT_BYTES||source.file!==undefined))
    throw Error('The existing registration could not be verified');
  const old=await reviewNativeScript(new TextEncoder().encode(sources.at(-1).code).buffer,origin);
  if(!sameScope(current,old.registration)||current.worldId!==current.id||
     sources.length!==old.registration.js.length||
     sources.some((source,index)=>source.code!==old.registration.js[index].code))
    throw Error('The existing browser settings differ from the reviewed source or its execution world');
  return old;
}

export async function replaceReviewedNativeScript({api,permissions,id,origin,expectedCurrentDigest,expectedDigest,bytes,beforeUpdate}) {
  if(typeof id!=='string' || !/^mfgx-reviewed-[0-9a-f]{64}$/u.test(id)) throw Error('A reviewed script ID is required');
  const next=await reviewNativeScript(bytes,origin);
  if(next.digest!==expectedDigest) throw Error('The reviewed script bytes changed');
  const current=await readSlot(api,id,origin);
  if(current.digest!==expectedCurrentDigest) throw Error('The registered version changed before this review');
  if(!sameScope(current.registration,next.registration)||current.grants.join(',')!==next.grants.join(','))
    throw Error('This update changes the approved scope, startup timing or script APIs');
  if(!await permissions.contains({origins:[next.origin+'/*']})) throw Error('Site access has not been granted');
  if(next.digest===current.digest) return {id,digest:next.digest,changed:false};
  // Local recovery storage can fail. Save the previous version after all
  // authorization checks, but before making the first browser mutation.
  beforeUpdate?.({currentDigest:current.digest,nextDigest:next.digest,code:current.registration.js.at(-1).code});
  // Normal updates are atomic. After an uncertain result, keep only a
  // browser-confirmed copy of the previously approved bytes or disable the slot.
  const read=async()=>{try {return await readSlot(api,id,origin);}catch {return null;}};
  let submitted=false;
  try {await api.update([{id,js:next.registration.js}]);submitted=true;}catch {}
  const installed=await read();
  if(submitted&&installed?.digest===next.digest)return {id,digest:installed.digest,changed:true};
  if(installed?.digest===current.digest)
    throw Error('Updated browser registration could not be confirmed. The previous version is unchanged.');
  try {
    if(await permissions.contains({origins:[next.origin+'/*']}))
      await api.update([{id,js:current.registration.js}]);
  }catch {}
  const recovered=await read();
  if(recovered?.digest===current.digest)
    throw Error('Updated browser registration could not be confirmed. The previous version was restored.');
  // Unregister can itself reject when another browser action already
  // removed the registration. Read back absence independently.
  try {await api.unregister({ids:[id]});}catch {}
  let remaining;
  try {remaining=await api.getScripts({ids:[id]});}catch {}
  if(!Array.isArray(remaining)||remaining.length)
    throw Error('Could not verify the script or its removal. Turn off Allow User Scripts before opening the approved page.');
  throw Error('Updated browser registration could not be confirmed. The script was removed.');
}

// An approval is not evidence of a live registration after an extension
// upgrade or a browser-level disable. This read operation never activates,
// edits, or removes a registration, including when the browser API is absent.
export async function reviewedNativeRegistrationState({api,permissions,receipt}) {
  if(receipt?.state==='draft' || receipt?.state==='revoked') return {state:receipt.state};
  if(receipt?.state==='needs-review') return {state:'needs-review'};
  if(receipt?.state!=='approved' || !/^mfgx-reviewed-[0-9a-f]{64}$/u.test(receipt.id) ||
      !/^[0-9a-f]{64}$/u.test(receipt.digest)) return {state:'needs-review'};
  try {
    const origin=scope(receipt.origin);
    if(!await permissions.contains({origins:[origin+'/*']})) return {state:'permission-required'};
    const entries=await api.getScripts({ids:[receipt.id]});
    if(Array.isArray(entries)&&entries.length===0) return {state:'not-registered'};
    const installed=await readSlot({getScripts:async()=>entries},receipt.id,origin);
    if(installed.digest!==receipt.digest) return {state:'needs-review'};
    return {state:'registered',digest:installed.digest};
  } catch {
    return {state:'unverified'};
  }
}

// Download only the exact version and site shown when the owner opens the list.
// No call here can register, request permissions, or fetch a source.
export async function readReviewedNativeOriginal({api,id,origin,expectedDigest}) {
  if(typeof id!=='string' || !/^mfgx-reviewed-[0-9a-f]{64}$/u.test(id))throw Error('Unknown registered script');
  const site=scope(origin);
  const current=await readSlot(api,id,site);
  if(current.digest!==expectedDigest)throw Error('The registered version changed. Refresh its review before downloading.');
  return {digest:current.digest,bytes:new TextEncoder().encode(current.registration.js.at(-1).code)};
}

// This extension owns the reviewed prefix. Stop even unreadable registrations
// carrying that prefix, but do not touch other browser registrations or grants.
// Caller serializes this with every registration and persistent admission.
export async function stopReviewedNativeScripts(api) {
  async function ids() {
    const rows=await api.getScripts();
    if(!Array.isArray(rows))throw Error('Browser registrations could not be verified');
    return rows.filter(row=>typeof row?.id==='string'&&row.id.startsWith(idPrefix)).map(row=>row.id);
  }
  const active=await ids();
  if(active.length) {
    try {await api.unregister({ids:active});}catch {/* Verify actual outcome below. */}
  }
  if((await ids()).length)throw Error('Workshop registrations could not be stopped');
  return active.length;
}

// Caller must hold the companion lock. Read back first and last so withdrawing
// access cannot make a missing registration look like successful revocation.
export async function revokeReviewedSite({api,permissions,origin}) {
  const allowed=scope(origin)+'/';
  const grant={origins:[allowed+'*']};
  async function idsForSite() {
    const entries=await api.getScripts();
    if(!Array.isArray(entries))throw Error('Browser registrations could not be verified');
    return entries.filter(entry=>typeof entry?.id==='string' && entry.id.startsWith(idPrefix) &&
      Array.isArray(entry.matches) && entry.matches.some(match=>typeof match==='string'&&match.startsWith(allowed)))
      .map(entry=>{
        if(!/^mfgx-reviewed-[0-9a-f]{64}$/u.test(entry.id) ||
          !entry.matches.every(match=>typeof match==='string'&&match.startsWith(allowed))) {
          throw Error('A registration includes an unverified site scope');
        }
        return entry.id;
      });
  }
  const ids=await idsForSite();
  if(ids.length)await api.unregister({ids});
  if((await idsForSite()).length)throw Error('Browser did not remove the registration');
  if(await permissions.contains(grant) && !await permissions.remove(grant))throw Error('Site grant was not removed');
  if(await permissions.contains(grant))throw Error('The browser still reports site access');
  return ids.length;
}
