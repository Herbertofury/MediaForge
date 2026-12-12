'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
test('exact Workshop host checks cannot turn URLs or wildcards into broader requests',async()=>{
 const {workshopHostPattern,workshopEngineState}=await import('../src/workshop/permission-receipt.mjs');
 assert.equal(workshopHostPattern(' https://authored.invalid '),'https://authored.invalid/*');
 for(const input of ['http://authored.invalid','https://a.invalid/','https://a.invalid/path','https://a.invalid?x',
  'https://a.invalid:443','https://u@a.invalid','https://*.a.invalid','https://127.0.0.1','https://a.invalid#x'])
  assert.throws(()=>workshopHostPattern(input),/one exact HTTPS origin/);
 assert.equal(workshopEngineState({permissions:['downloads'],host_permissions:['<all_urls>']},true),'not-declared');
 assert.equal(workshopEngineState({optional_permissions:['userScripts']},false),'api-unavailable');
 assert.equal(workshopEngineState({permissions:['userScripts']},true),'api-visible');
});
