const {test}=require('node:test');
const assert=require('node:assert/strict');
const engine=import('../src/workshop/native-script-runner.mjs');
const origin='https://example.invalid';
const bytes=(...extra)=>new TextEncoder().encode([
  '// ==UserScript==','// @name Example','// @match https://example.invalid/review/*',
  '// @grant none',...extra,'// ==/UserScript==','void 0;'
].join('\r\n')).buffer;

test('keeps exact bytes, scope and timing without any manager capabilities', async()=>{
 const {reviewNativeScript}=await engine;
 const input=bytes('// @run-at document-start','// @exclude-match https://example.invalid/review/private/*');
 const reviewed=await reviewNativeScript(input,origin);
 assert.equal(reviewed.registration.js[0].code,new TextDecoder().decode(input));
 assert.equal(reviewed.registration.world,'USER_SCRIPT');
 assert.equal(reviewed.registration.worldId,reviewed.registration.id);
 assert.equal(reviewed.registration.allFrames,false);
 assert.equal(reviewed.registration.runAt,'document_start');
 assert.deepEqual(reviewed.registration.matches,[origin+'/review/*']);
 assert.deepEqual(reviewed.registration.excludeMatches,[origin+'/review/private/*']);
});

test('Chromium exact HTTPS scope binds allowed and excluded paths to 443',async()=>{
 const {reviewNativeScript,inspectReviewedNativeRegistration}=await engine;
 const source=bytes('// @exclude-match https://example.invalid/review/private/*');
 const legacy=await reviewNativeScript(source,origin);
 const exact=await reviewNativeScript(source,origin,true);
 assert.equal(exact.digest,legacy.digest);
 assert.deepEqual(exact.registration.js,legacy.registration.js);
 assert.deepEqual(exact.registration.matches,[origin+':443/review/*']);
 assert.deepEqual(exact.registration.excludeMatches,[origin+':443/review/private/*']);
 assert.equal((await inspectReviewedNativeRegistration(exact.registration,origin,true)).digest,exact.digest);
 await assert.rejects(inspectReviewedNativeRegistration(legacy.registration,origin,true),/differ from/);
 for(const mode of ['includeGlobs','excludeGlobs']){
   await assert.rejects(inspectReviewedNativeRegistration({...exact.registration,[mode]:['*']},origin,true),/differ from/);
 }
});

test('refuses cross-site patterns, dependencies, aliases, malformed bytes and unsupported timing', async()=>{
 const {reviewNativeScript}=await engine;
 for(const directive of ['// @match https://*.example.invalid/*','// @match https://other.invalid/*',
      '// @require https://example.invalid/script.js','// @include *','// @grant GM_xmlhttpRequest',
      '// @sandbox raw','// @run-at document-body','// @run-at document_end','// @run-at document-end','// @connect *']){
   const added=directive==='// @run-at document-end'?[directive,directive]:[directive];
   await assert.rejects(reviewNativeScript(bytes(...added),origin), directive);
 }
 await assert.rejects(reviewNativeScript(bytes(),'https://user@example.invalid'));
 await assert.rejects(reviewNativeScript(new Uint8Array([255]).buffer,origin));
});

test('activation binds approval to source bytes and site permission; deactivation never unregisters all', async()=>{
 const {reviewNativeScript,activateReviewedNativeScript,deactivateReviewedNativeScript}=await engine;
 const source=bytes();
 const plan=await reviewNativeScript(source,origin);
 let registered=0, revoked=[], activeRows=[];
 const api={getWorldConfigurations:async()=>[],getScripts:async()=>activeRows,register:async rows=>{
   registered++;
   assert.equal(rows[0].id,plan.registration.id);
   activeRows=rows;
 },unregister:async args=>{revoked=args.ids;activeRows=[];}};
 const permissions={contains:async args=>{
   assert.deepEqual(args.origins,[origin+'/*']);
   return false;
 }};
 const request={api,permissions,bytes:source,origin,expectedDigest:plan.digest};
 await assert.rejects(activateReviewedNativeScript(request),/not been granted/);
 await assert.rejects(activateReviewedNativeScript({...request,bytes:bytes('// @description Changed')}),/bytes changed/);
 assert.equal(registered,0);
 const id=await activateReviewedNativeScript({...request,permissions:{contains:async()=>true}});
 assert.equal(registered,1);
 await assert.rejects(deactivateReviewedNativeScript(api,'unknown'));
 await assert.rejects(deactivateReviewedNativeScript({...api,unregister:async()=>{}},id),/did not verify removal/);
 await deactivateReviewedNativeScript({...api,unregister:async args=>{
   await api.unregister(args);
   throw Error('Browser replied after deletion');
 }},id);
 assert.deepEqual(revoked,[id]);
 const allowed={...request,permissions:{contains:async()=>true}};
 await assert.rejects(activateReviewedNativeScript({...allowed,api:{...api,getWorldConfigurations:undefined}}),/cannot verify/);
 const legacyApi={...api,getScripts:async()=>activeRows.map(r=>({...r,worldId:undefined})),
   unregister:async filter=>{await api.unregister(filter);activeRows=[];}};
 await assert.rejects(activateReviewedNativeScript({...allowed,api:legacyApi}),/Removal was verified/);
 assert.deepEqual(revoked,[id]);
 await assert.rejects(activateReviewedNativeScript({...allowed,api:{...legacyApi,unregister:async()=>{}}}),
   /did not verify this registration or its removal/);
});

test('cleans up a newly accepted registration when the browser loses its reply',async()=>{
 const {reviewNativeScript,activateReviewedNativeScript}=await engine;
 const source=bytes(),plan=await reviewNativeScript(source,origin);
 const {id}=plan.registration;
 let active=[],written=0,removed=0,missingReply=true;
 const api={getWorldConfigurations:async()=>[],getScripts:async ({ids})=>{
   assert.deepEqual(ids,[id]);return active;
 },register:async rows=>{
   written++;active=rows;
   if(missingReply)throw Error('Browser fixture lost acknowledgment');
 },unregister:async ({ids})=>{
   assert.deepEqual(ids,[id]);removed++;active=[];
   throw Error('Browser fixture removed the entry but lost acknowledgment');
 }};
 const request={api,permissions:{contains:async()=>true},bytes:source,origin,expectedDigest:plan.digest};
 await assert.rejects(activateReviewedNativeScript(request),/No script remains registered/);
 assert.deepEqual(active,[]);
 assert.equal(removed,1);
 missingReply=false;
 assert.equal(await activateReviewedNativeScript(request),id);
 await assert.rejects(activateReviewedNativeScript(request),/already has a registration/);
 assert.equal(active[0].id,id);
 assert.equal(written,2);
 assert.equal(removed,1,'a pre-existing registration must never be treated as failed-attempt cleanup');
});

test('custom or unreadable world settings never authorize admission or a reviewed receipt',async()=>{
 const {reviewNativeScript,activateReviewedNativeScript,reviewedNativeRegistrationState,
   verifyReviewedNativeWorld}=await engine;
 const source=bytes(),plan=await reviewNativeScript(source,origin);
 const {id}=plan.registration;
 const permissions={contains:async()=>true};
 let configs=[],active=[],removed=0,writes=0,corruptAfterRegister=false;
 const api={getWorldConfigurations:async()=>configs,getScripts:async()=>active,
   register:async rows=>{writes++;active=rows;if(corruptAfterRegister)configs=[{worldId:id,messaging:true}];},
   unregister:async ({ids})=>{assert.deepEqual(ids,[id]);removed++;active=[];}};
 const request={api,permissions,bytes:source,origin,expectedDigest:plan.digest};
 for(const rows of [[{worldId:id,messaging:true}],[{csp:"script-src 'none'"}],
     [{worldId:id,messaging:'unknown'}],[null],null]){
   configs=rows;
   await assert.rejects(activateReviewedNativeScript(request),/custom security|settings could not be verified/);
 }
 assert.equal(writes,0);
 configs=[{worldId:'different-reviewed-fixture',csp:"script-src 'none'"}];
 await verifyReviewedNativeWorld(api,id);
 corruptAfterRegister=true;
 await assert.rejects(activateReviewedNativeScript(request),/Removal was verified/);
 assert.equal(writes,1);
 assert.equal(removed,1);
 assert.deepEqual(active,[]);
 active=[plan.registration];
 const receipt={state:'approved',id,digest:plan.digest,origin};
 assert.deepEqual(await reviewedNativeRegistrationState({api,permissions,receipt}),{state:'unverified'});
 assert.equal(removed,1,'a read-only receipt check must not alter any registration');
});

test('confirmed replacement verifies both versions and keeps one registration',async()=>{
 const {reviewNativeScript,replaceReviewedNativeScript}=await engine;
 const source=bytes(), next=bytes('// @description Edited');
 const before=await reviewNativeScript(source,origin), after=await reviewNativeScript(next,origin);
 let stored=before.registration, calls=0;
 const api={
   getWorldConfigurations:async()=>[],
   getScripts:async filter=>{assert.deepEqual(filter,{ids:[before.registration.id]});return [stored];},
   update:async ([change])=>{
     calls++; assert.equal(change.id,before.registration.id);
     assert.deepEqual(Object.keys(change).sort(),['id','js']);
     stored={...stored,js:change.js};
   },
   register:async()=>assert.fail('No duplicate registration'),
   unregister:async()=>assert.fail('No removal fallback'),
 };
 const args={api,origin,id:stored.id,bytes:next,expectedCurrentDigest:before.digest,expectedDigest:after.digest,permissions:{contains:async()=>true}};
 await assert.rejects(replaceReviewedNativeScript({...args,expectedCurrentDigest:after.digest}),/registered version changed/);
 await assert.rejects(replaceReviewedNativeScript({...args,permissions:{contains:async()=>false},
   beforeUpdate:()=>assert.fail('Denied update must not save a previous version')}),/not been granted/);
 const expanded=bytes('// @match https://example.invalid/other/*');
 await assert.rejects(replaceReviewedNativeScript({...args,bytes:expanded,expectedDigest:(await reviewNativeScript(expanded,origin)).digest}),/changes the approved scope/);
 await assert.rejects(replaceReviewedNativeScript({...args,api:{...api,update:async()=>{}}}),/could not be confirmed/);
 assert.equal(calls,0);
 let savedPrevious=null;
 const beforeUpdate=value=>{assert.equal(calls,0);savedPrevious=value;throw Error('Recovery storage unavailable');};
 await assert.rejects(replaceReviewedNativeScript({...args,beforeUpdate}),/Recovery storage unavailable/);
 assert.equal(calls,0);
 assert.deepEqual(savedPrevious,{currentDigest:before.digest,nextDigest:after.digest,
   code:new TextDecoder().decode(source)});
 assert.deepEqual(await replaceReviewedNativeScript(args),{id:stored.id,digest:after.digest,changed:true});
 assert.deepEqual(await replaceReviewedNativeScript({...args,expectedCurrentDigest:after.digest,
   beforeUpdate:()=>assert.fail('Identical update should not overwrite recovery')}),
   {id:stored.id,digest:after.digest,changed:false});
 assert.deepEqual(await replaceReviewedNativeScript({...args,bytes:source,expectedCurrentDigest:after.digest,expectedDigest:before.digest}),{id:stored.id,digest:before.digest,changed:true});
 assert.equal(calls,2);
});

test('uncertain replacement restores exact prior bytes or disables only that slot',async()=>{
  const {reviewNativeScript,replaceReviewedNativeScript}=await engine;
  const source=bytes(),next=bytes('// @description Updated');
  const before=await reviewNativeScript(source,origin),after=await reviewNativeScript(next,origin);
  const {id}=before.registration;
  for(const mode of ['restore','remove','unknown']){
    let current=before.registration,updates=0,removals=0,reads=0;
    const api={
      getWorldConfigurations:async()=>[],
      getScripts:async ({ids})=>{
        assert.deepEqual(ids,[id]);
        if(++reads===2)throw Error('Fixture readback interrupted');
        return current?[current]:[];
      },
      update:async ([patch])=>{
        assert.equal(patch.id,id);
        if(++updates===2&&mode!=='restore')throw Error('Fixture rejected the rollback');
        current={...current,js:patch.js};
      },
      unregister:async ({ids})=>{
        assert.deepEqual(ids,[id]);removals++;
        if(mode==='remove'){
          current=null;
          throw Error('Fixture removal completed but its reply was lost');
        }
      },
    };
    const expected={restore:/previous version was restored/,remove:/script was removed/,unknown:/Turn off Allow User Scripts/};
    await assert.rejects(replaceReviewedNativeScript({api,origin,id,bytes:next,expectedCurrentDigest:before.digest,
      expectedDigest:after.digest,permissions:{contains:async()=>true}}),expected[mode]);
    assert.equal(updates,2);
    assert.equal(removals,mode==='restore'?0:1);
    if(mode==='restore')assert.deepEqual(current,before.registration);
    if(mode==='remove')assert.equal(current,null);
  }
});

test('a changed world during update is removed instead of receiving rollback code', async()=>{
  const {reviewNativeScript,replaceReviewedNativeScript}=await engine;
  const source=bytes(),next=bytes('// @description Changed world');
  const old=await reviewNativeScript(source,origin),proposed=await reviewNativeScript(next,origin);
  const {id}=old.registration;
  let current=old.registration,worlds=[],writes=0,removed=0;
  const api={
    getScripts:async()=>current?[current]:[],
    getWorldConfigurations:async()=>worlds,
    update:async ([patch])=>{
      writes++;
      current={...current,js:patch.js};
      worlds=[{worldId:id,csp:"script-src 'none'"}];
    },
    unregister:async ({ids})=>{assert.deepEqual(ids,[id]);removed++;current=null;},
  };
  await assert.rejects(replaceReviewedNativeScript({api,id,origin,bytes:next,
    expectedCurrentDigest:old.digest,expectedDigest:proposed.digest,permissions:{contains:async()=>true}}),/script was removed/);
  assert.equal(writes,1,'do not write older code into a changed world');
  assert.equal(removed,1);
  assert.equal(current,null);
});

test('approved receipts never infer a live browser registration or reenable anything', async()=>{
 const {reviewNativeScript,reviewedNativeRegistrationState}=await engine;
 const plan=await reviewNativeScript(bytes(),origin);
 const receipt={state:'approved',id:plan.registration.id,digest:plan.digest,origin};
 let registrations=[], reads=0;
 const browser={getWorldConfigurations:async()=>[],getScripts:async ({ids})=>{reads++;assert.deepEqual(ids,[receipt.id]);return registrations;},
   register:async()=>assert.fail('Never automatically re-arm'),
   update:async()=>assert.fail('Never automatically replace'),
   unregister:async()=>assert.fail('Never unregister from a read operation')};
 const args={api:browser,permissions:{contains:async()=>true},receipt};
 for(const state of ['draft','revoked','needs-review']){
   assert.deepEqual(await reviewedNativeRegistrationState({...args,receipt:{...receipt,state}}),{state});
 }
 assert.equal(reads,0);
 assert.deepEqual(await reviewedNativeRegistrationState(args),{state:'not-registered'});
 registrations=[plan.registration];
 assert.deepEqual(await reviewedNativeRegistrationState(args),{state:'registered',digest:plan.digest});
 const changed=await reviewNativeScript(bytes('// @description Same header version, different bytes'),origin);
 registrations=[{...changed.registration,id:receipt.id,worldId:receipt.id}];
 assert.deepEqual(await reviewedNativeRegistrationState(args),{state:'needs-review'});
 assert.deepEqual(await reviewedNativeRegistrationState({...args,permissions:{contains:async()=>false}}),{state:'permission-required'});
 assert.deepEqual(await reviewedNativeRegistrationState({...args,api:null}),{state:'unverified'});
});

test('explicit site revocation verifies removal before releasing only its exact permission', async()=>{
 const {reviewNativeScript,revokeReviewedSite}=await engine;
 const {registration}=await reviewNativeScript(bytes(),origin);
 const other={...registration,id:'mfgx-reviewed-'+'e'.repeat(64),matches:['https://other.invalid/*']};
 let entries=[registration,other],granted=true,events=[];
 const request={origin,api:{
   getScripts:async()=>entries,
   unregister:async ({ids})=>{
     assert.deepEqual(ids,[registration.id]);events.push('remove-script');
     entries=entries.filter(entry=>!ids.includes(entry.id));
   },
 },permissions:{
   contains:async ({origins})=>{assert.deepEqual(origins,[origin+'/*']);return granted;},
   remove:async ({origins})=>{
     assert.deepEqual(origins,[origin+'/*']);events.push('release-grant');granted=false;return true;
   }
 }};
 await assert.rejects(revokeReviewedSite({...request,api:{...request.api,unregister:async()=>{}}}),/did not remove/);
 assert.deepEqual(events,[]);
 entries=[{...registration,matches:[...registration.matches,...other.matches]},other];
 await assert.rejects(revokeReviewedSite(request),/unverified site scope/);
 assert.deepEqual(events,[]);
 entries=[registration,other];
 assert.equal(await revokeReviewedSite(request),1);
 assert.deepEqual(events,['remove-script','release-grant']);
 assert.deepEqual(entries,[other]);
 assert.equal(await revokeReviewedSite(request),0);
});

test('registered-original read detects stale bytes, scope and unrelated IDs without changing registration',async()=>{
 const {readReviewedNativeOriginal,reviewNativeScript}=await engine;
 const data=bytes('// @description Unicode \u2603');
 const {digest,registration}=await reviewNativeScript(data,origin);
 let current=registration;
 const args={origin,id:registration.id,expectedDigest:digest,api:{getWorldConfigurations:async()=>[],getScripts:async ({ids})=>{
   assert.deepEqual(ids,[registration.id]);return [current];
 },register:async()=>assert.fail('read only'),unregister:async()=>assert.fail('read only')}};
 const original=await readReviewedNativeOriginal(args);
 assert.deepEqual(original.bytes,new Uint8Array(data));
 assert.equal(original.digest,digest);
 await assert.rejects(readReviewedNativeOriginal({...args,expectedDigest:'x'.repeat(64)}),/version changed/);
 current={...registration,allFrames:true};
 await assert.rejects(readReviewedNativeOriginal(args),/browser settings differ/);
});


test('stylesheet APIs are explicit and every injected source is inspected before original export', async()=>{
 const {reviewNativeScript,readReviewedNativeOriginal}=await engine;
 const styleBytes=(grants,extra='')=>new TextEncoder().encode(new TextDecoder().decode(bytes())
   .replace('// @grant none',grants.map(grant=>'// @grant '+grant).join('\r\n')+extra)).buffer;
 const input=styleBytes(['GM_addStyle','GM.addStyle']);
 const plan=await reviewNativeScript(input,origin);
 assert.deepEqual(plan.grants,['GM.addStyle','GM_addStyle']);
 assert.equal(plan.registration.js.length,3);
 assert.equal(plan.registration.js.at(-1).code,new TextDecoder().decode(input));
 for(const entries of [['GM_addStyle','none'],['GM_addStyle','GM_xmlhttpRequest'],['constructor'],['GM_addStyle','GM_addStyle']])
   await assert.rejects(reviewNativeScript(styleBytes(entries),origin),/supported|cannot honor/);
 await assert.rejects(reviewNativeScript(styleBytes(['GM_addStyle'],'\r\n// @run-at document-start'),origin),/require document-end/);
 const api={getWorldConfigurations:async()=>[],getScripts:async()=>[plan.registration]};
 const args={api,id:plan.registration.id,origin,expectedDigest:plan.digest};
 assert.deepEqual((await readReviewedNativeOriginal(args)).bytes,new Uint8Array(input));
 const bad=[...plan.registration.js];
 bad[0]={code:'/* Unexpected helper */'};
 await assert.rejects(readReviewedNativeOriginal({...args,api:{getScripts:async()=>[{...plan.registration,js:bad}]}}),/differ/);
});

test('compatibility names unsupported declarations without exposing their values or changing accepted grants',async()=>{
 const {reviewNativeScript}=await engine;
 await assert.rejects(reviewNativeScript(bytes('// @require https://private.invalid/?token=secret','// @connect private.invalid'),origin),error=>{
   assert.match(error.message,/@require, @connect/);
   assert.doesNotMatch(error.message,/private|token|secret/);
   return true;
 });
 const withGrant=value=>new TextEncoder().encode(new TextDecoder().decode(bytes()).replace('// @grant none',value)).buffer;
 await assert.rejects(reviewNativeScript(withGrant('// @grant GM_setValue\n// @grant https://private.invalid/?token=secret'),origin),error=>{
   assert.match(error.message,/Unsupported: GM_setValue and 1 other declaration/);
   assert.doesNotMatch(error.message,/private|token|secret/);
   return true;
 });
 await assert.rejects(reviewNativeScript(withGrant('// @grant GM_log\n// @grant GM_log'),origin),/duplicate @grant declarations/);
 await assert.rejects(reviewNativeScript(withGrant('// @grant none\n// @grant GM_log'),origin),/cannot be combined/);
 assert.deepEqual((await reviewNativeScript(withGrant('// @grant GM_log'),origin)).grants,['GM_log']);
});


test('metadata aliases preserve inert reviewed values, freeze fields and do not widen scope',async()=>{
 const {reviewNativeScript,readReviewedNativeOriginal}=await engine;
 const {runInNewContext}=require('node:vm');
 const name='Escaped "; globalThis.fixtureExecuted=1; //';
 const original=[ '// ==UserScript==','// @name '+name,'// @version 2.1','// @namespace local',
   '// @grant GM.info','// @grant GM_info','// @match '+origin+'/review/*','// @run-at document-start',
   '// ==/UserScript==','globalThis.scriptBodyRan=true;'].join('\n');
 const input=new TextEncoder().encode(original);
 const plan=await reviewNativeScript(input.buffer,origin);
 assert.equal(plan.registration.runAt,'document_start');
 assert.equal(plan.registration.js.at(-1).code,original);
 assert.equal(plan.registration.js.length,2);
 const realm={};
 runInNewContext(plan.registration.js[0].code,realm);
 assert.equal(realm.GM.info,realm.GM_info);
 assert.equal(realm.GM.info.script.name,name);
 assert.equal(realm.GM.info.script.version,'2.1');
 assert.equal(realm.GM.info.scriptWillUpdate,false);
 assert.equal(realm.GM.info.scriptMetaStr,original.split('\n').slice(0,-1).join('\n')+'\n');
 assert.equal(realm.GM.info.script.noframes,true);
 assert.equal(realm.GM.info.script.matches[0],origin+'/review/*');
 assert.ok(Object.isFrozen(realm.GM.info.script.matches));
 assert.equal(realm.GM.addStyle,undefined);
 assert.equal(realm.fixtureExecuted,undefined);
 assert.equal(realm.scriptBodyRan,undefined);
 const actual=await readReviewedNativeOriginal({api:{getWorldConfigurations:async()=>[],getScripts:async()=>[plan.registration]},
    id:plan.registration.id,origin,expectedDigest:plan.digest});
 assert.deepEqual(actual.bytes,input);
 const legacy=original.replace('// @grant GM.info\n','');
 const legacyPlan=await reviewNativeScript(new TextEncoder().encode(legacy).buffer,origin);
 const legacyWorld={};
 runInNewContext(legacyPlan.registration.js[0].code,legacyWorld);
 assert.ok(legacyWorld.GM_info);
 assert.equal(legacyWorld.GM,undefined);
 const combined=original.replace('// @run-at document-start','// @run-at document-end\n// @grant GM.addStyle');
 const combinedPlan=await reviewNativeScript(new TextEncoder().encode(combined).buffer,origin);
 const combinedWorld={};
 for(const helper of combinedPlan.registration.js.slice(0,-1))runInNewContext(helper.code,combinedWorld);
 assert.equal(combinedWorld.GM.info.script.runAt,'document-end');
 assert.equal(typeof combinedWorld.GM.addStyle,'function');
 assert.equal(combinedWorld.GM_addStyle,undefined);
});

test('emergency stop removes opaque Workshop registrations but not unrelated slots',async()=>{
  const {stopReviewedNativeScripts}=await engine;
  let rows=[{id:'mfgx-reviewed-unreadable',matches:null},{id:'unrelated-test'}];
  const getScripts=async()=>rows;
  const unregister=async({ids})=>{rows=rows.filter(row=>!ids.includes(row.id));};
  await assert.rejects(stopReviewedNativeScripts({getScripts,unregister:async()=>{throw Error('blocked');}}),/could not be stopped/);
  assert.equal(await stopReviewedNativeScripts({getScripts,unregister}),1);
  assert.deepEqual(rows,[{id:'unrelated-test'}]);
  assert.equal(await stopReviewedNativeScripts({getScripts,unregister}),0);
});


test('native console API is explicit, local, and bound to the original bytes',async()=>{
  const {reviewNativeScript,inspectReviewedNativeRegistration}=await engine;
  const origin='http://127.0.0.1';
  const userSource=['// ==UserScript==','// @name log example','// @match '+origin+'/*','// @grant GM_log',
    '// @grant GM_addStyle','// @grant GM.addStyle','// @grant GM.info','// ==/UserScript==','GM_log("local");'].join('\r\n');
  const plan=await reviewNativeScript(new TextEncoder().encode(userSource).buffer,origin);
  assert.equal(plan.registration.js.length,5);
  assert.match(plan.registration.js[2].code,/console\.log/);
  assert.doesNotMatch(plan.registration.js[2].code,/fetch|sendMessage|storage/);
  assert.equal(plan.registration.js.at(-1).code,userSource);
  assert.equal((await inspectReviewedNativeRegistration(plan.registration,origin)).digest,plan.digest);
  await assert.rejects(reviewNativeScript(new TextEncoder().encode(userSource.replace('GM_log','GM.log')).buffer,origin),/supported/);
});

test('expired approval cannot register or update despite successful browser readback',async()=>{
 const {reviewNativeScript,activateReviewedNativeScript,replaceReviewedNativeScript}=await engine;
 const source=bytes(),next=bytes('// @description Edited');
 const old=await reviewNativeScript(source,origin),edited=await reviewNativeScript(next,origin);
 let slots=[], checks=0, writes=0, rollbacks=0;
 const api={getWorldConfigurations:async()=>[],getScripts:async()=>slots,
   register:async()=>{writes++;},update:async()=>{writes++;},unregister:async()=>{writes++;}};
 const permissions={contains:async()=>true};
 const assertCurrentApproval=()=>{checks++;throw Error('Approval expired in the browser');};
 await assert.rejects(activateReviewedNativeScript({api,permissions,bytes:source,
   expectedDigest:old.digest,origin,assertCurrentApproval}),/Approval expired/);
 slots=[old.registration];
 await assert.rejects(replaceReviewedNativeScript({api,permissions,id:old.registration.id,
   origin,expectedCurrentDigest:old.digest,expectedDigest:edited.digest,bytes:next,
   beforeUpdate:()=>{rollbacks++;},assertCurrentApproval}),/Approval expired/);
 assert.deepEqual([checks,writes,rollbacks],[2,0,0]);
 assert.deepEqual(slots,[old.registration]);
});
