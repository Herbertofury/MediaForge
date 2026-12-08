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
 assert.equal(reviewed.registration.allFrames,false);
 assert.equal(reviewed.registration.runAt,'document_start');
 assert.deepEqual(reviewed.registration.matches,[origin+'/review/*']);
 assert.deepEqual(reviewed.registration.excludeMatches,[origin+'/review/private/*']);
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
 let registered=0, revoked=[];
 const api={register:async rows=>{
   registered++;
   assert.equal(rows[0].id,plan.registration.id);
 },unregister:async args=>{revoked=args.ids;}};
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
 await deactivateReviewedNativeScript(api,id);
 assert.deepEqual(revoked,[id]);
});
