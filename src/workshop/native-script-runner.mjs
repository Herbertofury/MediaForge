import {idPrefix, scope, executionOrigin, MAX_NATIVE_SCRIPT_BYTES, reviewNativeScript} from './native-script-plan.mjs';

export {MAX_NATIVE_SCRIPT_BYTES, reviewNativeScript} from './native-script-plan.mjs';

// A world identifier alone does not establish what that world can do.
// Never overwrite settings here: an unexpected configuration requires review.
export async function verifyReviewedNativeWorld(api,id) {
  if(typeof api?.getWorldConfigurations!=='function')
    throw Error('This browser cannot verify the script world configuration');
  const worlds=await api.getWorldConfigurations();
  if(!Array.isArray(worlds)||worlds.some(row=>!row||typeof row!=='object'||
      (row.worldId!==undefined&&typeof row.worldId!=='string')))
    throw Error('Browser script world settings could not be verified');
  for(const row of worlds){
    if(row.worldId&&row.worldId!==id)continue;
    if(row.csp!==undefined||(row.messaging!==undefined&&row.messaging!==false))
      throw Error('The script world has custom security or messaging settings. Normal registration was not approved.');
  }
}

// The user-facing caller must separately request and obtain browser site
// permission from an explicit gesture. This function never requests access,
// expands scope, silently replaces an existing registration, or uses another
// injection API if browser User Scripts is unavailable.
export async function activateReviewedNativeScript({api, permissions, bytes, expectedDigest, origin,exactHttpsPort=false,assertCurrentApproval}) {
  const plan = await reviewNativeScript(bytes, origin,exactHttpsPort);
  if (expectedDigest !== plan.digest) throw Error('The reviewed script bytes changed');
  if (!await permissions.contains({origins:[plan.origin + '/*']})) throw Error('Site access has not been granted');
  if(typeof api?.getWorldConfigurations!=='function'||typeof api.getScripts!=='function'||
     typeof api.unregister!=='function'){
    throw Error('This browser cannot verify a separate execution world for each script');
  }
  const id = plan.registration.id;
  await verifyReviewedNativeWorld(api,id);
  // The companion serializes admission. Do not claim an existing slot or
  // unregister it as cleanup for a duplicate attempt.
  const before=await api.getScripts({ids:[id]});
  if(!Array.isArray(before))throw Error('The requested script slot could not be checked. Nothing was registered.');
  if(before.length)throw Error('This script already has a registration. Review it before replacing it.');
  // No async step between the caller's final approval check and admission.
  assertCurrentApproval?.();
  let acknowledged=false;
  try {
    await api.register([plan.registration]);
    acknowledged=true;
    const actual = await readSlot(api,id,origin,exactHttpsPort);
    if(actual.digest!==plan.digest)throw Error('Registered script bytes could not be verified');
  } catch {
    try {
      // A failed API reply can arrive after the browser has accepted a slot.
      // Stop only the exact ID that was confirmed absent before this attempt.
      await deactivateReviewedNativeScript(api,id);
    } catch {
      throw Error('Browser did not verify this registration or its removal. Remove the developer companion before reloading the site.');
    }
    throw Error(acknowledged?'Browser did not verify a separate execution world. Removal was verified.':
      'Browser did not confirm registration. No script remains registered for this attempt.');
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
    samePatterns(a.includeGlobs??[],b.includeGlobs??[])&&samePatterns(a.excludeGlobs??[],b.excludeGlobs??[])&&
    samePatterns(a.matches,b.matches) && samePatterns(a.excludeMatches??[],b.excludeMatches??[]);
}

async function readSlot(api,id,origin,exactHttpsPort) {
  const entries=await api.getScripts({ids:[id]});
  const current=Array.isArray(entries)&&entries.length===1?entries[0]:null;
  if(current?.id!==id)throw Error('The existing registration could not be verified');
  const inspected=await inspectReviewedNativeRegistration(current,origin,exactHttpsPort);
  await verifyReviewedNativeWorld(api,id);
  return inspected;
}

export async function inspectReviewedNativeRegistration(current,origin,exactHttpsPort=false) {
  const sources=current?.js;
  if(!/^mfgx-reviewed-[0-9a-f]{64}$/u.test(current?.id)||
     !Array.isArray(sources)||sources.length<1||sources.length>5||
     sources.some(source=>typeof source?.code!=='string'||source.code.length>MAX_NATIVE_SCRIPT_BYTES||source.file!==undefined))
    throw Error('The existing registration could not be verified');
  const old=await reviewNativeScript(new TextEncoder().encode(sources.at(-1).code).buffer,origin,exactHttpsPort);
  if(!sameScope(current,old.registration)||current.worldId!==current.id||
     sources.length!==old.registration.js.length||
     sources.some((source,index)=>source.code!==old.registration.js[index].code))
    throw Error('The existing browser settings differ from the reviewed source or its execution world');
  return old;
}

export async function replaceReviewedNativeScript({api,permissions,id,origin,expectedCurrentDigest,expectedDigest,bytes,beforeUpdate,exactHttpsPort=false,assertCurrentApproval}) {
  if(typeof id!=='string' || !/^mfgx-reviewed-[0-9a-f]{64}$/u.test(id)) throw Error('A reviewed script ID is required');
  const next=await reviewNativeScript(bytes,origin,exactHttpsPort);
  if(next.digest!==expectedDigest) throw Error('The reviewed script bytes changed');
  const current=await readSlot(api,id,origin,exactHttpsPort);
  if(current.digest!==expectedCurrentDigest) throw Error('The registered version changed before this review');
  if(!sameScope(current.registration,next.registration)||current.grants.join(',')!==next.grants.join(','))
    throw Error('This update changes the approved scope, startup timing or script APIs');
  if(!await permissions.contains({origins:[next.origin+'/*']})) throw Error('Site access has not been granted');
  assertCurrentApproval?.();
  if(next.digest===current.digest) return {id,digest:next.digest,changed:false};
  // Local recovery storage can fail. Save the previous version after all
  // authorization checks, but before making the first browser mutation.
  beforeUpdate?.({currentDigest:current.digest,nextDigest:next.digest,code:current.registration.js.at(-1).code});
  // Normal updates are atomic. After an uncertain result, keep only a
  // browser-confirmed copy of the previously approved bytes or disable the slot.
  const read=async()=>{try {return await readSlot(api,id,origin,exactHttpsPort);}catch {return null;}};
  let submitted=false;
  try {await api.update([{id,js:next.registration.js}]);submitted=true;}catch {}
  const installed=await read();
  if(submitted&&installed?.digest===next.digest)return {id,digest:installed.digest,changed:true};
  if(installed?.digest===current.digest)
    throw Error('Updated browser registration could not be confirmed. The previous version is unchanged.');
  try {
    if(await permissions.contains({origins:[next.origin+'/*']})){
      await verifyReviewedNativeWorld(api,id);
      await api.update([{id,js:current.registration.js}]);
    }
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
export async function reviewedNativeRegistrationState({api,permissions,receipt,exactHttpsPort=false}) {
  if(receipt?.state==='draft' || receipt?.state==='revoked') return {state:receipt.state};
  if(receipt?.state==='needs-review') return {state:'needs-review'};
  if(receipt?.state!=='approved' || !/^mfgx-reviewed-[0-9a-f]{64}$/u.test(receipt.id) ||
      !/^[0-9a-f]{64}$/u.test(receipt.digest)) return {state:'needs-review'};
  try {
    const origin=scope(receipt.origin);
    if(!await permissions.contains({origins:[origin+'/*']})) return {state:'permission-required'};
    const entries=await api.getScripts({ids:[receipt.id]});
    if(Array.isArray(entries)&&entries.length===0) return {state:'not-registered'};
    const installed=await readSlot({getScripts:async()=>entries,getWorldConfigurations:()=>api.getWorldConfigurations()},receipt.id,origin,exactHttpsPort);
    if(installed.digest!==receipt.digest) return {state:'needs-review'};
    return {state:'registered',digest:installed.digest};
  } catch {
    return {state:'unverified'};
  }
}

// Download only the exact version and site shown when the owner opens the list.
// No call here can register, request permissions, or fetch a source.
export async function readReviewedNativeOriginal({api,id,origin,expectedDigest,exactHttpsPort=false}) {
  if(typeof id!=='string' || !/^mfgx-reviewed-[0-9a-f]{64}$/u.test(id))throw Error('Unknown registered script');
  const site=scope(origin);
  const current=await readSlot(api,id,site,exactHttpsPort);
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
  const exact=executionOrigin(origin,true)+'/';
  const onSite=match=>typeof match==='string'&&(match.startsWith(allowed)||match.startsWith(exact));
  const grant={origins:[allowed+'*']};
  async function idsForSite() {
    const entries=await api.getScripts();
    if(!Array.isArray(entries))throw Error('Browser registrations could not be verified');
    return entries.filter(entry=>typeof entry?.id==='string' && entry.id.startsWith(idPrefix) &&
      Array.isArray(entry.matches) && entry.matches.some(onSite))
      .map(entry=>{
        if(!/^mfgx-reviewed-[0-9a-f]{64}$/u.test(entry.id) ||
          !entry.matches.every(onSite)) {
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
