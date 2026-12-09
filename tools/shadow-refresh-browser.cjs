'use strict';
const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {mkdtemp,realpath,rm}=require('node:fs/promises');
const path=require('node:path');
const {tmpdir}=require('node:os');
const {chromium}=require('playwright');

const fixture='<!doctype html><link rel="icon" href="data:,"><title>Shadow media test</title>'+
  '<input aria-label="Input"><div id="host"></div>'+
  '<section>'+'<div><span>ordinary content</span></div>'.repeat(9000)+'</section>';

async function measure(context,origin,{mutate=false}={}){
  const worker=context.serviceWorkers().find(w=>w.url().endsWith('/src/background.js'))||
    await context.waitForEvent('serviceworker',{predicate:w=>w.url().endsWith('/src/background.js'),timeout:15000});
  const page=await context.newPage();
  try{
    await page.goto(origin);
    await page.evaluate(()=>{
      const host=document.querySelector('#host');
      const root=host.attachShadow({mode:'open'});
      root.innerHTML='<a href="/existing.png">Existing</a><div id="child"></div>';
      window.fixtureRoot=root;
      window.fixtureHost=host;
    });
    const id=await worker.evaluate(async url=>(await chrome.tabs.query({url}))[0].id,origin+'/');
    async function scan(){
      return worker.evaluate(async id=>{
        const t=performance.now();
        const result=await chrome.tabs.sendMessage(id,{type:'mfgx:getPageState',force:true},{frameId:0});
        if(!result?.ok)throw Error(result?.error||'No snapshot');
        return {ms:performance.now()-t,rows:result.records.map(({type,url,position,source})=>({type,url,position,source}))};
      },id);
    }
    const first=await scan();
    assert.deepEqual(first.rows.map(r=>r.url),[origin+'/existing.png']);
    const elapsed=[];
    for(let run=0;run<6;run++){
      const work=scan();
      await page.getByRole('textbox',{name:'Input'}).press('a');
      const next=await work;
      assert.deepEqual(next.rows,first.rows,'same result identity, position and source');
      elapsed.push(next.ms);
    }
    assert.equal(await page.getByRole('textbox',{name:'Input'}).inputValue(),'aaaaaa');
    if(mutate){
      await page.evaluate(()=>{
        window.fixtureRoot.querySelector('#child').attachShadow({mode:'open'}).innerHTML='<a href="/new.png">Nested</a>';
      });
      assert.deepEqual((await scan()).rows.map(r=>r.url),[origin+'/existing.png',origin+'/new.png']);
      await page.evaluate(()=>window.fixtureHost.remove());
      assert.deepEqual((await scan()).rows,[]);
      await page.evaluate(()=>document.body.prepend(window.fixtureHost));
      assert.deepEqual((await scan()).rows.map(r=>r.url),[origin+'/existing.png',origin+'/new.png']);
      console.log('Shadow refresh: discovers a new nested root and reattached media exactly once; detached sources stay out.');
    }
    return elapsed;
  }finally{
    await page.close();
  }
}

(async()=>{
  const parent=await realpath(process.env.MFGX_TEMP_ROOT||tmpdir());
  assert.ok(process.env.MFGX_EXTENSION_DIR,'Supply the packaged Chromium candidate.');
  const owned=await mkdtemp(path.join(parent,'mfgx-shadow-refresh-'));
  const requests=[];
  const server=createServer((req,res)=>{
    requests.push(req.url);
    if(req.url==='/')return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(fixture);
    return res.writeHead(404).end();
  });
  const active=[];
  try{
    await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    async function launch(name,dir){
      const extension=await realpath(dir);
      const context=await chromium.launchPersistentContext(path.join(owned,name),{headless:true,
        ...(process.env.CHROMIUM?{executablePath:process.env.CHROMIUM}:{channel:'chromium'}),
        args:['--disable-extensions-except='+extension,'--load-extension='+extension]});
      active.push(context);
      return context;
    }
    const candidate=await launch('candidate',process.env.MFGX_EXTENSION_DIR);
    if(process.env.MFGX_BASE_EXTENSION_DIR){
      const base=await launch('baseline',process.env.MFGX_BASE_EXTENSION_DIR);
      const lanes={baseline:[],candidate:[]};
      for(const order of [['baseline','candidate'],['candidate','baseline'],['baseline','candidate'],['candidate','baseline']]){
        for(const lane of order)lanes[lane].push(...await measure(lane==='baseline'?base:candidate,origin));
      }
      const median=series=>{const s=series.slice().sort((a,b)=>a-b);return +((s[s.length/2-1]+s[s.length/2])/2).toFixed(2);};
      console.log(JSON.stringify({workload:'18,000 ordinary nodes plus one existing shadow link',
        runs:lanes.baseline.length,medianMs:{baseline:median(lanes.baseline),candidate:median(lanes.candidate)}}));
    }
    await measure(candidate,origin,{mutate:true});
    assert.ok(requests.length>0&&requests.every(url=>url==='/'),'scanning must not fetch linked media');
  }finally{
    await Promise.all(active.map(ctx=>ctx.close()));
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    assert.equal(path.dirname(await realpath(owned)),parent);
    await rm(owned,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
