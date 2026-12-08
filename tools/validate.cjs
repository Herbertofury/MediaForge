const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const root = path.resolve(__dirname,'..');
const manifest = JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8'));
const errors=[];
const check=(ok,msg)=>{if(!ok)errors.push(msg)};
check(manifest.manifest_version===3,'manifest_version must be 3');
check(manifest.side_panel?.default_path==='sidepanel.html','side_panel must point to sidepanel.html');
check((manifest.permissions||[]).includes('scripting'),'scripting permission is required for cross-frame deep scan');
const genericScript=(manifest.content_scripts||[]).find(cs=>(cs.matches||[]).includes('<all_urls>'));
check(genericScript?.all_frames===true,'generic content script must run in all frames for deep media coverage');
check(fs.existsSync(path.join(root,'zipper.html'))&&fs.existsSync(path.join(root,'zipper.js'))&&fs.existsSync(path.join(root,'src/zip-core.js')),'ZIP worker files must exist');
check(manifest.sidebar_action?.default_panel==='sidepanel.html','Opera sidebar_action must point to sidepanel.html');
const version=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version;
for(const name of ['manifest.json','manifest.opera-gx.json','manifest.chromium.json']){
  const variant=JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
  check(variant.version===version,`${name}: version differs from package.json`);
  const main=variant.content_scripts?.find(item=>item.world==='MAIN');
  const isolated=variant.content_scripts?.find(item=>item.world==='ISOLATED');
  check(main?.js?.includes('src/x-media-page.js')&&!main?.js?.includes('src/x-media.js')&&isolated?.js?.includes('src/x-media.js'),
    `${name}: X MAIN and ISOLATED worlds need separate script paths`);
  check(JSON.stringify(variant.host_permissions)===JSON.stringify(manifest.host_permissions),`${name}: host permissions changed`);
}
// Chromium may deduplicate a matching content-script filename across worlds.
check(fs.readFileSync(path.join(root,'src/x-media-page.js')).equals(fs.readFileSync(path.join(root,'src/x-media.js'))),
  'X page parser must match canonical source: cp src/x-media.js src/x-media-page.js');
const zipCore=path.join(root,'vendor/zipjs/zip-core.min.js');
const zipHash=require('node:crypto').createHash('sha256').update(fs.readFileSync(zipCore)).digest('hex');
check(zipHash==='d9166832dfb9309e478ed980921fd3c5f1b4a3a2ca302b654406ad2454ed80c9','zip.js bundled digest mismatch');
check(fs.existsSync(path.join(root,'vendor/zipjs/LICENSE')),'zip.js license missing');

const wasmCsp = "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'";
for(const name of ['manifest.json','manifest.opera-gx.json','manifest.chromium.json']){
  const variant=JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
  check(variant.content_security_policy?.extension_pages===wasmCsp, name+': local-only WASM policy required');
}
for (const worker of ['src/stream-mux-worker.mjs','src/stream-disk-mux-worker.mjs'])
  check(fs.existsSync(path.join(root,worker)),'local stream worker missing: '+worker);
const muxRoot=path.join(root,'vendor/hls-mux');
const muxExpected=new Set(['mediaforge_hls_browser_mux.mjs','mediaforge_hls_browser_mux_bg.wasm','DEPENDENCY-LICENSES.txt']);
for(const row of fs.readFileSync(path.join(muxRoot,'SHA256.txt'),'utf8').trim().split(/\r?\n/)){
  const found=/^([0-9a-f]{64})  ([\w.-]+)$/.exec(row);
  if(!found||!muxExpected.delete(found[2])){check(false,'unexpected or duplicate stream mux manifest entry');continue;}
  const digest=require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(muxRoot,found[2]))).digest('hex');
  check(digest===found[1],'stream mux digest mismatch: '+found[2]);
}
check(muxExpected.size===0,'stream mux manifest is incomplete');
const dashRoot=path.join(root,'vendor/dash-plan');
const dashExpected=new Set(['mediaforge_dash_browser_plan.mjs','mediaforge_dash_browser_plan_bg.wasm','DEPENDENCY-LICENSES.txt']);
for(const row of fs.readFileSync(path.join(dashRoot,'SHA256.txt'),'utf8').trim().split(/\r?\n/)){
  const found=/^([0-9a-f]{64})  ([\w.-]+)$/.exec(row);
  if(!found||!dashExpected.delete(found[2])){check(false,'unexpected or duplicate DASH planner entry');continue;}
  const digest=require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(dashRoot,found[2]))).digest('hex');
  check(digest===found[1],'DASH planner digest mismatch: '+found[2]);
}
check(dashExpected.size===0,'DASH planner manifest is incomplete');

const gifWasm=fs.readFileSync(path.join(root,'src/gif-dither.wasm'));
const cleanWasm=fs.readFileSync(path.join(root,'src/gif-clean-palette.wasm'));
check(require('node:crypto').createHash('sha256').update(gifWasm).digest('hex')===
  '751fca91933afe33e560a940a8b7a3bf37ca15dce4e93962447815de8bc5ecdd','GIF WASM digest mismatch');
check(require('node:crypto').createHash('sha256').update(cleanWasm).digest('hex')===
  '2c260e69a003c8eb98069a5943e00fb1fec8f0be42f598d4cefc99f059737e23','Clean GIF WASM digest mismatch');
for (const image of [gifWasm,cleanWasm]) {
const gifModule=new WebAssembly.Module(image);
check(WebAssembly.Module.imports(gifModule).length===0,'GIF WASM must have no imports');
check(WebAssembly.Module.exports(gifModule).filter(e=>e.kind==='function').map(e=>e.name).sort().join(',')==='map,release,reserve',
  'unexpected GIF WASM ABI');
}

const allowedPerms=new Set(['downloads','storage','tabs','sidePanel','scripting']);
for(const p of manifest.permissions||[])check(allowedPerms.has(p),`unexpected permission: ${p}`);
const refs=new Set(['sidepanel.html']);
if(manifest.background?.service_worker)refs.add(manifest.background.service_worker);
for(const cs of manifest.content_scripts||[]){for(const f of [...(cs.js||[]),...(cs.css||[])])refs.add(f);}
for(const f of Object.values(manifest.icons||{}))refs.add(f);
for(const f of Object.values(manifest.action?.default_icon||{}))refs.add(f);
for(const f of Object.values(manifest.sidebar_action?.default_icon||{}))refs.add(f);
for(const f of refs)check(fs.existsSync(path.join(root,f)),`manifest reference missing: ${f}`);
for(const html of ['sidepanel.html','converter.html','zipper.html','workshop.html']){
  const s=fs.readFileSync(path.join(root,html),'utf8');
  for(const m of s.matchAll(/<script[^>]+src=["']([^"']+)["']/gi))check(fs.existsSync(path.join(root,m[1])),`${html}: script is missing: ${m[1]}`);
  check(!/<script[^>]+src=["']https?:/i.test(s),`${html}: remote script is forbidden`);
}
const files=[];function walk(dir){for(const name of fs.readdirSync(dir)){const p=path.join(dir,name);const st=fs.statSync(p);if(st.isDirectory()){if(name!=='node_modules')walk(p);}else files.push(p);}}walk(root);
for(const p of files.filter(p=>p.endsWith('.js')||p.endsWith('.mjs')||p.endsWith('.cjs'))){
  const s=fs.readFileSync(p,'utf8');
  if(!p.endsWith('validate.cjs')){check(!/\beval\s*\(/.test(s),`${path.relative(root,p)}: eval forbidden`);check(!/new\s+Function\s*\(/.test(s),`${path.relative(root,p)}: new Function forbidden`);}
}
const modules=new Set(['converter.js','src/quantize.mjs','vendor/gifenc/gifenc.mjs','workshop.js','src/workshop/script-metadata.js']);
for(const p of files.filter(p=>p.endsWith('.js')||p.endsWith('.mjs')||p.endsWith('.cjs'))){
  const rel=path.relative(root,p).replaceAll('\\','/');
  const r=modules.has(rel)
    ? cp.spawnSync(process.execPath,['--input-type=module','--check'],{input:fs.readFileSync(p),encoding:'utf8'})
    : cp.spawnSync(process.execPath,['--check',p],{encoding:'utf8'});
  check(r.status===0,`${rel}: syntax check failed\n${r.stderr||r.stdout}`);
}
if(errors.length){console.error(errors.join('\n'));process.exit(1);}console.log(`Validation OK: ${files.length} files, ${refs.size} manifest references, permissions locked.`);
