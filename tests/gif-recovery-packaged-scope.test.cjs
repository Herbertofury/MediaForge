'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs');
const {resolveGifRecoveryExtensionDir:choose}=require('../tools/gif-recovery-extension-dir.cjs');
const root=path.resolve('mfgx-author-fixture','source');
const zip=path.resolve('mfgx-author-fixture','newly-extracted-held-chromium');
const alias=path.resolve('mfgx-author-fixture','source-alias');
const explicit=()=>Promise.resolve();
const canonicalize=async p=>p===alias?root:p;

test('packaged mode requires an explicit absolute extracted runtime before dependency setup',async()=>{
  for(const env of [{MFGX_GIF_RECOVERY_MODE:'packaged'},
    {MFGX_GIF_RECOVERY_MODE:'packaged',MFGX_EXTENSION_DIR:''},
    {MFGX_GIF_RECOVERY_MODE:'packaged',MFGX_EXTENSION_DIR:'relative/runtime'}]){
    await assert.rejects(choose(root,env,()=>assert.fail('no path lookup before validation')),/explicit absolute/);
  }
});
test('packaged mode rejects both a checkout and a path that resolves back to it',async()=>{
  for(const p of [root,alias])
    await assert.rejects(choose(root,{MFGX_GIF_RECOVERY_MODE:'packaged',MFGX_EXTENSION_DIR:p},canonicalize),/source checkout/);
  assert.equal(await choose(root,{MFGX_GIF_RECOVERY_MODE:'packaged',MFGX_EXTENSION_DIR:zip},canonicalize),zip);
});
test('standalone source mode stays available only as an explicit choice',async()=>{
  await assert.rejects(choose(root,{},()=>assert.fail('no implicit source lookup')),/standalone source smoke/);
  assert.equal(await choose(root,{MFGX_GIF_RECOVERY_MODE:'source'},canonicalize),root);
  await assert.rejects(choose(root,{MFGX_GIF_RECOVERY_MODE:'source',MFGX_EXTENSION_DIR:zip},explicit),/does not accept/);
  assert.equal(await choose(root,{MFGX_EXTENSION_DIR:zip},canonicalize),zip);
});
test('CI streams uses the exact runtime it extracts and runner chooses it before Playwright or scratch',()=>{
  const read=n=>fs.readFileSync(path.join(__dirname,'../tools',n),'utf8');
  const shell=read('ci-verify-packaged-browser.sh');
  const command='MFGX_GIF_RECOVERY_MODE=packaged MFGX_EXTENSION_DIR="$runtime" node tools/gif-recovery-browser.cjs';
  assert.equal(shell.split('\n').filter(x=>x.includes('node tools/gif-recovery-browser.cjs')).map(x=>x.trim()).join('\n'),command);
  assert.match(shell,/runtime="\$work_root\/runtime"\s*mkdir "\$runtime"\s*unzip -q artifacts\/release\/\*-Chromium\.zip -d "\$runtime"/);
  assert(shell.indexOf('streams)')<shell.indexOf(command));
  const js=read('gif-recovery-browser.cjs');
  assert(js.indexOf('await resolveGifRecoveryExtensionDir')>0);
  assert(js.indexOf('await resolveGifRecoveryExtensionDir')<js.indexOf("require('playwright')"));
  assert(js.indexOf('await resolveGifRecoveryExtensionDir')<js.indexOf('fs.mkdtemp'));
  assert(!js.includes('process.env.MFGX_EXTENSION_DIR||'));
});
