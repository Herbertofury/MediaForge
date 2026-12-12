'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {createServer} = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium} = require('playwright');

async function main() {
  assert.ok(process.env.MFGX_EXTENSION_DIR, 'Use an unpacked candidate Chromium ZIP');
  const extension = await fs.realpath(process.env.MFGX_EXTENSION_DIR);
  const parent = await fs.realpath(process.env.MFGX_TEMP_ROOT || os.tmpdir());
  const profile = await fs.mkdtemp(path.join(parent,'mfgx-selection-search-'));
  const downloads=path.join(profile,'chapter-downloads');
  const previews=[],manualPages=[];
  let visibleResources=0,privateResources=0;
  const secondOrigin=createServer((req,res)=>{
    const requestPath=new URL(req.url,'http://127.0.0.1').pathname;
    if(requestPath==='/alternate-sample-page')return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'})
      .end('<title>Other source origin</title><link rel="icon" href="data:,"><p>Do not sample this origin</p>');
    if(requestPath!=='/sensitive-cross-resource')return res.writeHead(404).end();
    privateResources++;
    res.writeHead(200,{'Content-Type':'image/gif','Cache-Control':'no-store'}).end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64'));
  });
  const server = createServer((req,res)=>{
    if(req.url.startsWith('/private-sample-visible')){
      visibleResources++;res.writeHead(200,{'Content-Type':'text/plain','Cache-Control':'no-store'}).end('x'.repeat(2048));
      return;
    }
    if(req.url.startsWith('/preview/'))previews.push(req.url);
    if(req.url.startsWith('/manual/'))manualPages.push(req.url);
    if(req.url==='/preview/redirect'){
      res.writeHead(302,{Location:'/preview/unreviewed'}).end();
      return;
    }
    if(req.url==='/preview/slow'){
      setTimeout(()=>res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end('<main><p>Slow canceled article</p></main>'),1100);
      return;
    }
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(
    '<title>Selection fixture</title><link rel="icon" href="data:,"><p id="text">rÃ©sumÃ© <b>&amp;</b> private # tag</p>'+
    '<pre id="chapter-one">Opening line &amp; moon.\n\nSecond paragraph.</pre>'+
    '<pre id="chapter-two">Final page.\nHeading two.\n&lt;img src=https://example.invalid/not-loaded&gt;&lt;script&gt;never()&lt;/script&gt;</pre><div id="chapter-long">'+'z'.repeat(32769)+'</div>'+
    '<p id="long">'+ 'x'.repeat(600) +'</p><div id="editable" contenteditable>Do not move draft text</div>'+
    '<input id="password" type="password" value="fixture-password">'+
    (req.url.startsWith('/article')?"<article><h1>The heading</h1><p>Intro <a href=\"https://example.invalid/not-contacted\">link</a>.</p><nav><p>Private navigation</p></nav><fieldset contenteditable><p>Draft editor secret</p></fieldset><div style=\"display:none\"><p>Hidden private text</p></div><section style=\"opacity:0\"><p>Transparent secret</p></section><p>First line<br>Second line.</p><pre>line one\n  line two</pre><aside><p>Advertisement</p></aside></article>":'')+
    (req.url==='/article/ambiguous'?'<article><p>Other source</p></article>':'')+
    (req.url.startsWith('/landmark')?'<main hidden><p>Hidden main</p></main><div role="main"><h1>Documentation body</h1><p>Keep the manual.</p><div role="navigation"><p>Skip the navigation.</p></div><div role="textbox"><p>Skip the editor.</p></div></div><aside><p>Skip the sidebar.</p></aside>':'')+
    (req.url==='/landmark/ambiguous'?'<main><p>Other main area</p></main>':'')+
    (req.url==='/sequence?page=1'?'<a rel="next" href="/sequence?page=2">Next</a>':'')+
    (req.url==='/manual/start'?'<a class="chapter-next" href="/manual/two">Next manual chapter</a><a class="chapter-next" style="display:none" href="/manual/hidden">Hidden</a>':'')+
    (req.url==='/sequence/ambiguous'?'<link rel="next" href="/seen/one"><a rel="next" href="/seen/two">Next</a>':'')+
    (req.url==='/sequence/cross'?'<a rel="next" href="https://www.google.com/search?q=wrong">Next</a>':'')+
    (req.url==='/preview/start'?'<a rel="next" href="/preview/article">Next</a>':'')+
    (req.url==='/preview/article'?'<main><h1>Next article</h1><p>Only this reviewed page.</p></main>':'')+
    (req.url==='/preview/redirect-start'?'<a rel="next" href="/preview/redirect">Next</a>':'')+
    (req.url==='/preview/unreviewed'?'<main><p>Unreviewed redirect text</p></main>':'')+
    (req.url==='/preview/slow-start'?'<a rel="next" href="/preview/slow">Next</a>':''));
  });
  let context;
  try {
    await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).once('error',reject));
    const origin = 'http://127.0.0.1:'+server.address().port;
    await new Promise((resolve,reject)=>secondOrigin.listen(0,'127.0.0.1',resolve).once('error',reject));
    const privateOrigin='http://127.0.0.1:'+secondOrigin.address().port;
    await fs.mkdir(downloads);
    // Test native filename selection in this disposable profile, not CDP's override.
    const profileDefaults=path.join(profile,'Default');
    await fs.mkdir(profileDefaults);
    await fs.writeFile(path.join(profileDefaults,'Preferences'),JSON.stringify({
      download:{default_directory:downloads,prompt_for_download:false},
    }),{flag:'wx'});
    context = await chromium.launchPersistentContext(profile,{
      headless:true,channel:'chromium',executablePath:process.env.CHROMIUM||undefined,
      args:['--disable-extensions-except='+extension,'--load-extension='+extension],
      ignoreDefaultArgs:['--disable-extensions'],viewport:{width:400,height:780}
    });
    const match = w=>w.url().startsWith('chrome-extension:')&&w.url().endsWith('/src/background.js');
    const worker = context.serviceWorkers().find(match)||await context.waitForEvent('serviceworker',{predicate:match,timeout:15000});
    const panel=await context.newPage();
    await panel.goto(new URL('/sidepanel.html',worker.url()).href);
    const source=await context.newPage();
    await source.goto(origin);
    const select=id=>source.evaluate(id=>{
      const node=document.getElementById(id);
      const range=document.createRange();range.selectNodeContents(node);
      const selected=window.getSelection();selected.removeAllRanges();selected.addRange(range);
    },id);
    await source.bringToFront();
    await panel.getByText('Selection fixture',{exact:true}).waitFor();
    await select('text');

    const attempted=[];
    await context.route(/^https:\/(?:\/duckduckgo\.com\/|\/en\.wikipedia\.org\/)/,route=>{
      attempted.push(route.request().url());
      return route.fulfill({status:200,contentType:'text/html',body:'<title>Offline search destination</title>'});
    });
    await context.route('https://www.google.com/**',route=>{
      attempted.push(route.request().url());
      return route.fulfill({status:200,contentType:'text/html',body:'<title>Offline reviewed search</title><link rel="icon" href="data:,">'});
    });
    const [workshop]=await Promise.all([context.waitForEvent('page'),panel.getByRole('link',{name:/Script Workshop/}).click()]);
    await workshop.waitForURL(url=>url.protocol==='chrome-extension:' && url.pathname==='/workshop.html',{timeout:6000});
    assert.ok(new URL(workshop.url()).searchParams.has('sourceTab'),'sidebar must bind the source tab');
    await workshop.getByText('Workshop performance',{exact:true}).click();
    const sampler=workshop.locator('#performance');
    const sample=sampler.getByRole('button',{name:'Measure the source tab',exact:true});
    await sampler.getByLabel('Give me time to switch to the source tab',{exact:true}).check();
    const beginVisibleSample=async()=>{
      await workshop.bringToFront();
      await sample.click();
      await sampler.getByText(/^Switch back now to sample a visible tab/u).waitFor();
      await source.bringToFront();
      await source.waitForTimeout(1350);
    };
    const cancelSample=sampler.getByRole('button',{name:'Cancel page sample',exact:true});
    const sampleState=sampler.locator('#page-sample-status');
    const comparison=sampler.getByRole('region',{name:'Previous and current sample'});
    const pinBaseline=sampler.getByRole('button',{name:'Keep a baseline',exact:true});
    assert.equal(await pinBaseline.isVisible(),false);
    // Establish that a wrong extension page is explicitly refused.
    const unauthorized=await panel.evaluate(async url=>{
      const [tab]=await chrome.tabs.query({url});
      return chrome.tabs.sendMessage(tab.id,{type:'mfgx:measurePageSample',token:crypto.randomUUID()},{frameId:0});
    },origin+'/');
    assert.deepEqual(unauthorized,{ok:false,reason:'unavailable'});
    // In a real sidebar close, its independent gallery stops fetching previews.
    await panel.goto('about:blank');
    await beginVisibleSample();
    const runLongTask=async()=>source.evaluate(async ()=>{
      await new Promise(resolve=>setTimeout(()=>{
        const stop=performance.now()+110;
        while(performance.now()<stop){}
        resolve();
      },220));
    });
    await Promise.all([(async()=>{await runLongTask();await runLongTask();})(),sampleState.getByText(/[1-9]\d* long tasks? observed.*Longest observed.*No input event of 16 ms or longer was reported.*Page-level only/).waitFor({timeout:6500})]);
    const aggregate=(await sampleState.textContent()).match(/([0-9]+) ms beyond the first 50 ms of each task during the sample/);
    assert.ok(aggregate&&Number(aggregate[1])>=110&&Number(aggregate[1])<=3000,'two real tasks should accumulate the portion above 50 ms');
    assert.equal(await comparison.isVisible(),false,'one sample is not a comparison');
    console.log('Workshop sampled task budget: reports accumulated time over 50 ms per observed task within the requested window.');
    assert.equal(visibleResources,0);
    assert.equal(privateResources,0);
    await source.evaluate(()=>fetch('/private-sample-visible?before-window').then(r=>r.text()));
    await beginVisibleSample();
    await source.evaluate(async(origin)=>{
      await new Promise(resolve=>setTimeout(resolve,220));
      await Promise.all([
        fetch('/private-sample-visible?secret=hidden').then(r=>r.text()),
        new Promise((resolve,reject)=>{
          const img=new Image();
          img.onload=resolve;img.onerror=reject;
          img.src=origin+'/sensitive-cross-resource';
        }),
      ]);
    },privateOrigin);
    await source.bringToFront();
    const shiftEvidence=await source.evaluate(async()=>{
      const entries=[];
      const observer=new PerformanceObserver(list=>entries.push(...list.getEntries()));
      observer.observe({type:'layout-shift'});
      const settle=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      try {
        await settle();
        // Move already visible content without issuing a request or changing focus.
        const spacer=document.createElement('div');
        spacer.style.height='100px';
        document.body.prepend(spacer);
        await settle();
        entries.push(...observer.takeRecords());
        return entries.filter(row=>row.value>0&&!row.hadRecentInput).length;
      }finally{observer.disconnect();}
    });
    assert.equal(shiftEvidence,1,'fixture must produce a real qualifying Chromium layout shift');
    await source.evaluate(()=>{
      window.expectedMove=new Promise((resolve,reject)=>{
        const observer=new PerformanceObserver(list=>{
          const rows=list.getEntries();
          observer.disconnect();clearTimeout(timer);
          if(rows.some(row=>row.value>0&&row.hadRecentInput))resolve();
          else reject(Error('Expected a browser-classified recent-input shift'));
        });
        const timer=setTimeout(()=>{observer.disconnect();reject(Error('Missing click-triggered shift'));},1200);
        observer.observe({type:'layout-shift'});
        document.querySelector('#text').addEventListener('click',()=>{
          document.body.firstElementChild.style.height='145px';
        },{once:true});
      });
    });
    await source.locator('#text').click();
    await source.evaluate(()=>window.expectedMove);
    await source.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>{
      document.body.style.backgroundColor='rgb(12, 26, 40)';
      const end=performance.now()+75;
      while(performance.now()<end){ /* disposable render-delay fixture */ }
      resolve();
    })));
    await sampleState.getByText(/Page-level only/).waitFor({timeout:6500});
    assert.match(await sampleState.textContent(),/1 unexpected layout shift observed/);
    assert.match(await sampleState.textContent(),/[1-9]\d* long rendering frames? observed\. Longest observed: \d+ ms/);
    assert.match(await sampleState.textContent(),/2 completed HTTP loads observed.*Browser reported [1-9][0-9]+ transfer bytes across 1 of those loads.*1 had a zero or unavailable transfer size/);
    const networkReceipt=await sampleState.textContent();
    assert.ok(Number(networkReceipt.match(/reported ([0-9]+) transfer bytes/)[1])>=2048);
    assert.doesNotMatch(networkReceipt,/127\.0\.0\.1|private-sample-visible|sensitive-cross-resource|secret/);
    assert.equal(visibleResources,2);
    assert.equal(privateResources,1);
    await comparison.getByText(/^Long tasks: [1-9]\d* → \d+$/).waitFor();
    await comparison.getByText('HTTP loads that started and finished during the sample: 0 → 2',{exact:true}).waitFor();
    await comparison.getByText(/^Unexpected layout shifts: 0 . 1$/).waitFor();
    assert.equal(await comparison.getByText('Transfer bytes for those loads',{exact:false}).count(),0);
    assert.equal(await comparison.getByText('Slowest observed input',{exact:false}).count(),0);
    assert.doesNotMatch(await comparison.textContent(),/127\.0\.0\.1|private|secret/);
    console.log('Workshop resource sample: two real loads, one visible size and one withheld, no URL exposed or requests initiated.');
    const saveComparison=comparison.getByRole('button',{name:'Save comparison as JSON',exact:true});
    const comparisonDownloads=()=>workshop.evaluate(async()=>(await chrome.downloads.search({})).map(item=>item.id));
    const beforeComparison=await comparisonDownloads();
    assert.deepEqual(beforeComparison,[],'measuring does not create a browser download');
    await workshop.evaluate(()=>{
      const api=chrome.downloads,original=api.download;
      api.download=()=>{
        api.download=original;
        return Promise.reject(Error('Disposable browser refusal'));
      };
    });
    await saveComparison.click();
    await comparison.getByText('Comparison save not confirmed. You can retry.',{exact:true}).waitFor();
    assert.deepEqual(await comparisonDownloads(),beforeComparison);
    // Use the disposable profile's configured download folder instead of
    // Playwright's GUID filename for blobs. The browser must confirm the save.
    const downloadSession=await context.newCDPSession(workshop);
    await downloadSession.send('Browser.setDownloadBehavior',{behavior:'default'});
    await saveComparison.click();
    await comparison.getByText('Comparison saved. No site or browsing details included.',{exact:true}).waitFor();
    const comparisonBytes=await fs.readFile(path.join(downloads,'mediaforge-page-comparison.json'),'utf8');
    const savedComparison=JSON.parse(comparisonBytes);
    assert.deepEqual(Object.keys(savedComparison),['format','version','scope','sampleDurationMs','visibility','metrics']);
    assert.deepEqual([savedComparison.format,savedComparison.version,savedComparison.scope,savedComparison.sampleDurationMs],
      ['mediaforge-page-comparison',1,'two-page-level-observations',3000]);
    assert.deepEqual(savedComparison.metrics.map(row=>row.metric),['taskCount','taskExcess','loads','layoutShifts','renderingFrames']);
    assert.ok(savedComparison.metrics.every(row=>Object.keys(row).join(',')==='metric,unit,previous,current'));
    assert.deepEqual(savedComparison.metrics.find(row=>row.metric==='loads'),{metric:'loads',unit:'count',previous:0,current:2});
    assert.doesNotMatch(comparisonBytes,/127\.0\.0\.1|private-sample|sensitive-cross-resource|secret|token|scopeId|origin|timestamp/);
    assert.equal(visibleResources,2);
    assert.equal(privateResources,1);
    assert.deepEqual(savedComparison.metrics.find(row=>row.metric==='layoutShifts'),{metric:'layoutShifts',unit:'count',previous:0,current:1});
    const rendering=savedComparison.metrics.find(row=>row.metric==='renderingFrames');
    assert.ok(rendering.current>=1&&rendering.unit==='count');
    console.log('Workshop rendering frames: a real slow render was counted without script details and exported as numbers only.');
    console.log('Workshop layout sample: a real unexpected layout shift appeared in the local comparison and numeric export, not claimed as CLS.');
    console.log('Workshop sample export: checked actual browser save, explicit refusal and retry, exact comparable measures, and no page identity or added requests.');
    await pinBaseline.focus();
    await workshop.keyboard.press('Space');
    assert.equal(await pinBaseline.getAttribute('aria-pressed'),'true');
    assert.equal(await comparison.isVisible(),false,'pinning clears the comparison to an earlier sample');
    await beginVisibleSample();
    assert.equal(await comparison.isVisible(),false,'a new attempt must not display obsolete comparisons');
    await source.evaluate(async()=>{
      await new Promise(resolve=>setTimeout(resolve,220));
      await Promise.all(Array.from({length:129},(_,index)=>fetch('/private-sample-visible?cap='+index).then(r=>r.text())));
    });
    await sampleState.getByText(/First 128 completed HTTP loads observed/).waitFor({timeout:6500});
    assert.equal(await comparison.getByText('HTTP loads that started and finished during the sample',{exact:false}).count(),0,'capped loads cannot look like complete measurements');
    assert.equal(visibleResources,131);
    console.log('Workshop resource sample budget: 129 completed loads reported as a bounded first 128.');
    await sample.click();
    await cancelSample.focus();
    await workshop.keyboard.press('Enter');
    await sampleState.getByText('Page sample canceled. Nothing was recorded.',{exact:true}).waitFor();
    assert.equal(await sample.evaluate(node=>node===document.activeElement),true);
    await source.evaluate(()=>{
      const button=document.createElement('button');
      button.textContent='Slow fixture interaction';
      button.addEventListener('click',event=>{
        if(!event.isTrusted)return;
        const end=performance.now()+130;
        while(performance.now()<end){}
        button.textContent='Interaction finished';
      },{once:true});
      document.body.prepend(button);
    });
    await beginVisibleSample();
    await source.bringToFront();
    await source.getByRole('button',{name:'Slow fixture interaction',exact:true}).click();
    await source.getByRole('button',{name:'Interaction finished',exact:true}).waitFor();
    await sampleState.getByText(/Slowest observed input event: [1-9]\d{2,} ms/).waitFor({timeout:6500});
    const sampleResult=await sampleState.textContent();
    await comparison.getByText('HTTP loads that started and finished during the sample: 2 → 0',{exact:true}).waitFor({timeout:1000});
    assert.equal(await pinBaseline.getAttribute('aria-pressed'),'true','a capped sample and a canceled sample did not replace the baseline');
    console.log('Workshop baseline: real keyboard pinned two observed loads across later capped and canceled samples.');
    assert.equal(sampleResult.includes('Slow fixture interaction'),false);
    assert.equal(await sampler.locator('#page-sample-target').textContent(),'Source: '+new URL(origin).host);
    const originalSource=source.url();
    const changed='The source page changed. Nothing was recorded. Reopen Workshop from the page you want to measure.';
    // A same-origin SPA navigation is not permission to sample a different page.
    await source.evaluate(()=>history.pushState({},'', '/changed-sample-route?private=local'));
    await sample.click();
    await sampleState.getByText(changed,{exact:true}).waitFor({timeout:1000});
    assert.equal(await comparison.isVisible(),false,'a new route cannot retain the comparison baseline');
    assert.equal(await pinBaseline.isVisible(),false,'a new route discards the pinned baseline');
    assert.equal(await sampler.locator('#pin-page-sample').getAttribute('aria-pressed'),'false');
    assert.doesNotMatch(await sampler.textContent(),/changed-sample-route|private=local/);
    const replacement=await context.newPage();
    await replacement.goto(workshop.url());
    await replacement.getByText('Workshop performance',{exact:true}).click();
    await replacement.getByRole('button',{name:'Measure the source tab',exact:true}).click();
    await replacement.locator('#page-sample-status').getByText(/Page-level only/).waitFor({timeout:6500});
    assert.doesNotMatch(await replacement.locator('#performance').textContent(),/changed-sample-route|private=local/);
    await replacement.close();
    await source.goto(privateOrigin+'/alternate-sample-page?secret=not-displayed');
    await source.getByText('Do not sample this origin').waitFor();
    await sample.click();
    await sampleState.getByText(changed,{exact:true}).waitFor();
    assert.doesNotMatch(await sampler.textContent(),/secret=|not-displayed/);
    await source.goto(originalSource);
    await select('text');
    await workshop.bringToFront();
    await workshop.getByText('Workshop performance',{exact:true}).click();
    console.log('Workshop source sample scope: refused same-origin SPA changes and different origins; reopening samples the new page; paths and queries stay out of the report.');
    console.log('Workshop input timing: measured a trusted slow input but no input for a standalone task; stored no event details.');
    console.log('Workshop page sample: detected a real page-level long task, refused other extension pages, canceled and retried without script attribution.');
    console.log('Workshop sample comparison: two explicit same-page observations, incomplete metrics excluded and route changes reset the private baseline.');

    await workshop.locator('#searchjumper-card').getByRole('link',{name:'Search selected text'}).click();
    const input=workshop.getByRole('textbox',{name:'Search words'});
    assert.equal(await input.inputValue(),'');
    const read=workshop.getByRole('button',{name:'Read selection from source tab'});
    await read.click();
    await workshop.getByText(/From 127\.0\.0\.1\. Nothing was sent/).waitFor();
    assert.equal(await input.inputValue(),'rÃ©sumÃ© & private # tag');
    const wiki=workshop.getByRole('link',{name:'Search Wikipedia'});
    const duck=workshop.getByRole('link',{name:'Search DuckDuckGo'});
    assert.equal(new URL(await duck.getAttribute('href')).searchParams.get('q'),'rÃ©sumÃ© & private # tag');
    assert.equal(new URL(await wiki.getAttribute('href')).searchParams.get('search'),'rÃ©sumÃ© & private # tag');
    assert.deepEqual(attempted,[],'neither reading nor preparing links should open a provider');
    assert.equal(await workshop.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await source.locator('#editable').focus();
    await select('editable');
    await read.click();
    await workshop.getByText(/^Text in form fields and editors stays on the page/).waitFor();
    assert.equal(await input.inputValue(),'rÃ©sumÃ© & private # tag');
    await source.locator('#editable').blur();
    await select('long');
    await read.click();
    await workshop.getByText(/^Select no more than 240 characters/).waitFor();
    await input.fill('edited words & #2');
    assert.deepEqual(attempted,[]);
    const [result]=await Promise.all([context.waitForEvent('page'),wiki.click()]);
    await result.waitForURL(url=>url.hostname==='en.wikipedia.org',{timeout:6000});
    const destination=new URL(result.url());
    assert.equal(destination.hostname,'en.wikipedia.org');
    assert.equal(destination.searchParams.get('search'),'edited words & #2');
    assert.equal(await result.evaluate(()=>window.opener),null);
    assert.deepEqual(attempted,[destination.href],'only the explicitly selected destination is opened');
    const chapters=workshop.locator('#chapter-export');
    await workshop.locator('#downloadallcontent-card').getByRole('link',{name:'Save selected chapters'}).click();
    const readChapter=chapters.getByRole('button',{name:'Read a chapter selection'});
    const addChapter=chapters.getByRole('button',{name:'Add chapter to draft'});
    const discardChapter=chapters.getByRole('button',{name:'Discard chapter preview',exact:true});
    const downloadChapters=chapters.getByRole('button',{name:'Download chapters as text'});
    const title=chapters.getByRole('textbox',{name:'Chapter title'});
    const text=chapters.getByRole('textbox',{name:'Reviewed chapter text'});
    await select('chapter-one');
    const sourceId=Number(new URL(workshop.url()).searchParams.get('sourceTab'));
    await panel.goto(new URL('/sidepanel.html',worker.url()).href);
    assert.deepEqual(await panel.evaluate(id=>chrome.tabs.sendMessage(id,{type:'mfgx:reviewedChapterSelection'},{frameId:0}),sourceId),
      {ok:false,reason:'unavailable'});
    await readChapter.click();
    await chapters.getByText(/Review the selected text from 127\.0\.0\.1/).waitFor();
    assert.equal(await text.inputValue(),'Opening line & moon.\n\nSecond paragraph.');
    assert.equal(await downloadChapters.isEnabled(),false);
    await title.fill('First chapter');
    await source.evaluate(()=>getSelection().removeAllRanges());
    await readChapter.press('Enter');
    await chapters.getByText('Add or discard this chapter preview before reading another passage.',{exact:true}).waitFor({timeout:5000});
    assert.equal(await title.inputValue(),'First chapter');
    assert.equal(await text.inputValue(),'Opening line & moon.\n\nSecond paragraph.');
    assert.equal(await chapters.locator('#chapter-rows > li').count(),0);
    await addChapter.click();
    await chapters.getByText('First chapter',{exact:true}).waitFor();
    await source.locator('#editable').focus();
    await select('editable');
    await readChapter.click();
    await chapters.getByText('Text in editors stays on the page.',{exact:true}).waitFor();
    await source.locator('#editable').blur();
    await select('chapter-long');
    await readChapter.click();
    await chapters.getByText('This selection is too large. Select a smaller passage.',{exact:true}).waitFor();
    await source.goto(origin+'/next');
    await select('chapter-two');
    await readChapter.click();
    await text.waitFor();
    await title.fill('Second chapter');
    await addChapter.click();
    await chapters.getByText('Second chapter',{exact:true}).waitFor();
    await readChapter.click();
    await addChapter.click();
    await chapters.getByText('This exact passage is already in the draft.',{exact:true}).waitFor();
    await discardChapter.press('Enter');
    await chapters.getByText('Preview discarded. Your draft is unchanged.',{exact:true}).waitFor();
    assert.equal(await text.isVisible(),false);
    assert.equal(await chapters.locator('#chapter-rows > li').count(),2);
    await chapters.getByRole('button',{name:'Move up chapter 2',exact:true}).click();
    await downloadSession.send('Browser.setDownloadBehavior',{behavior:'deny'});
    await downloadChapters.click();
    await chapters.getByText(/Chapter text save not confirmed.*draft remains/).waitFor();
    assert.deepEqual(await fs.readdir(downloads),['mediaforge-page-comparison.json']);
    await downloadSession.send('Browser.setDownloadBehavior',{behavior:'default'});
    assert.equal(await chapters.locator('#chapter-rows > li').count(),2,'a failed save preserves the draft');
    await downloadChapters.click();
    await chapters.getByText('Chapter text saved. The draft remains in this tab.',{exact:true}).waitFor();
    console.log('Workshop chapter save: explicit failure preserves the draft and retry waits for a complete browser receipt.');
    assert.equal(await fs.readFile(path.join(downloads,'mediaforge-chapters.txt'),'utf8'),
      '1. Second chapter\n\nFinal page.\nHeading two.\n<img src=https://example.invalid/not-loaded><script>never()</script>\n\n---\n\n2. First chapter\n\nOpening line & moon.\n\nSecond paragraph.\n');

    const downloadReader=chapters.getByRole('button',{name:'Download offline reader'});
    await downloadReader.click();
    await chapters.getByText('Offline reader saved. The draft remains in this tab.',{exact:true}).waitFor();
    const savedReader=path.join(downloads,'mediaforge-chapters.html');
    assert.deepEqual((await fs.readdir(downloads)).sort(),['mediaforge-chapters.html','mediaforge-chapters.txt','mediaforge-page-comparison.json']);
    const reader=await context.newPage(), readerRequests=[];
    reader.on('request',req=>{if(/^https?:/i.test(req.url()))readerRequests.push(req.url());});
    await reader.goto(pathToFileURL(savedReader).href);
    await reader.getByRole('heading',{name:'Chapter collection'}).waitFor();
    assert.deepEqual(await reader.locator('article h2').allTextContents(),['Second chapter','First chapter']);
    assert.deepEqual(await reader.locator('article pre').allTextContents(),[
      'Final page.\nHeading two.\n<img src=https://example.invalid/not-loaded><script>never()</script>',
      'Opening line & moon.\n\nSecond paragraph.'
    ]);
    assert.equal(await reader.locator('img,script,iframe,form').count(),0);
    assert.ok((await reader.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')).includes("default-src 'none'"));
    await reader.getByRole('navigation',{name:'Contents'}).getByRole('link',{name:'First chapter'}).focus();
    await reader.keyboard.press('Enter');
    await reader.waitForURL(url=>url.hash==='#chapter-2');
    await reader.locator('article').nth(1).getByRole('link',{name:'Back to contents'}).click();
    await reader.waitForURL(url=>url.hash==='#contents');
    assert.equal(await reader.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    assert.deepEqual(readerRequests,[],'opening an offline reader must not fetch anything');
    await reader.close();
    console.log('Workshop offline reader: verified saved file, exact reviewed text, ordered internal keyboard links, and no executable content or network.');
    const downloadEpub=chapters.getByRole('button',{name:'Download offline EPUB'});
    await downloadEpub.click();
    await chapters.getByText('Offline EPUB saved. The draft remains in this tab.',{exact:true}).waitFor();
    const epubPath=path.join(downloads,'mediaforge-chapters.epub');
    const epub=await fs.readFile(epubPath);
    const entries=new Map();
    let offset=0;
    while(offset+30<epub.length&&epub.readUInt32LE(offset)===0x04034b50){
      assert.equal(epub.readUInt16LE(offset+8),0);
      assert.equal(epub.readUInt16LE(offset+28),0);
      const nameEnd=offset+30+epub.readUInt16LE(offset+26);
      const end=nameEnd+epub.readUInt32LE(offset+18);
      assert.ok(end<=epub.length);
      entries.set(epub.toString('utf8',offset+30,nameEnd),epub.toString('utf8',nameEnd,end));
      offset=end;
    }
    assert.deepEqual([...entries.keys()],['mimetype','META-INF/container.xml',
      'EPUB/chapter-1.xhtml','EPUB/chapter-2.xhtml','EPUB/nav.xhtml','EPUB/book.opf']);
    assert.equal(entries.get('mimetype'),'application/epub+zip');
    assert.match(entries.get('META-INF/container.xml'),/full-path="EPUB\/book.opf"/);
    assert.match(entries.get('EPUB/book.opf'),/<spine><itemref idref="chapter-1"\/><itemref idref="chapter-2"\/><\/spine>/);
    assert.match(entries.get('EPUB/nav.xhtml'),/chapter-1\.xhtml" dir="auto">Second chapter.*chapter-2\.xhtml" dir="auto">First chapter/);
    assert.ok(entries.get('EPUB/chapter-1.xhtml').includes(
      '<pre dir="auto">Final page.\nHeading two.\n&lt;img src=https://example.invalid/not-loaded&gt;&lt;script&gt;never()&lt;/script&gt;</pre>'));
    assert.ok(entries.get('EPUB/chapter-2.xhtml').includes('<pre dir="auto">Opening line &amp; moon.\n\nSecond paragraph.</pre>'));
    assert.doesNotMatch(entries.get('EPUB/chapter-1.xhtml'),/<script|<img/);
    if(process.env.MFGX_EPUB_PROOF_FILE)await fs.copyFile(epubPath,process.env.MFGX_EPUB_PROOF_FILE);
    console.log('Workshop EPUB: browser saved the reordered chapters as an inert EPUB with exact text and navigable contents.');
    await chapters.getByText('Save or reopen a chapter project',{exact:true}).click();
    await chapters.getByRole('button',{name:'Save chapter project',exact:true}).click();
    await chapters.getByText('Chapter project saved. The draft remains in this tab.',{exact:true}).waitFor();
    const exportedProject=JSON.parse(await fs.readFile(path.join(downloads,'mediaforge-chapter-project.json'),'utf8'));
    assert.deepEqual(exportedProject.chapters.map(row=>row.name),['Second chapter','First chapter']);
    assert.deepEqual(exportedProject.chapters.map(row=>row.host),['127.0.0.1','127.0.0.1']);
    const file=chapters.getByLabel('Choose a chapter project file',{exact:true});
    await file.setInputFiles({name:'invalid.json',mimeType:'application/json',buffer:Buffer.from('not a valid project')});
    await chapters.getByText('The chapter project is not valid UTF-8 JSON. Nothing was added.',{exact:true}).waitFor();
    assert.equal(await chapters.locator('#chapter-rows > li').count(),2);
    const newChapter={name:'Imported third chapter',host:'offline.invalid',text:'Offline only <img src=https://never-load.invalid/.>.'};
    const project=Buffer.from(JSON.stringify({...exportedProject,chapters:[exportedProject.chapters[0],newChapter]}));
    await file.setInputFiles({name:'project.json',mimeType:'application/json',buffer:project});
    await chapters.getByText('2 chapters ready to review. Nothing was added.',{exact:true}).waitFor();
    assert.equal(await chapters.locator('#chapter-rows > li').count(),2);
    const review=chapters.locator('#chapter-project-rows');
    await review.getByText('Imported third chapter',{exact:true}).click();
    assert.equal(await review.locator('pre').textContent(),newChapter.text);
    assert.equal(await review.locator('img, script').count(),0);
    await chapters.getByRole('button',{name:'Discard project review',exact:true}).click();
    assert.equal(await chapters.locator('#chapter-rows > li').count(),2);
    await file.setInputFiles({name:'project.json',mimeType:'application/json',buffer:project});
    await chapters.getByRole('button',{name:'Add reviewed chapters',exact:true}).click();
    await chapters.getByText('1 added, 1 exact duplicates skipped. Existing chapters stayed in order.',{exact:true}).waitFor();
    assert.deepEqual(await chapters.locator('#chapter-rows > li > strong').allTextContents(),[
      'Second chapter','First chapter','Imported third chapter']);
    await chapters.getByRole('button',{name:'Remove chapter 3',exact:true}).click();
    assert.equal(await chapters.locator('#chapter-rows > li').count(),2);
    console.log('Workshop chapter project: saved exact order, refused invalid input, previewed inert text, and merged only after confirmation.');
    await chapters.getByRole('button',{name:'Remove chapter 2',exact:true}).click();
    await chapters.getByText('Chapter removed from this draft.',{exact:true}).waitFor();
    assert.equal(await chapters.locator('ol li').count(),1);
    assert.equal(attempted.length,1,'chapter work cannot contact a provider');
    console.log('Workshop selected chapters: reviewed text, exact ordered local download, no implicit requests, editors and other extension pages refused.');
    const article=chapters.getByRole('button',{name:'Read the main article',exact:true});
    await source.goto(origin+'/article');
    await article.click();
    await chapters.getByText(/Review the article from 127/).waitFor();
    assert.equal(await text.inputValue(),'The heading\n\nIntro link.\n\nFirst line\nSecond line.\n\nline one\n  line two');
    assert.equal(await chapters.locator('ol li').count(),1);
    await title.fill('Article chapter');
    await addChapter.click();
    await chapters.getByText('Article chapter',{exact:true}).waitFor();
    await source.goto(origin+'/article/ambiguous');
    await article.click();
    await chapters.getByText('More than one article is visible. Select the passage you want instead.',{exact:true}).waitFor();
    assert.equal(await chapters.locator('ol li').count(),2);
    assert.equal(await text.isVisible(),false);
    await source.goto(origin+'/no-article');
    await article.click();
    await chapters.getByText('No readable main article was found. Select the passage you want instead.',{exact:true}).waitFor();
    assert.equal(attempted.length,1,'article reading cannot contact other sites');
    console.log('Workshop article draft: one visible semantic article, exact reviewed structure, no hidden/editor/navigation text, ambiguity refused.');
    await source.goto(origin+'/landmark');
    await article.click();
    await chapters.getByText(/Review the article from 127/).waitFor();
    assert.equal(await text.inputValue(),'Documentation body\n\nKeep the manual.');
    assert.equal(await chapters.locator('ol li').count(),2,'reading does not silently add a chapter');
    await source.goto(origin+'/landmark/ambiguous');
    await article.click();
    await chapters.getByText('Add or discard this chapter preview before reading another passage.',{exact:true}).waitFor();
    assert.equal(await text.inputValue(),'Documentation body\n\nKeep the manual.');
    await discardChapter.press('Enter');
    await article.click();
    await chapters.getByText('More than one main reading area is visible. Select the passage you want instead.',{exact:true}).waitFor();
    assert.equal(await text.isVisible(),false);
    console.log('Workshop semantic docs reader: sole main landmark read; hidden, editor and navigation text excluded; multiple main areas refused.');
    console.log('Workshop chapter review: pending title and text survive a second read; keyboard discard leaves the ordered draft unchanged.');
    await chapters.getByText('Review the site’s next-page link',{exact:true}).click();
    const findNext=chapters.getByRole('button',{name:'Find the next-page link',exact:true});
    const openNext=chapters.getByRole('button',{name:'Open reviewed next page',exact:true});
    await source.goto(origin+'/sequence/ambiguous');
    await findNext.click();
    await chapters.getByText('This page declares more than one next destination. Nothing was opened.',{exact:true}).waitFor();
    await source.goto(origin+'/sequence/cross');
    await findNext.click();
    await chapters.getByText('This next link is not an exact, same-site browser destination.',{exact:true}).waitFor();
    assert.equal(attempted.length,1,'a cross-origin next destination is not loaded');
    const start=origin+'/sequence?page=1';
    await source.goto(start);
    await findNext.click();
    await chapters.getByText(origin+'/sequence?page=2',{exact:true}).waitFor();
    assert.equal(source.url(),start,'a preview is not navigation');
    await chapters.getByRole('button',{name:'Cancel next-page review',exact:true}).click();
    assert.equal(await openNext.isVisible(),false);
    await findNext.click();
    await openNext.waitFor();
    await source.locator('a[rel=next]').evaluate(a=>a.setAttribute('href','/sequence?page=3'));
    await openNext.click();
    await chapters.getByText('The page or next link changed. Check it again before opening.',{exact:true}).waitFor();
    assert.equal(source.url(),start);
    await findNext.click();
    await chapters.getByText(origin+'/sequence?page=3',{exact:true}).waitFor();
    await Promise.all([source.waitForURL(origin+'/sequence?page=3'),openNext.click()]);
    assert.equal(attempted.length,1,'only reviewed local navigation was opened');
    assert.equal(await chapters.locator('ol li').count(),2,'existing chapter text remains available');
    console.log('Workshop next-page navigation: exact same-origin declaration reviewed and rechecked; changed, cross-origin and ambiguous links refused.');
    await chapters.getByText('Choose a link by ID or class',{exact:true}).click();
    const nextSelector=chapters.getByLabel('Next link selector',{exact:true});
    await source.goto(origin+'/manual/start');
    assert.deepEqual(manualPages,['/manual/start']);
    await findNext.click();
    await chapters.getByText('This page has no declared next link.',{exact:true}).waitFor();
    await nextSelector.fill('a[href]');
    await findNext.click();
    await chapters.getByText('Use one simple link ID or class, like #next or a.chapter-next.',{exact:true}).waitFor();
    await nextSelector.fill('#missing');
    await findNext.click();
    await chapters.getByText('No visible link matched this selector.',{exact:true}).waitFor();
    await nextSelector.fill('a.chapter-next');
    await findNext.click();
    await chapters.getByText(origin+'/manual/two',{exact:true}).waitFor();
    assert.deepEqual(manualPages,['/manual/start'],'reviewing a local selector must not fetch its target');
    await nextSelector.fill('.chapter-next');
    assert.equal(await openNext.isVisible(),false,'editing the selector invalidates confirmation');
    await findNext.click();
    await openNext.waitFor();
    await source.getByText('Next manual chapter',{exact:true}).evaluate(node=>node.setAttribute('href','/manual/three'));
    await openNext.click();
    await chapters.getByText('The page or next link changed. Check it again before opening.',{exact:true}).waitFor();
    assert.deepEqual(manualPages,['/manual/start']);
    await source.getByText('Next manual chapter',{exact:true}).evaluate(node=>{
      const duplicate=node.cloneNode(true);duplicate.id='duplicate';duplicate.href=node.href;
      duplicate.textContent='Next manual chapter again';node.after(duplicate);
    });
    await findNext.click();
    await chapters.getByText(origin+'/manual/three',{exact:true}).waitFor();
    assert.deepEqual(manualPages,['/manual/start'],'equivalent repeated links can be reviewed without a fetch');
    await source.locator('#duplicate').evaluate(node=>node.setAttribute('href','/manual/two'));
    await openNext.click();
    await chapters.getByText('The page or next link changed. Check it again before opening.',{exact:true}).waitFor();
    await findNext.click();
    await chapters.getByText('Visible links match this selector but lead to different addresses. Nothing was opened.',{exact:true}).waitFor();
    assert.deepEqual(manualPages,['/manual/start']);
    await source.locator('#duplicate').evaluate(node=>node.setAttribute('href','/manual/three'));
    await findNext.click();
    await chapters.getByText(origin+'/manual/three',{exact:true}).waitFor();
    await Promise.all([source.waitForURL(origin+'/manual/three'),openNext.click()]);
    assert.deepEqual(manualPages,['/manual/start','/manual/three']);
    console.log('Workshop custom next link: repeated visible anchors with the same destination navigate once; divergent, changed, and unsupported links never open.');
    await workshop.getByText('Review a Pagetual rule collection',{exact:true}).click();
    const ruleInput=workshop.getByLabel('Rule collection JSON',{exact:true});
    const example=origin+'/manual/start';
    const safeRule={name:'Reviewable example',url:'never compiled (',example,nextLink:'a.chapter-next',pageElement:'not used'};
    const ruleFile=rules=>({name:'local-rules.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(rules))});
    await ruleInput.setInputFiles(ruleFile([safeRule,{...safeRule,name:'Untrusted hook',nextLinkByJs:'not executed'}]));
    await workshop.getByRole('button',{name:'Review rules',exact:true}).click();
    const stage=workshop.getByRole('button',{name:'Use example selector for Reviewable example',exact:true});
    await stage.click();
    assert.deepEqual(manualPages,['/manual/start','/manual/three'],'staging cannot navigate or fetch the example');
    assert.equal(await workshop.getByRole('button',{name:'Use example selector for Untrusted hook',exact:true}).count(),0);
    await findNext.click();
    await chapters.getByText('The source tab is not on the exact example page. Nothing was opened.',{exact:true}).waitFor();
    assert.equal(await openNext.isVisible(),false);
    await source.goto(example);
    await findNext.click();
    await chapters.getByText(origin+'/manual/two',{exact:true}).waitFor();
    assert.equal(source.url(),example);
    assert.deepEqual(manualPages,['/manual/start','/manual/three','/manual/start']);
    await ruleInput.setInputFiles(ruleFile([]));
    assert.equal(await openNext.isVisible(),false,'changing the imported file invalidates the staged rule');
    assert.equal(await nextSelector.inputValue(),'');
    const duplicate=JSON.stringify(safeRule).replace(/}$/,',"nextLink":"#hidden-overwrite"}');
    await ruleInput.setInputFiles({name:'ambiguous-rules.json',mimeType:'application/json',buffer:Buffer.from('['+duplicate+']')});
    await workshop.getByRole('button',{name:'Review rules',exact:true}).click();
    await workshop.getByText('This file repeats a JSON field. No rule was staged.',{exact:true}).waitFor();
    assert.equal(await stage.count(),0);
    assert.equal(await openNext.isVisible(),false);
    console.log('Workshop Pagetual example: local inert selector scoped to exact page, no prefetch or hook execution, changing files clears the review.');
    if(process.env.MFGX_NEXT_SELECTOR_LIVE==='1'){
      const intro='https://doc.rust-lang.org/book/ch01-00-getting-started.html';
      const lesson='https://doc.rust-lang.org/book/ch01-01-installation.html';
      await source.goto(intro,{waitUntil:'load',timeout:20000});
      assert.equal(source.url(),intro);
      await nextSelector.fill('a.next');
      await findNext.click();
      await chapters.getByText(lesson,{exact:true}).waitFor();
      assert.equal(source.url(),intro);
      await Promise.all([source.waitForURL(lesson,{waitUntil:'domcontentloaded'}),openNext.click()]);
      console.log('Workshop custom next live: selected and opened the single visible Rust Book chapter link only after confirmation.');
    }
    await nextSelector.fill('');
    const openPreview=chapters.getByRole('button',{name:'Open and preview the next article',exact:true});
    const stopPreview=chapters.getByRole('button',{name:'Stop waiting for the article',exact:true});
    await source.goto(origin+'/preview/start');
    await findNext.click();
    await chapters.getByText(origin+'/preview/article',{exact:true}).waitFor();
    assert.deepEqual(previews,['/preview/start'],'finding the link must not send a request to it');
    await openPreview.click();
    await chapters.getByText('Next article ready to review. Nothing was added.',{exact:true}).waitFor();
    assert.equal(source.url(),origin+'/preview/article');
    assert.equal(await text.inputValue(),'Next article\n\nOnly this reviewed page.');
    assert.equal(await chapters.locator('ol li').count(),2,'review does not add a chapter');
    await chapters.getByRole('button',{name:'Add chapter to draft',exact:true}).click();
    assert.equal(await chapters.locator('ol li').count(),3);
    await source.goto(origin+'/preview/redirect-start');
    await findNext.click();
    await openPreview.click();
    await chapters.getByText('The site opened a different address. No article was captured.',{exact:true}).waitFor();
    assert.equal(source.url(),origin+'/preview/unreviewed');
    assert.equal(await text.isVisible(),false);
    await source.goto(origin+'/preview/slow-start');
    await findNext.click();
    await openPreview.click();
    await stopPreview.click();
    await chapters.getByText('Stopped waiting for the article. The page may still open; your draft is unchanged.',{exact:true}).waitFor();
    await source.waitForURL(origin+'/preview/slow',{waitUntil:'load'});
    assert.equal(await text.isVisible(),false);
    assert.equal(await chapters.locator('ol li').count(),3);
    assert.deepEqual(previews,['/preview/start','/preview/article','/preview/redirect-start','/preview/redirect','/preview/unreviewed','/preview/slow-start','/preview/slow']);
    console.log('Workshop next article: explicit navigation previewed the exact page without prefetch or automatic save; redirect and cancellation captured nothing.');
    if(process.env.MFGX_NEXT_LIVE==='1'){
      const lesson='https://docs.python.org/3/tutorial/introduction.html',
        expected='https://docs.python.org/3/tutorial/controlflow.html';
      await source.goto(lesson,{waitUntil:'domcontentloaded'});
      assert.equal(source.url(),lesson,'do not accept a different source unexpectedly');
      await findNext.click();
      await chapters.getByText(expected,{exact:true}).waitFor();
      assert.equal(source.url(),lesson);
      await Promise.all([source.waitForURL(expected,{waitUntil:'domcontentloaded'}),openNext.click()]);
      console.log('Workshop real next-page check: official Python tutorial declaration matched and opened only after review.');
    }
    if(process.env.MFGX_NEXT_PREVIEW_LIVE==='1'){
      const lesson='https://docs.python.org/3/tutorial/venv.html',
        expected='https://docs.python.org/3/tutorial/whatnow.html';
      await source.goto(lesson,{waitUntil:'load',timeout:20000});
      assert.equal(source.url(),lesson);
      await findNext.click();
      await chapters.getByText(expected,{exact:true}).waitFor();
      assert.equal(source.url(),lesson);
      await openPreview.click();
      await chapters.getByText('Next article ready to review. Nothing was added.',{exact:true}).waitFor({timeout:14000}).catch(async error=>{
        console.error('Next article live check:',source.url(),await chapters.locator('#chapter-next-status').textContent(),
          await chapters.locator('#chapter-status').textContent());
        throw error;
      });
      assert.equal(source.url(),expected);
      assert.match(await text.inputValue(),/What Now\?/);
      assert.equal(await chapters.locator('ol li').count(),3,'live article preview did not add a chapter');
      console.log('Workshop live next article: followed the reviewed Python tutorial link and previewed the official destination without adding it.');
    }
    await source.close();
    await read.click();
    await workshop.getByText(/^The source tab is unavailable/).waitFor();
    assert.equal(await input.inputValue(),'edited words & #2');
    await workshop.getByText('Preview a SearchJumper collection',{exact:true}).click();
    const imported=[{type:'Collection',sites:[
      {name:'Google known route',url:'https://www.google.com/search?q=%s'},
      {name:'Different route',url:'https://www.google.com/other?q=%s'},
      {name:'Hidden additional data',url:'https://www.google.com/search?q=%s&token=fixture-secret'},
      {name:'Unknown host',url:'https://unknown.invalid/search?q=%s'},
    ]}];
    await workshop.getByLabel('Search preset JSON').setInputFiles({name:'search.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(imported))});
    await workshop.getByRole('button',{name:'Preview collection'}).click();
    const choose=workshop.getByRole('button',{name:'Review search on www.google.com'});
    await choose.waitFor();
    assert.equal(await choose.count(),1);
    assert.equal(attempted.length,1);
    assert.equal(await workshop.getByRole('button',{name:'Send search words'}).count(),0);
    const privateText='r\u00e9sum\u00e9 + & % #360';
    await input.fill(privateText);
    await choose.click();
    await workshop.getByText(/www\.google\.com\/search\?/).waitFor();
    assert.match(await workshop.locator('#preset-destination').textContent(),/\+ & % #360/);
    assert.equal(attempted.length,1,'reviewing the imported provider must not open it');
    await input.fill(privateText+' edited');
    const send=workshop.getByRole('button',{name:'Send search words'});
    assert.equal(await send.count(),0,'word changes must discard the reviewed search');
    await choose.click();
    await workshop.getByRole('button',{name:'Cancel search'}).click();
    assert.equal(attempted.length,1);
    await choose.click();
    const [importResult]=await Promise.all([context.waitForEvent('page'),send.click()]);
    await importResult.waitForURL(url=>url.hostname==='www.google.com',{timeout:6000});
    const importUrl=new URL(importResult.url());
    assert.deepEqual([...importUrl.searchParams],[['q',privateText+' edited']]);
    assert.equal(await importResult.evaluate(()=>window.opener),null);
    assert.deepEqual(attempted,[destination.href,importUrl.href]);
    console.log('Workshop imported search: recognized preset only, explicit review, invalidation on edits, and one unchanged query value.');
    console.log('Workshop selection search: explicit read, field/length limits, edited query handoff to one chosen provider, and no automatic requests.');
  } finally {
    await context?.close();
    secondOrigin.closeAllConnections();
    await new Promise(resolve=>secondOrigin.close(resolve));
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    assert.equal(path.dirname(await fs.realpath(profile)),parent);
    await fs.rm(profile,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
