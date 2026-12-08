import {activateReviewedNativeScript,deactivateReviewedNativeScript,replaceReviewedNativeScript,reviewNativeScript,MAX_NATIVE_SCRIPT_BYTES}
  from './runner.mjs';

const origin='http://127.0.0.1';
const prefix='mfgx-reviewed-';
const permission={origins:[origin+'/*']};
const serial=action=>navigator.locks.request('mfgx-native-rehearsal',action);
const ui=id=>document.getElementById(id);
let generation=0, pending=null, ready=false, siteGranted=false, busy=false, registered=0, active=null;
const status=(id,value)=>{ui(id).textContent=value;};
function state() {
  ui('source').disabled=busy;
  const matching=registered===0 ? pending?.prior===null :
    registered===1 && active && pending?.prior?.id===active.id && pending?.prior?.digest===active.digest;
  ui('activate').textContent=registered?'Apply reviewed replacement':'Register reviewed script';
  ui('activate').disabled=busy||!ready||!siteGranted||!pending||!matching;
  ui('grant').hidden=siteGranted;
  ui('grant').disabled=busy||!ready||!pending||registered!==0;
  ui('refresh').disabled=busy;
}
function clearReview() {
  pending=null;
  for(const id of ['name','matches','excludes','digest','prior-digest'])status(id,'');
  ui('receipt').hidden=true;
  state();
}
async function refresh() {
  ready=false;
  siteGranted=false;
  registered=0; active=null;
  ui('registrations').replaceChildren();
  try {
    const scripts=await chrome.userScripts.getScripts();
    siteGranted=await chrome.permissions.contains(permission);
    ready=true;
    const entries=scripts.filter(s=>typeof s.id==='string'&&s.id.startsWith(prefix));
    registered=entries.length;
    if(entries.length===1 && typeof entries[0].js?.[0]?.code==='string') {
      try {
        const stored=await reviewNativeScript(new TextEncoder().encode(entries[0].js[0].code).buffer,origin);
        active={id:entries[0].id,digest:stored.digest};
      } catch { /* Existing opaque registrations can only be removed. */ }
    }
    for(const entry of entries) {
      const row=document.createElement('li');
      const scope=document.createElement('span');
      scope.textContent=entry.matches.join(', ');
      const remove=document.createElement('button');
      remove.className='secondary';
      remove.textContent='Remove registration';
      remove.addEventListener('click',async()=>{
        if(busy)return;
        busy=true; state(); remove.disabled=true;
        try {
          await serial(()=>deactivateReviewedNativeScript(chrome.userScripts,entry.id));
          status('outcome','Registration removed. New page loads will not run it.');
        } catch {status('outcome','Removal could not be confirmed. Check browser access and retry.');}
        finally {await refresh();busy=false;state();}
      });
      row.append(scope,remove);
      ui('registrations').append(row);
    }
    status('consent-status',!siteGranted?'Site access has not been granted for 127.0.0.1. Review a file before asking Chromium.':
      registered?'One reviewed script is registered for this test site.':
      'Browser access is available. Register a reviewed file only if you intend it to run.');
  } catch {
    status('consent-status','Browser access is off or unavailable. Enable Allow User Scripts for this isolated preview, then check again.');
  }
  state();
}
ui('refresh').addEventListener('click',()=>void refresh());
ui('grant').addEventListener('click',async()=>{
  if(!pending||!ready||siteGranted||busy||registered!==0)return;
  busy=true;state();
  try {
    // Call directly from the click; waiting before the request loses Chrome's user gesture.
    const granted=await chrome.permissions.request(permission);
    status('outcome',granted?'Test-site access granted. Nothing has run.':'Test-site access was not granted. Nothing has run.');
  } catch {status('outcome','Chromium did not grant test-site access. Nothing has run.');}
  finally {await refresh();busy=false;state();}
});
chrome.permissions.onRemoved.addListener(event=>{
  if(event.origins?.includes(permission.origins[0])) {
    siteGranted=false;state();if(!busy) void refresh();
  }
});
ui('source').addEventListener('change',async()=>{
  const turn=++generation, file=ui('source').files[0], prior=active;
  clearReview();
  status('outcome','');
  if(!file){status('review-status','No file selected.');return;}
  if(!file.size||file.size>MAX_NATIVE_SCRIPT_BYTES){
    status('review-status','Choose a local userscript up to 256 KiB.');
    return;
  }
  status('review-status','Checking declarations locally.');
  try {
    const bytes=await file.arrayBuffer();
    const plan=await reviewNativeScript(bytes,origin);
    if(turn!==generation)return;
    pending={bytes,digest:plan.digest,prior};
    status('name',plan.name);
    status('matches',plan.registration.matches.join('\n'));
    status('excludes',plan.registration.excludeMatches.join('\n')||'None declared');
    status('digest',plan.digest);
    status('prior-digest',prior?.digest||'No registered version');
    ui('receipt').hidden=false;
    status('review-status','Ready to review. No script has been run by selecting the file.');
  } catch(error) {
    if(turn===generation) status('review-status',error.message);
  }
  state();
});
ui('activate').addEventListener('click',async()=>{
  if(ui('activate').disabled)return;
  busy=true;state();
  const approved=pending;
  try {
    await serial(async()=>{
      if(approved.prior) {
        await replaceReviewedNativeScript({api:chrome.userScripts,permissions:chrome.permissions,
          bytes:approved.bytes,expectedDigest:approved.digest,origin,id:approved.prior.id,expectedCurrentDigest:approved.prior.digest});
        return;
      }
      if ((await chrome.userScripts.getScripts()).some(entry=>entry.id.startsWith(prefix))) {
        throw Error('Remove the existing registration first');
      }
      await activateReviewedNativeScript({api:chrome.userScripts,permissions:chrome.permissions,
        bytes:approved.bytes,expectedDigest:approved.digest,origin});
    });
    ui('source').value='';
    clearReview();
    status('outcome',approved.prior?'Reviewed replacement applied. Only new page loads will run it.':'Registered for the approved paths. Only new page loads will run it.');
  } catch(error) {status('outcome',error.message||'Registration could not be confirmed.');}
  finally {await refresh();busy=false;state();}
});
void refresh();
