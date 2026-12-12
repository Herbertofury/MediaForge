'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const core=import('../src/workshop/permission-receipt.mjs');
test('receipt separates manifest, current grants and host scope without returning origins',async()=>{
  const {summarizeWorkshopPermissions:inspect}=await core;
  const data=inspect({permissions:['storage','downloads','storage'],optional_permissions:['userScripts']},{
    permissions:['storage'],origins:['https://sensitive-fixture.invalid/private/*']
  });
  assert.deepEqual(data,{required:['downloads','storage'],optional:['userScripts'],granted:['storage'],
    originCount:1,webCoverage:'limited-patterns',userscripts:false});
  assert.doesNotMatch(JSON.stringify(data),/sensitive-fixture|private/);
});
test('public browser-host pattern classes are not equivalent to installed script activity',async()=>{
  const {summarizeWorkshopPermissions:inspect}=await core;
  for(const [origins,coverage] of [[[],'none'],[['http://*/*'],'limited-patterns'],[['*://*/*'],'all-web'],
    [['http://*/*','https://*/*'],'all-web'],[['<all_urls>'],'all-supported']]){
    const result=inspect({},{origins,permissions:['userScripts']});
    assert.equal(result.webCoverage,coverage);assert.equal(result.userscripts,true);
    assert.equal(result.originCount,origins.length);
  }
});
test('receipt never treats unavailable or invalid grants as no permission',async()=>{
  const {summarizeWorkshopPermissions:inspect}=await core;
  assert.deepEqual(inspect({permissions:['storage']},null),{required:['storage'],optional:[],
    granted:null,originCount:null,webCoverage:null,userscripts:null});
  assert.throws(()=>inspect({},{}),/expected format/);
  assert.throws(()=>inspect({},{permissions:['storage'],origins:Array(513).fill('https://x/*')}),/expected format/);
  assert.throws(()=>inspect({permissions:['<script>']},null),/expected format/);
});
