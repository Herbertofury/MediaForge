'use strict';
const assert = require('node:assert/strict');
const {createServer} = require('node:http');
const {mkdtemp, realpath, rm} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright');

const lanes = ['bare', 'media', 'workshop'];
const operation=process.env.MFGX_WORKSHOP_BENCHMARK||'rules';
assert.ok(['rules','source-diff'].includes(operation),'Use rules or source-diff.');
const cpuProfile=process.env.MFGX_WORKSHOP_PAGE_CPU_RATE ?? '1';
assert.ok(['1','2','4','6'].includes(cpuProfile),'Use a page CPU slowdown factor of 1, 2, 4, or 6.');
const pageCpuRate=Number(cpuProfile);
const sourcePair=['current','proposed'].map(kind=>Buffer.from(
  Array.from({length:980},(_,i)=>'// fixture '+kind+' '+i+' '+kind.repeat(8)).join(String.fromCharCode(10))+String.fromCharCode(10)));
const rounds = 6; // two runs in each ordinal position, after one warm-up per lane
const expected = ['feature.svg', 'linked.svg', 'poster.svg'];
const image = '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="288"/>';
const fixture = '<!doctype html><title>Workshop performance fixture</title><link rel="icon" href="data:,">' +
  '<input autofocus aria-label="Type here">' +
  '<article><img src="/feature.svg"><a href="/linked.svg">Original</a><video poster="/poster.svg"></video></article>' +
  '<section>' + '<div><span>Unrelated page content</span></div>'.repeat(9000) + '</section>';
const rules = Buffer.from(JSON.stringify(Array.from({length: 980}, (_, i) => ({
  name: 'Loopback fixture ' + i, url: '^http://127[.]0[.]0[.]1/', pageElement: 'main > article',
  nextLink: 'a[rel=next]', ...(i === 0 ? {pageInit: 'doNotExecute()'} : {})
}))));
const percentile = (series, p) => +series.slice().sort((a, b) => a - b)[Math.ceil(series.length*p)-1].toFixed(2);
const summary = series => ({p50:percentile(series,0.5),p95:percentile(series,0.95),max:percentile(series,1)});

async function measure(context, mode, origin) {
  const site = await context.newPage();
  let workshop, siteSession;
  try {
    // Match the renderer profile across all compared lanes. Keep it confined
    // to the disposable site page, not the Workshop worker or the host.
    siteSession=await context.newCDPSession(site);
    await siteSession.send('Emulation.setCPUThrottlingRate',{rate:pageCpuRate});
    const worker = context.serviceWorkers().find(w => w.url().endsWith('/src/background.js'));
    assert.equal(Boolean(worker), mode !== 'bare');
    const networkAttempts = [];
    if (mode === 'workshop') {
      workshop = await context.newPage();
      workshop.on('request', request => {
        if (/^https?:/.test(request.url())) networkAttempts.push(request.url());
      });
      await workshop.route(/^https?:/, route => route.abort());
      await workshop.goto(new URL('/workshop.html', worker.url()).href);
      if(operation==='source-diff'){
        await workshop.getByText('Compare two local script files',{exact:true}).click();
        await workshop.getByLabel('Current script file',{exact:true})
          .setInputFiles({name:'current.user.js',mimeType:'text/javascript',buffer:sourcePair[0]});
        await workshop.getByLabel('Proposed script file',{exact:true})
          .setInputFiles({name:'proposed.user.js',mimeType:'text/javascript',buffer:sourcePair[1]});
      } else {
        await workshop.getByText('Review a Pagetual rule collection',{exact:true}).click();
        await workshop.getByLabel('Rule collection JSON',{exact:true})
          .setInputFiles({name:'loopback-rules.json', mimeType:'application/json', buffer:rules});
      }
    }

    const pagePath = origin + '/';
    await site.goto(pagePath);
    await site.getByRole('textbox').focus();
    await site.evaluate(() => {
      const result = window.fixtureMetrics = {input:[], longTasks:[]};
      const observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) result.longTasks.push(entry.duration);
      });
      observer.observe({entryTypes:['longtask']});
      document.querySelector('input').addEventListener('keydown', event => {
        if (event.isTrusted && event.key === 'a') result.input.push(Math.max(0, performance.now() - event.timeStamp));
      });
      window.finishFixture = () => {
        for (const entry of observer.takeRecords()) result.longTasks.push(entry.duration);
        observer.disconnect();
        return result;
      };
    });

    const tab = worker ? await worker.evaluate(async url => (await chrome.tabs.query({url}))[0]?.id, pagePath) : null;
    if (worker) assert.ok(tab);
    let scanning = Boolean(worker);
    let reviewing = Boolean(workshop);
    const scan = worker ? worker.evaluate(async id => {
      const start = performance.now();
      const response = await chrome.tabs.sendMessage(id,{type:'mfgx:getPageState',force:true},{frameId:0});
      return {ms: performance.now()-start, files:response.records.map(record=>record.url)};
    }, tab).finally(() => { scanning = false; }) : Promise.resolve(null);
    // Evaluate the button click in its own extension document without moving
    // focus off the page receiving real keyboard events.
    const review = workshop ? (async () => {
      const start = performance.now();
      const label=operation==='source-diff'?'Compare local files':'Review rules';
      const button = workshop.getByRole('button',{name:label,exact:true});
      await button.evaluate(node => node.click());
      if(operation==='source-diff'){
        await workshop.getByText('980 added lines, 980 removed lines. Showing the first 80 changed lines; 1880 more omitted.',{exact:true}).waitFor();
        assert.equal(await workshop.locator('#source-diff-rows li').count(),80);
      } else {
        await workshop.getByText(/Data shape only: 979 .* Declares script hooks: 1 .* Needs review: 0 .* Invalid shape: 0/).waitFor();
      }
      return performance.now()-start;
    })().finally(() => { reviewing = false; }) : Promise.resolve(null);
    const queuedDuring = {scan:0, review:0, both:0};
    const keys = (async () => {
      const host = [];
      for (let i=0;i<24;i++) {
        if (scanning) queuedDuring.scan++;
        if (reviewing) queuedDuring.review++;
        if (scanning && reviewing) queuedDuring.both++;
        const start = performance.now();
        await site.keyboard.press('a');
        host.push(performance.now()-start);
      }
      return host;
    })();
    const [scanResult, reviewMs, host] = await Promise.all([scan,review,keys]);
    const page = await site.evaluate(() => window.finishFixture());
    assert.equal(await site.getByRole('textbox').inputValue(), 'a'.repeat(24));
    assert.equal(page.input.length, 24, 'need 24 actual Chromium key events');
    assert.deepEqual(networkAttempts, [], 'local Workshop work must not reach a provider');
    const files = scanResult ? [...new Set(scanResult.files)].sort() : null;
    if (files) assert.deepEqual(files, expected.map(file=>origin+'/'+file), 'exact fixture discovery');
    return {input:page.input, host, longTasks:page.longTasks, discoveryMs:scanResult?.ms ?? null, reviewMs, files, queuedDuring};
  } finally {
    await siteSession?.detach().catch(()=>{});
    await site.close();
    await workshop?.close();
  }
}

async function main() {
  assert.ok(process.env.MFGX_EXTENSION_DIR, 'Use an unpacked candidate Chromium ZIP');
  const extension = await realpath(process.env.MFGX_EXTENSION_DIR);
  const parent = await realpath(process.env.MFGX_TEMP_ROOT || tmpdir());
  const dir = await mkdtemp(path.join(parent,'mfgx-workshop-performance-'));
  const contexts = new Map();
  const server = createServer((req,res) => {
    if (req.url === '/') return res.writeHead(200,{'Content-Type':'text/html'}).end(fixture);
    if (expected.includes(req.url?.slice(1))) return res.writeHead(200,{'Content-Type':'image/svg+xml'}).end(image);
    return res.writeHead(404).end();
  });
  try {
    await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).once('error',reject));
    const origin = 'http://127.0.0.1:'+server.address().port;
    const workerMatches = worker => worker.url().startsWith('chrome-extension:') && worker.url().endsWith('/src/background.js');
    for (const mode of lanes) {
      const context = await chromium.launchPersistentContext(path.join(dir,mode),{
        headless:true,channel:'chromium',executablePath:process.env.CHROMIUM||undefined,
        args:mode === 'bare' ? ['--disable-extensions'] : ['--disable-extensions-except='+extension,'--load-extension='+extension],
        ...(mode === 'bare' ? {} : {ignoreDefaultArgs:['--disable-extensions']})
      });
      contexts.set(mode, context);
      if (mode !== 'bare' && !context.serviceWorkers().some(workerMatches)) {
        await context.waitForEvent('serviceworker',{predicate:workerMatches,timeout:15000});
      }
      await measure(context, mode, origin);
    }
    const samples = Object.fromEntries(lanes.map(mode => [mode,[]]));
    const orders = [[0,1,2],[1,2,0],[2,0,1],[2,1,0],[1,0,2],[0,2,1]];
    let exactMediaSet;
    for (let i=0;i<rounds;i++) {
      for (const j of orders[i]) {
        const mode = lanes[j];
        const measured = await measure(contexts.get(mode),mode,origin);
        if (measured.files) {
          exactMediaSet ??= measured.files;
          assert.deepEqual(measured.files,exactMediaSet,'Workshop review must not change the discovery set');
        }
        samples[mode].push(measured);
      }
    }
    console.log(JSON.stringify({
      scope:'Loopback Chromium fixture; evidence only, not field INP, equivalent original-script comparison, or a hardware-independent latency threshold.',
      platform:process.platform, operation, rounds, inputPerLane:rounds*24,
      pageCpuThrottle:{scope:'fixture page renderer; not host CPU or Workshop worker',rate:pageCpuRate},
      nativeDiscoverySet:exactMediaSet.map(url=>new URL(url).pathname),
      measurements:Object.fromEntries(lanes.map(mode=>{
        const runs=samples[mode];
        const timings = key => runs[0][key] === null ? null : summary(runs.map(run=>run[key]));
        return [mode,{
          keyStartDelayMs:summary(runs.flatMap(run=>run.input)),
          keyRoundTripMs:summary(runs.flatMap(run=>run.host)),
          pageLongTasksMs:runs.flatMap(run=>run.longTasks),
          discoveryMs:timings('discoveryMs'),[operation==='source-diff'?'sourceDiffMs':'ruleReviewMs']:timings('reviewMs'),
          keysQueuedWhileOperationsPending:Object.fromEntries(['scan','review','both'].map(key=>
            [key,runs.reduce((count,run)=>count+run.queuedDuring[key],0)]))
        }];
      }))
    },null,2));
  } finally {
    await Promise.all([...contexts.values()].map(context=>context.close()));
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    assert.equal(path.dirname(await realpath(dir)),parent);
    await rm(dir,{recursive:true,force:true});
  }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
