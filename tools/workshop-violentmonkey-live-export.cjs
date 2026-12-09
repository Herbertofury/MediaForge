
'use strict';
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {chromium} = require('playwright');

const hash = input => createHash('sha256').update(input).digest('hex');
const expectedDistribution = '72f1de5a2edc4bc3cd3b3ca06c2b3631cdde4f06f8ed9e8b2b565bf77258b36c';
const root = path.resolve(__dirname,'..');
const python = process.env.MFGX_PYTHON || 'python';

async function main() {
  const {MFGX_VM_ZIP, MFGX_TEMP_ROOT, MFGX_EXTENSION_DIR, CHROMIUM} = process.env;
  assert.ok(MFGX_VM_ZIP && MFGX_TEMP_ROOT && MFGX_EXTENSION_DIR,
    'Set MFGX_VM_ZIP (official MV3 v2.50.0), MFGX_TEMP_ROOT, and MFGX_EXTENSION_DIR (unpacked WorkshopTest Chromium ZIP).');
  const zip = await fs.realpath(MFGX_VM_ZIP);
  assert.equal((await fs.stat(zip)).size,720927);
  assert.equal(hash(await fs.readFile(zip)),expectedDistribution,'Use the pinned upstream release archive');
  const out = await fs.mkdtemp(path.join(await fs.realpath(MFGX_TEMP_ROOT),'violentmonkey-live-'));
  const extension = path.join(out,'violentmonkey');
  execFileSync(python,['-B','-m','zipfile','-e',zip,extension]);
  const profile = path.join(out,'fresh-browser');
  const exported = path.join(out,'ui-export.zip');
  const context = await chromium.launchPersistentContext(profile,{
    headless:true,...(CHROMIUM?{executablePath:CHROMIUM}:{channel:'chromium'}),
    args:['--disable-extensions-except='+extension,'--load-extension='+extension],
  });
  const expected = [];
  try {
    await context.route(/^https?:/,route=>route.abort());
    const relevant = worker=>worker.url().endsWith('/sw.js');
    const worker=context.serviceWorkers().find(relevant)||
      await context.waitForEvent('serviceworker',{predicate:relevant,timeout:10000});
    const dashboard=new URL('options/index.html',worker.url()).href;
    let page = await context.newPage();
    await page.goto(dashboard+'#scripts');
    for(const [index,note] of ['one \u2603','two \u00e9'].entries()){
      const name='MediaForge Export Fixture '+(index+1);
      const source=['// ==UserScript==','// @name '+name,'// @namespace workshop-test',
        '// @version 1.0.0','// @match https://example.invalid/never/*','// @grant none',
        '// ==/UserScript==','// '+note,''].join('\n');
      expected.push(hash(source));
      const create=page.getByText('New',{exact:true});
      await create.waitFor({state:'attached',timeout:6000});
      if(!await create.isVisible())
        await page.locator('.vl-dropdown',{has:create}).locator('.vl-dropdown-toggle a').click({timeout:6000});
      await create.click({timeout:6000});
      const editor=page.locator('.CodeMirror textarea');
      await editor.waitFor({state:'attached',timeout:5000});
      await editor.focus();
      await page.keyboard.press('Control+a');
      await page.keyboard.insertText(source);
      await page.getByRole('button',{name:'Save & Close',exact:true}).click({timeout:8000});
      await page.getByText(name,{exact:true}).waitFor({state:'attached',timeout:8000});
      await page.close();
      page=await context.newPage();
      await page.goto(dashboard+'#scripts');
    }
    await page.goto(dashboard+'#settings');
    assert.equal(await page.getByRole('link',{name:/^Please enable "Allow User Scripts"/}).count(),1,
      'The fixture must leave the browser execution switch off');
    const [download]=await Promise.all([page.waitForEvent('download',{timeout:15000}),
      page.getByRole('button',{name:'Export to zip',exact:true}).click({timeout:8000})]);
    await download.saveAs(exported);
    assert.equal(await download.failure(),null);
  } finally {
    await context.close();
  }
  const converted=path.join(out,'converted.json');
  execFileSync(python,['-B',path.join(__dirname,'workshop_vm_backup.py'),exported,'--inactive-backup',converted],{cwd:root,stdio:'inherit'});
  const backup=JSON.parse(await fs.readFile(converted,'utf8'));
  assert.deepEqual(backup.files.map(row=>hash(Buffer.from(row.base64,'base64'))).sort(),expected.sort());
  execFileSync(process.execPath,[path.join(__dirname,'workshop-browser.cjs')],{cwd:root,stdio:'inherit',
    env:{...process.env,MFGX_VM_CONVERTED_BACKUP:converted,MFGX_TEMP_ROOT:out},timeout:180000});
  console.log('Workshop live Violentmonkey 2.50.0: official UI export → inactive converter → exact packaged browser restore.');
}
main().catch(error=>{console.error(error);process.exitCode=1});
