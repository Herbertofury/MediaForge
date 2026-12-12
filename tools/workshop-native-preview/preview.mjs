import {activateReviewedNativeScript,deactivateReviewedNativeScript,replaceReviewedNativeScript,readReviewedNativeOriginal,stopReviewedNativeScripts,revokeReviewedSite,reviewNativeScript,inspectReviewedNativeRegistration,verifyReviewedNativeWorld,MAX_NATIVE_SCRIPT_BYTES}
  from './runner.mjs';

import {site as origin,target} from './companion-site.mjs';
import {runOneShotWorker} from './worker-budget.mjs';
const prefix='mfgx-reviewed-';
const browserApi=globalThis.browser??globalThis.chrome;
const gecko=target==='firefox';
const exactHttpsPort=target==='chromium';
const permission={origins:[origin+'/*']};
const lockName='mfgx-native-rehearsal';
const serial=action=>navigator.locks.request(lockName,action);
const ui=id=>document.getElementById(id);
const safeKey='mfgx-native-emergency-stop-v1';
function safetyLocked(){
  try {return localStorage.getItem(safeKey)!==null;}catch {return true;}
}
const pauseKey='mfgx-native-paused-v1';
const pauseRecord=()=>localStorage.getItem(pauseKey);
const restoreKey='mfgx-native-restore-v1';
const validDigest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/u.test(value);
function savedVersions(raw=localStorage.getItem(restoreKey)){
  if(raw===null)return [];
  if(raw.length>MAX_NATIVE_SCRIPT_BYTES*12+1024)throw Error('Previous-version storage could not be read.');
  const rows=JSON.parse(raw);
  if(!Array.isArray(rows)||rows.length>2||rows.some(row=>!validDigest(row?.currentDigest)||
      !validDigest(row?.previousDigest)||row.currentDigest===row.previousDigest||
      typeof row.code!=='string'||!row.code.length||row.code.length>MAX_NATIVE_SCRIPT_BYTES)||
     new Set(rows.map(row=>row.currentDigest)).size!==rows.length)throw Error('Previous-version storage could not be read.');
  return rows;
}
function rememberPrevious({currentDigest,nextDigest,code}){
  // If replacement fails or the browser closes during its reply, the prior
  // rollback remains paired with the exact version the browser reports.
  const stillUsable=savedVersions().find(row=>row.currentDigest===currentDigest);
  localStorage.setItem(restoreKey,JSON.stringify([
    {currentDigest:nextDigest,previousDigest:currentDigest,code},
    ...(stillUsable?[stillUsable]:[])
  ]));
}
let syntaxJob, activationWait;
let generation=0, pending=null, ready=false, siteGranted=false, busy=false, registered=0, active=null, paused=false;
const status=(id,value)=>{ui(id).textContent=value;};
status('scope-site',origin);
if(origin.startsWith('https:')){
  status('scope-detail',exactHttpsPort?'Approved scripts run on the standard HTTPS port only. The browser asks for access to the host.':
    'Firefox matches the approved host and paths on any HTTPS port. Only grant access if that scope is appropriate.');
  ui('scope-detail').hidden=false;
}
function state() {
  const locked=safetyLocked();
  ui('source').disabled=busy||paused||locked;
  ui('expected-fingerprint').disabled=busy||paused||locked;
  ui('stop').disabled=busy;
  ui('exit-safe').hidden=!locked;
  ui('exit-safe').disabled=busy||!ready||registered!==0;
  const matching=paused ? registered===0&&Boolean(pending?.pausedRecord) : registered===0 ? pending?.prior===null :
    registered===1 && active && pending?.prior?.id===active.id && pending?.prior?.digest===active.digest;
  ui('activate').textContent=paused?'Resume reviewed script':pending?.rollback?'Restore reviewed version':
    registered?'Apply reviewed replacement':'Register reviewed script';
  ui('activate').disabled=busy||locked||!ready||!siteGranted||!pending||!matching;
  ui('grant').hidden=siteGranted && ready;
  ui('grant').disabled=busy||locked||(!ready&&!gecko)||!pending||registered!==0;
  ui('refresh').disabled=busy;
  ui('revoke').hidden=!siteGranted;
  ui('revoke').disabled=busy;
}
function clearReview() {
  generation++;
  syntaxJob?.cancel();syntaxJob=null;
  pending=null;
  for(const id of ['name','matches','excludes','grants','digest','prior-digest'])status(id,'');
  ui('receipt').hidden=true;
  state();
}
async function checkCandidate(bytes,turn){
  const plan=await reviewNativeScript(bytes,origin,exactHttpsPort);
  if(turn!==generation)return null;
  const worker=new Worker(new URL('./syntax-worker.mjs',import.meta.url),{type:'module'});
  const job=syntaxJob=runOneShotWorker(worker,plan.registration.js.at(-1).code,5000);
  const result=await job.result;
  if(syntaxJob===job)syntaxJob=null;
  if(turn!==generation)return null;
  if(result.state==='message'&&result.data?.ok===true)return plan;
  const {line,column}=result.data??{};
  if(Number.isInteger(line)&&line>0&&Number.isInteger(column)&&column>0)
    throw Error('Classic JavaScript syntax error at line '+line+', column '+column+'. Nothing was registered.');
  throw Error('The local syntax check did not finish. Nothing was registered.');
}
window.addEventListener('pagehide',()=>{
  // Do not leave a queued admission or an approval in a restored document.
  activationWait?.abort();
  clearReview();
  ui('source').value='';
  status('review-status','Choose and review the local file again.');
});
function showReview(plan,bytes,prior,pausedRecord=null,rollback=null) {
  pending={bytes,digest:plan.digest,prior,pausedRecord,rollback};
  status('name',plan.name);
  status('matches',plan.registration.matches.join('\n'));
  status('excludes',plan.registration.excludeMatches.join('\n')||'None declared');
  const styles=plan.grants.some(grant=>grant.endsWith('addStyle'));
  const info=plan.grants.some(grant=>grant==='GM_info'||grant==='GM.info');
  const logging=plan.grants.includes('GM_log');
  const detail=[...(styles?['page styles']:[]),...(info?['script metadata']:[]),...(logging?['browser console']:[])].join(' and ')+' only';
  status('grants',plan.grants[0]==='none'?'None':plan.grants.join(', ')+' ('+detail+')');
  status('digest',plan.digest);
  status('prior-digest',prior?.digest||'No registered version');
  ui('receipt').hidden=false;
  status('review-status',pausedRecord?'Confirm the saved paths and fingerprint before resuming.':'Ready to review. No script has been run by selecting the file.');
  state();
}
function action(label,handler) {
  const button=document.createElement('button');
  button.className='secondary';
  button.textContent=label;
  button.addEventListener('click',async()=>{
    if(busy)return;
    busy=true;state();button.disabled=true;
    try {await handler();}
    catch(error) {status('outcome',error.message||'Could not verify the script state.');}
    finally {await refresh();busy=false;state();(pending?.pausedRecord&&!ui('activate').disabled?ui('activate'):ui('outcome')).focus();}
  });
  return button;
}
async function refresh() {
  ready=false;
  siteGranted=false;
  registered=0; active=null;
  ui('registrations').replaceChildren();
  try {
    paused=pauseRecord()!==null;
    if(pending?.pausedRecord&&pending.pausedRecord!==pauseRecord())clearReview();
    const scripts=await browserApi.userScripts.getScripts();
    siteGranted=await browserApi.permissions.contains(permission);
    ready=true;
    const entries=scripts.filter(s=>typeof s.id==='string'&&s.id.startsWith(prefix));
    registered=entries.length;
    if(entries.length===1) {
      try {
        await verifyReviewedNativeWorld(browserApi.userScripts,entries[0].id);
        const stored=await inspectReviewedNativeRegistration(entries[0],origin,exactHttpsPort);
        active={id:entries[0].id,digest:stored.digest,name:stored.name};
      } catch { /* Existing opaque registrations can only be removed. */ }
    }
    for(const entry of entries) {
      const row=document.createElement('li');
      const scope=document.createElement('span');
      scope.textContent=Array.isArray(entry.matches)?entry.matches.join(', '):'Unverified scope';
      const remove=document.createElement('button');
      remove.className='secondary';
      remove.textContent='Remove registration';
      remove.addEventListener('click',async()=>{
        if(busy)return;
        busy=true; state(); remove.disabled=true;
        try {
          await serial(async()=>{
            await deactivateReviewedNativeScript(browserApi.userScripts,entry.id);
            localStorage.removeItem(restoreKey);
          });
          status('outcome','Registration removed. New page loads will not run it.');
        } catch {status('outcome','Removal could not be confirmed. Check browser access and retry.');}
        finally {await refresh();busy=false;state();}
      });
      const current=active?.id===entry.id?active:null;
      if(current) {
        const label=document.createElement('strong');label.textContent=current.name;
        const digest=document.createElement('code');digest.textContent='SHA-256 '+current.digest;
        const download=document.createElement('button');download.className='secondary';
        download.textContent='Download registered original';
        download.addEventListener('click',async()=>{
          if(busy)return;
          busy=true;state();download.disabled=true;
          try {
            const result=await serial(()=>readReviewedNativeOriginal({api:browserApi.userScripts,id:current.id,origin,exactHttpsPort,expectedDigest:current.digest}));
            const href=URL.createObjectURL(new Blob([result.bytes],{type:'application/octet-stream'}));
            const link=document.createElement('a');link.href=href;link.download='mediaforge-'+result.digest.slice(0,12)+'.user.js';
            link.click();setTimeout(()=>URL.revokeObjectURL(href),1000);
            status('outcome','Exact registered original download requested. The registration was not changed.');
          } catch(error) {status('outcome',error.message||'Could not verify the original for download.');}
          finally {await refresh();busy=false;state();ui('outcome').focus();}
        });
        row.append(label,digest,download);
        let version=null, storageUnreadable=false;
        try {version=savedVersions().find(item=>item.currentDigest===current.digest);}
        catch {storageUnreadable=true;}
        if(version&&!paused&&siteGranted)row.append(action('Review previous version',async()=>{
          clearReview();
          const raw=localStorage.getItem(restoreKey);
          const chosen=savedVersions(raw).find(item=>item.currentDigest===current.digest);
          if(!chosen||chosen.previousDigest!==version.previousDigest)
            throw Error('The previous version changed. Check browser access and review again.');
          const bytes=new TextEncoder().encode(chosen.code).buffer;
          status('review-status','Checking the previous version locally.');
          const plan=await checkCandidate(bytes,generation);
          if(!plan)return;
          if(plan.digest!==chosen.previousDigest)throw Error('The previous version failed its integrity check. Nothing changed.');
          await readReviewedNativeOriginal({api:browserApi.userScripts,id:current.id,origin,exactHttpsPort,expectedDigest:current.digest});
          showReview(plan,bytes,current,null,raw);
          status('outcome','Compare the fingerprints above. Nothing changes until you restore the reviewed version.');
        }));
        if(storageUnreadable)row.append(action('Discard unreadable previous versions',async()=>{
          await serial(()=>localStorage.removeItem(restoreKey));
          clearReview();
          status('outcome','Local previous-version data discarded. The browser registration did not change.');
        }));
        if(!paused&&siteGranted)row.append(action('Pause script',async()=>{
          await serial(async()=>{
            if(pauseRecord()!==null)throw Error('A paused copy already exists. Check browser access.');
            const exact=await readReviewedNativeOriginal({api:browserApi.userScripts,id:current.id,origin,exactHttpsPort,expectedDigest:current.digest});
            // Save first. A failed save must leave the registration untouched,
            // and an uncertain removal must never cause automatic activation.
            localStorage.setItem(pauseKey,JSON.stringify({digest:exact.digest,code:new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(exact.bytes)}));
            await deactivateReviewedNativeScript(browserApi.userScripts,current.id);
          });
          clearReview();
          ui('source').value='';
          status('outcome','Script paused. New page loads will not run it; site access is unchanged.');
        }));
      }
      row.append(scope,remove);
      ui('registrations').append(row);
    }
    status('consent-status',!siteGranted?'No site access for '+origin+'. Review a file before asking the browser.':
      safetyLocked()&&registered?'Safe mode blocks new registration, but registered scripts remain. Retry the emergency stop.':
      active?'A reviewed script is registered for '+origin+'.':
      registered?'An unverified registration may still run. Remove it before loading the site; then review the source again.':
      safetyLocked()?'Safe mode is active. Leave it explicitly before reviewing or registering a script.':
      paused?'The script is paused. Review your saved copy before resuming.':
      'Browser access is available. Register a reviewed file only if you intend it to run.');
  } catch {
    status('consent-status',gecko?'Firefox script access is off. Review a local script before you request it.':'Browser script access is off or unavailable. In this companion’s browser extension details, use Allow User Scripts, then check again.');
  }
  if(paused) {
    const row=document.createElement('li');
    const label=document.createElement('strong');
    label.textContent=!ready?'Saved copy; registration could not be checked':registered?'Saved copy; a registration is still present':'Paused script';
    row.append(label);
    if(!registered)row.append(action('Review paused script',async()=>{
      const raw=pauseRecord();
      if(!raw)throw Error('The paused copy is no longer available.');
      const saved=JSON.parse(raw);
      if(typeof saved.code!=='string'||saved.code.length>MAX_NATIVE_SCRIPT_BYTES)throw Error('The paused copy could not be verified.');
      const bytes=new TextEncoder().encode(saved.code).buffer;
      clearReview();
      status('review-status','Checking the paused copy locally.');
      const plan=await checkCandidate(bytes,generation);
      if(!plan)return;
      if(plan.digest!==saved.digest)throw Error('The paused copy failed its integrity check. It will not run.');
      showReview(plan,bytes,null,raw);
      status('outcome','Review does not run the script. Confirm Resume reviewed script to enable it for new pages.');
    }));
    const shown=pauseRecord();
    row.append(action('Discard paused copy',async()=>{
      await serial(async()=>{
        if(pauseRecord()!==shown)throw Error('The saved copy changed. Check browser access.');
        localStorage.removeItem(pauseKey);
      });
      clearReview();
      status('review-status','No source selected.');
      status('outcome','Saved copy discarded. Browser registrations were not changed.');
    }));
    ui('registrations').append(row);
  }
  state();
}
ui('refresh').addEventListener('click',()=>void refresh());
globalThis.addEventListener('storage',event=>{
  if(event.key===safeKey||event.key===null) {
    clearReview();
    ui('source').value='';
    if(!busy)void refresh();
  }
});
ui('stop').addEventListener('click',async()=>{
  if(busy)return;
  busy=true;clearReview();ui('source').value='';
  let latched=false, checkedCopy=true;
  try {
    await serial(async()=>{
      try {
        localStorage.setItem(safeKey,'1');
        latched=localStorage.getItem(safeKey)==='1';
      } catch {/* Still try to stop browser execution. */}
      const api=browserApi.userScripts;
      try {
        const entries=(await api.getScripts()).filter(row=>typeof row?.id==='string'&&row.id.startsWith(prefix));
        if(entries.length===1&&pauseRecord()===null){
          const current=await inspectReviewedNativeRegistration(entries[0],origin,exactHttpsPort);
          const original=await readReviewedNativeOriginal({api,id:entries[0].id,origin,exactHttpsPort,expectedDigest:current.digest});
          const saved=JSON.stringify({digest:original.digest,code:new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(original.bytes)});
          localStorage.setItem(pauseKey,saved);
          if(pauseRecord()!==saved)checkedCopy=false;
        } else if(entries.length) checkedCopy=false;
      } catch {checkedCopy=false;}
      await stopReviewedNativeScripts(api);
    });
    status('outcome',!latched?'New loads were stopped, but safe mode could not be saved. Turn off this companion in the browser.':
      !checkedCopy?'Safe mode is on. New loads are stopped; an additional recovery copy could not be verified.':
      'Safe mode is on. New loads are stopped. Any saved script needs review before it can run.');
  } catch {
    status('outcome','The stop could not be confirmed. Turn off or remove this companion in the browser.');
  } finally {await refresh();busy=false;state();ui('outcome').focus();}
});
ui('exit-safe').addEventListener('click',async()=>{
  if(busy||ui('exit-safe').disabled)return;
  busy=true;clearReview();ui('source').value='';
  try {
    await serial(async()=>{
      const rows=await browserApi.userScripts.getScripts();
      if(rows.some(row=>typeof row?.id==='string'&&row.id.startsWith(prefix)))
        throw Error('Workshop scripts are still registered. Retry the emergency stop.');
      localStorage.removeItem(safeKey);
      if(safetyLocked())throw Error('Safe mode could not be cleared.');
    });
    status('outcome','Safe mode is off. No script was restored.');
  } catch {status('outcome','Safe mode could not be cleared. Check browser access and retry the emergency stop.');}
  finally {await refresh();busy=false;state();ui('outcome').focus();}
});
ui('grant').addEventListener('click',async()=>{
  if(safetyLocked()||!pending||(!ready&&!gecko)||(siteGranted&&ready)||busy||registered!==0)return;
  busy=true;state();
  try {
    // Call directly from the click; waiting before the request loses Chrome's user gesture.
    const granted=await browserApi.permissions.request(gecko ? {...permission,permissions:['userScripts']} : permission);
    status('outcome',granted?'Site access granted. Nothing has run.':'Site access was not granted. Nothing has run.');
  } catch {status('outcome','The browser did not grant site access. Nothing has run.');}
  finally {await refresh();busy=false;state();}
});
ui('revoke').addEventListener('click',async()=>{
  if(!siteGranted||busy)return;
  busy=true;state();
  try {
    await serial(async()=>{
      await revokeReviewedSite({api:browserApi.userScripts,permissions:browserApi.permissions,origin});
      localStorage.removeItem(pauseKey);
      localStorage.removeItem(restoreKey);
    });
    clearReview();
    ui('source').value='';
    status('review-status','No source selected. Nothing is registered.');
    status('outcome','Site access revoked and registrations removed. Nothing will run on new page loads.');
  } catch {
    status('outcome','Revocation could not be confirmed. Remove the companion in your browser to stop it immediately.');
  } finally {await refresh();busy=false;state();}
});
browserApi.permissions.onRemoved.addListener(event=>{
  if(event.origins?.includes(permission.origins[0]) || event.permissions?.includes('userScripts')) {
    siteGranted=false;state();if(!busy) void refresh();
  }
});
ui('expected-fingerprint').addEventListener('input',()=>{
  // A changed expectation is not a new approval for an earlier file.
  clearReview();ui('source').value='';
  status('review-status','Fingerprint changed. Choose the local file to review again.');
});
ui('source').addEventListener('change',async()=>{
  const file=ui('source').files[0], prior=active;
  clearReview();
  const turn=generation;
  status('outcome','');
  if(!file){status('review-status','No file selected.');return;}
  const expected=ui('expected-fingerprint').value.trim().toLowerCase();
  if(expected&&!validDigest(expected)){
    status('review-status','Enter the complete 64-character SHA-256 or leave it blank. Nothing was registered.');
    ui('source').value='';return;
  }
  if(!file.size||file.size>MAX_NATIVE_SCRIPT_BYTES){
    status('review-status','Choose a local userscript up to 256 KiB.');
    return;
  }
  status('review-status','Checking declarations and classic JavaScript syntax locally.');
  try {
    const bytes=await file.arrayBuffer();
    const plan=await checkCandidate(bytes,turn);
    if(!plan||turn!==generation)return;
    if(expected&&expected!==plan.digest){
      status('review-status','The file does not match the expected SHA-256. Nothing was registered.');
      ui('source').value='';return;
    }
    showReview(plan,bytes,prior);
    if(expected)status('review-status','File matches the expected SHA-256. Review the scope before registering.');
  } catch(error) {
    if(turn===generation) status('review-status',error.message);
  }
  state();
});
ui('activate').addEventListener('click',async()=>{
  if(ui('activate').disabled)return;
  busy=true;state();
  const approved=pending, turn=generation, wait=new AbortController();
  activationWait=wait;
  const approvalExpired='Review it again before registering. The pending approval expired.';
  const assertCurrentApproval=()=>{
    if(wait.signal.aborted||pending!==approved||turn!==generation)throw Error(approvalExpired);
  };
  try {
    await navigator.locks.request(lockName,{signal:wait.signal},async()=>{
      assertCurrentApproval();
      if(safetyLocked())throw Error('Safe mode blocks registration. No script was activated.');
      if((pauseRecord()||null)!==approved.pausedRecord)throw Error('The paused copy changed. Check browser access and review again.');
      if(approved.rollback!==null && localStorage.getItem(restoreKey)!==approved.rollback)
        throw Error('The previous version changed. Review it again before restoring.');
      if(approved.prior) {
        await replaceReviewedNativeScript({api:browserApi.userScripts,permissions:browserApi.permissions,
          bytes:approved.bytes,expectedDigest:approved.digest,origin,exactHttpsPort,id:approved.prior.id,expectedCurrentDigest:approved.prior.digest,
          beforeUpdate:rememberPrevious,assertCurrentApproval});
        return;
      }
      if ((await browserApi.userScripts.getScripts()).some(entry=>entry.id.startsWith(prefix))) {
        throw Error('Remove the existing registration first');
      }
      await activateReviewedNativeScript({api:browserApi.userScripts,permissions:browserApi.permissions,
        bytes:approved.bytes,expectedDigest:approved.digest,origin,exactHttpsPort,assertCurrentApproval});
      if(approved.pausedRecord)localStorage.removeItem(pauseKey);
    });
    ui('source').value='';
    ui('expected-fingerprint').value='';
    clearReview();
    status('outcome',approved.pausedRecord?'Script resumed. Only new page loads will run it.':
      approved.rollback?'Previous reviewed version restored. Only new page loads will run it.':
      approved.prior?'Reviewed replacement applied. Only new page loads will run it.':
      'Registered for the approved paths. Only new page loads will run it.');
  } catch(error) {
    status('outcome',wait.signal.aborted&&error?.name==='AbortError'?approvalExpired:
      error.message||'Registration could not be confirmed.');
  } finally {
    if(activationWait===wait)activationWait=null;
    await refresh();busy=false;state();
  }
});
void refresh();
