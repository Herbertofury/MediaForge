import {activateReviewedNativeScript,deactivateReviewedNativeScript,replaceReviewedNativeScript,readReviewedNativeOriginal,revokeReviewedSite,reviewNativeScript,MAX_NATIVE_SCRIPT_BYTES}
  from './runner.mjs';

import {site as origin,target} from './companion-site.mjs';
const prefix='mfgx-reviewed-';
const browserApi=globalThis.browser??globalThis.chrome;
const gecko=target==='firefox';
const permission={origins:[origin+'/*']};
const serial=action=>navigator.locks.request('mfgx-native-rehearsal',action);
const ui=id=>document.getElementById(id);
let generation=0, pending=null, ready=false, siteGranted=false, busy=false, registered=0, active=null;
const status=(id,value)=>{ui(id).textContent=value;};
status('scope-site',origin);
function state() {
  ui('source').disabled=busy;
  const matching=registered===0 ? pending?.prior===null :
    registered===1 && active && pending?.prior?.id===active.id && pending?.prior?.digest===active.digest;
  ui('activate').textContent=registered?'Apply reviewed replacement':'Register reviewed script';
  ui('activate').disabled=busy||!ready||!siteGranted||!pending||!matching;
  ui('grant').hidden=siteGranted && ready;
  ui('grant').disabled=busy||(!ready&&!gecko)||!pending||registered!==0;
  ui('refresh').disabled=busy;
  ui('revoke').hidden=!siteGranted;
  ui('revoke').disabled=busy;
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
    const scripts=await browserApi.userScripts.getScripts();
    siteGranted=await browserApi.permissions.contains(permission);
    ready=true;
    const entries=scripts.filter(s=>typeof s.id==='string'&&s.id.startsWith(prefix));
    registered=entries.length;
    if(entries.length===1 && typeof entries[0].js?.[0]?.code==='string') {
      try {
        const stored=await reviewNativeScript(new TextEncoder().encode(entries[0].js[0].code).buffer,origin);
        active={id:entries[0].id,digest:stored.digest,name:stored.name};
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
          await serial(()=>deactivateReviewedNativeScript(browserApi.userScripts,entry.id));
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
            const result=await serial(()=>readReviewedNativeOriginal({api:browserApi.userScripts,id:current.id,origin,expectedDigest:current.digest}));
            const href=URL.createObjectURL(new Blob([result.bytes],{type:'application/octet-stream'}));
            const link=document.createElement('a');link.href=href;link.download='mediaforge-'+result.digest.slice(0,12)+'.user.js';
            link.click();setTimeout(()=>URL.revokeObjectURL(href),1000);
            status('outcome','Exact registered original download requested. The registration was not changed.');
          } catch(error) {status('outcome',error.message||'Could not verify the original for download.');}
          finally {await refresh();busy=false;state();ui('outcome').focus();}
        });
        row.append(label,digest,download);
      }
      row.append(scope,remove);
      ui('registrations').append(row);
    }
    status('consent-status',!siteGranted?'No site access for '+origin+'. Review a file before asking the browser.':
      registered?'A reviewed script is registered for '+origin+'.':
      'Browser access is available. Register a reviewed file only if you intend it to run.');
  } catch {
    status('consent-status',gecko?'Firefox script access is off. Review a local script before you request it.':'Browser script access is off or unavailable. In this companion’s browser extension details, use Allow User Scripts, then check again.');
  }
  state();
}
ui('refresh').addEventListener('click',()=>void refresh());
ui('grant').addEventListener('click',async()=>{
  if(!pending||(!ready&&!gecko)||(siteGranted&&ready)||busy||registered!==0)return;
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
    await serial(()=>revokeReviewedSite({api:browserApi.userScripts,permissions:browserApi.permissions,origin}));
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
        await replaceReviewedNativeScript({api:browserApi.userScripts,permissions:browserApi.permissions,
          bytes:approved.bytes,expectedDigest:approved.digest,origin,id:approved.prior.id,expectedCurrentDigest:approved.prior.digest});
        return;
      }
      if ((await browserApi.userScripts.getScripts()).some(entry=>entry.id.startsWith(prefix))) {
        throw Error('Remove the existing registration first');
      }
      await activateReviewedNativeScript({api:browserApi.userScripts,permissions:browserApi.permissions,
        bytes:approved.bytes,expectedDigest:approved.digest,origin});
    });
    ui('source').value='';
    clearReview();
    status('outcome',approved.prior?'Reviewed replacement applied. Only new page loads will run it.':'Registered for the approved paths. Only new page loads will run it.');
  } catch(error) {status('outcome',error.message||'Registration could not be confirmed.');}
  finally {await refresh();busy=false;state();}
});
void refresh();
