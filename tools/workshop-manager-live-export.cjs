
'use strict';
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {chromium} = require('playwright');

const hash = input => createHash('sha256').update(input).digest('hex');
const managers={
  violentmonkey:{version:'2.50.0', size:720927,
    digest:'72f1de5a2edc4bc3cd3b3ca06c2b3631cdde4f06f8ed9e8b2b565bf77258b36c',
    worker:'/sw.js', dashboard:'/options/index.html#scripts', backupEnv:'MFGX_VM_CONVERTED_BACKUP',
    prepare:async()=>{}, add:addViolentmonkey, export:exportViolentmonkey},
  scriptcat:{version:'1.5.2', size:5323521,
    digest:'72615ddc91aae40d9e4d36b44cf3ae27c69e94a3db81e44857eaa2f168748390',
    worker:'/src/service_worker.js', dashboard:'/src/options.html', backupEnv:'MFGX_SC_CONVERTED_BACKUP',
    prepare:page=>page.getByRole('button',{name:'Maybe later',exact:true}).click({timeout:8000}),
    add:addScriptCat, export:exportScriptCat},
};
const root = path.resolve(__dirname,'..');
const python = process.env.MFGX_PYTHON || 'python';

async function addViolentmonkey(page,name,source) {
  const create=page.getByText('New',{exact:true});
  await create.waitFor({state:'attached',timeout:6000});
  if(!await create.isVisible())
    await page.locator('.vl-dropdown',{has:create}).locator('.vl-dropdown-toggle a').click({timeout:6000});
  await create.click({timeout:6000});
  const editor=page.locator('.CodeMirror textarea');
  await editor.waitFor({state:'attached',timeout:5000});
  await replaceEditor(page,editor,source);
  await page.getByRole('button',{name:'Save & Close',exact:true}).click({timeout:8000});
  await page.getByText(name,{exact:true}).waitFor({state:'attached',timeout:8000});
}
async function importViolentmonkeyBatch(page,dashboard,out,fixtures) {
  const seed=path.join(out,'synthetic-seed.zip');
  // Use the vendor's ordinary import UI to seed this disposable profile; the
  // archive later tested by Workshop is a separate download from its UI.
  const script=[
    'import json, sys, zipfile',
    'with zipfile.ZipFile(sys.argv[1], "x", compression=zipfile.ZIP_DEFLATED) as archive:',
    '    for item in json.load(sys.stdin): archive.writestr(item["title"] + ".user.js", item["source"].encode("utf-8"))',
  ].join('\n');
  execFileSync(python,['-B','-c',script,seed],{input:JSON.stringify(fixtures)});
  await importViolentmonkeyZip(page,dashboard,seed,fixtures.length,fixtures[0].title,fixtures.at(-1).title);
}
async function importViolentmonkeyZip(page,dashboard,input,count,first,last) {
  const settings=new URL(dashboard);
  settings.hash='#settings';
  await page.goto(settings.href);
  const [picker]=await Promise.all([page.waitForEvent('filechooser',{timeout:8000}),
    page.getByRole('button',{name:'Import from zip',exact:true}).click({timeout:8000})]);
  await picker.setFiles(input);
  await page.getByText(count+' item(s) are imported.',{exact:true}).waitFor({timeout:60000});
  await page.goto(dashboard);
  await page.getByText(first,{exact:true}).waitFor({timeout:8000});
  await page.getByText(last,{exact:true}).waitFor({timeout:8000});
}
async function addScriptCat(page,name,source) {
  await page.getByRole('heading',{name:'Installed Scripts',exact:true}).waitFor({timeout:8000});
  await page.getByRole('button',{name:'Create Script',exact:true}).first().click();
  await page.waitForURL(url=>url.hash.includes('/script/editor/'),{timeout:7000});
  const editor=page.getByRole('textbox',{name:'Editor content'});
  await editor.waitFor({timeout:8000});
  await replaceEditor(page,editor,source);
  await page.keyboard.press('Control+s');
  await page.getByText(name,{exact:true}).first().waitFor({timeout:8000});
  await page.getByRole('link',{name:'Installed Scripts',exact:true}).click();
  await page.getByRole('heading',{name:'Installed Scripts',exact:true}).waitFor({timeout:8000});
  await page.getByText(name,{exact:true}).first().waitFor({timeout:8000});
}
async function replaceEditor(page,editor,source) {
  await editor.focus();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText(source);
}
function sourceZipHashes(zip,{whole=false}={}){
  const script=[
    'import json, hashlib, re, sys, zipfile',
    'with zipfile.ZipFile(sys.argv[1]) as z:',
    '    rows=z.infolist()',
    '    assert len(rows)<=512 and len({i.filename for i in rows})==len(rows)',
    '    assert sum(i.file_size for i in rows)<=33*1024*1024 and all(i.file_size<=1024*1024 for i in rows)',
    '    if sys.argv[2]=="whole": assert len(rows)==120 and all(re.fullmatch(r"script-Archive-fixture-\\d+-[0-9a-f]{64}\\.user\\.js",i.filename) for i in rows)',
    '    print(json.dumps(sorted(hashlib.sha256(z.read(i)).hexdigest() for i in rows if i.filename.endswith(".user.js"))))',
  ].join('\n');
  return JSON.parse(execFileSync(python,['-B','-c',script,zip,whole?'whole':'originals'],{timeout:20000}));
}
async function exportViolentmonkey(page,dashboard) {
  const settings=new URL(dashboard);
  settings.hash='#settings';
  await page.goto(settings.href);
  await page.getByRole('link',{name:/^Please enable "Allow User Scripts"/}).waitFor({timeout:8000});
  const [file]=await Promise.all([page.waitForEvent('download',{timeout:15000}),
    page.getByRole('button',{name:'Export to zip',exact:true}).click({timeout:8000})]);
  return file;
}
async function exportScriptCat(page) {
  await page.getByRole('link',{name:'Tools',exact:true}).click();
  await page.getByRole('button',{name:'Export File',exact:true}).click({timeout:8000});
  const [file]=await Promise.all([page.waitForEvent('download',{timeout:15000}),
    page.getByRole('link',{name:/^Download manually/}).click({timeout:8000})]);
  return file;
}
async function main() {
  const [name='violentmonkey', scenario,...extra]=process.argv.slice(2);
  assert.ok(Object.hasOwn(managers,name),'Choose violentmonkey or scriptcat');
  const sameTitle=scenario==='--same-title'&&name==='scriptcat';
  const sourceRoundTrip=scenario==='--source-zip'&&name==='violentmonkey'&&extra.length===1;
  const count=scenario==='--count'&&extra.length===1&&/^\d{1,3}$/.test(extra[0])?Number(extra[0]):2;
  assert.ok(sourceRoundTrip||(!extra.length&&(scenario===undefined||sameTitle))||
    (scenario==='--count'&&extra.length===1&&count>=13&&count<=120),
  'Choose --same-title (ScriptCat only), --count 13..120, or --source-zip SYNTHETIC_ZIP (Violentmonkey only).');
  const manager=managers[name];
  const {MFGX_MANAGER_ZIP, MFGX_TEMP_ROOT, MFGX_EXTENSION_DIR, CHROMIUM} = process.env;
  assert.ok(MFGX_MANAGER_ZIP && MFGX_TEMP_ROOT && MFGX_EXTENSION_DIR,
    'Set MFGX_MANAGER_ZIP (pinned upstream ZIP), MFGX_TEMP_ROOT, and MFGX_EXTENSION_DIR (unpacked WorkshopTest Chromium ZIP).');
  const zip = await fs.realpath(MFGX_MANAGER_ZIP);
  assert.equal((await fs.stat(zip)).size,manager.size);
  assert.equal(hash(await fs.readFile(zip)),manager.digest,'Use the pinned upstream release archive');
  const out = await fs.mkdtemp(path.join(await fs.realpath(MFGX_TEMP_ROOT),name+'-live-'));
  const extension = path.join(out,'extension');
  execFileSync(python,['-B','-m','zipfile','-e',zip,extension]);
  const profile = path.join(out,'fresh-browser');
  const defaults = path.join(profile,'Default');
  await fs.mkdir(defaults,{recursive:true});
  await fs.writeFile(path.join(defaults,'Preferences'),JSON.stringify({
    download:{default_directory:out,prompt_for_download:false},
  }));
  const exported = path.join(out,'ui-export.zip');
  let sourceZip;
  const expected = [];
  if(sourceRoundTrip){
    const fixture=await fs.realpath(extra[0]);
    const stat=await fs.stat(fixture);
    assert.ok(stat.isFile()&&stat.size<32*1024*1024,'Expected the bounded synthetic Workshop source ZIP');
    sourceZip=path.join(out,'validated-workshop-source.zip');
    await fs.copyFile(fixture,sourceZip,require('node:fs').constants.COPYFILE_EXCL);
    const hashes=sourceZipHashes(sourceZip,{whole:true});
    const build=size=>Array.from({length:120},(_,i)=>{
      const header='// ==UserScript==\r\n// @name Archive fixture '+i+'\r\n// ==/UserScript==\r\n// ';
      return hash(header+String.fromCharCode(65+i%26).repeat(size-header.length));
    }).sort();
    const accepted=[build(40*1024),build(256*1024)].find(set=>set.every((value,i)=>value===hashes[i]));
    assert.ok(accepted,'This test only imports the generated 120 comment-only synthetic files');
    expected.push(...accepted);
  }
  const context = await chromium.launchPersistentContext(profile,{
    headless:true,...(CHROMIUM?{executablePath:CHROMIUM}:{channel:'chromium'}),
    args:['--disable-extensions-except='+extension,'--load-extension='+extension],
  });
  try {
    await context.route(/^https?:/,route=>route.abort());
    const relevant = worker=>worker.url().endsWith(manager.worker);
    const worker=context.serviceWorkers().find(relevant)||
      await context.waitForEvent('serviceworker',{predicate:relevant,timeout:10000});
    const dashboard=new URL(manager.dashboard,worker.url()).href;
    let page = await context.newPage();
    await page.goto(dashboard);
    await manager.prepare(page);
    const notes=sourceRoundTrip?[]:count===2?['one \u2603','two \u00e9']:Array.from({length:count},(_,index)=>'official fixture '+index);
    const fixtures=notes.map((note,index)=>{
      const title=sameTitle?'MediaForge Same Title':'MediaForge Export Fixture '+(index+1);
      const namespace=sameTitle?'workshop-test-'+(index+1):'workshop-test';
      const source=['// ==UserScript==','// @name '+title,'// @namespace '+namespace,
        '// @version 1.0.0','// @match https://example.invalid/never/*','// @grant none',
        '// ==/UserScript==','// '+note,''].join('\n');
      expected.push(hash(source));
      return {title,source};
    });
    if(sourceRoundTrip){
      await page.getByRole('link',{name:/^Please enable "Allow User Scripts"/}).waitFor({timeout:8000});
      await importViolentmonkeyZip(page,dashboard,sourceZip,120,'Archive fixture 0','Archive fixture 119');
    }else if(name==='violentmonkey'&&count>12)await importViolentmonkeyBatch(page,dashboard,out,fixtures);
    else for(const [index,{title,source}] of fixtures.entries()){
      await manager.add(page,title,source);
      if(sameTitle&&index===1){
        const matches=page.getByText(title,{exact:true});
        await matches.nth(1).waitFor({timeout:8000});
        assert.equal(await matches.count(),2);
      }
      if(name==='violentmonkey'){
        await page.close();
        page=await context.newPage();
        await page.goto(dashboard);
      }
    }
    const download=await manager.export(page,dashboard);
    await download.saveAs(exported);
    assert.equal(await download.failure(),null);
  } finally {
    await context.close();
  }
  if(sourceRoundTrip){
    assert.deepEqual(sourceZipHashes(exported),expected);
    const owned=await fs.realpath(out);
    assert.equal(path.dirname(owned),await fs.realpath(MFGX_TEMP_ROOT));
    assert.match(path.basename(owned),/^violentmonkey-live-[a-z0-9]+$/iu);
    await fs.rm(owned,{recursive:true,force:false,maxRetries:3});
    console.log('Official Violentmonkey '+manager.version+' imported and re-exported all 120 Workshop originals byte for byte.');
    return;
  }
  const converted=path.join(out,'converted.json');
  const inventory=path.join(out,'synthetic-originals.sha256');
  await fs.writeFile(inventory,expected.join('\n')+'\n',{flag:'wx'});
  const converter=['-B',path.join(__dirname,'workshop_vm_backup.py'),exported,'--manager',name,
    '--expected-count',String(expected.length),'--expected-sha256',inventory,'--inactive-backup',converted];
  if(sameTitle){
    assert.throws(()=>execFileSync(python,converter,{cwd:root,encoding:'utf8'}),error=>{
      assert.equal(error.status,2);
      assert.match(error.stderr,/Expected 2 scripts, found 1/);
      return true;
    });
    await assert.rejects(fs.stat(converted),{code:'ENOENT'});
    console.log('Workshop live ScriptCat same-title: two installed scripts, one ZIP original, refused conversion without output.');
    return;
  }
  execFileSync(python,converter,{cwd:root,stdio:'inherit'});
  const backup=JSON.parse(await fs.readFile(converted,'utf8'));
  assert.deepEqual(backup.files.map(row=>hash(Buffer.from(row.base64,'base64'))).sort(),expected.sort());
  if(count>12){
    execFileSync(process.execPath,[path.join(__dirname,'workshop-complete-backup-browser.cjs')],{
      cwd:root,stdio:'inherit',env:{...process.env,MFGX_VENDOR_ARCHIVE:exported,
        MFGX_VENDOR_CONVERTED:converted,MFGX_VENDOR_MANAGER:name,MFGX_TEMP_ROOT},timeout:180000});
  }else{
    execFileSync(process.execPath,[path.join(__dirname,'workshop-browser.cjs')],{cwd:root,stdio:'inherit',
      env:{...process.env,[manager.backupEnv]:converted,MFGX_TEMP_ROOT:out},timeout:180000});
  }
  console.log('Workshop live '+name+' '+manager.version+': official UI export, inactive converter, exact packaged browser restore.');
}
main().catch(error=>{console.error(error);process.exitCode=1});
