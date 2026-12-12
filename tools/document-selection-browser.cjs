'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs/promises'), path=require('node:path'), os=require('node:os');
const {chromium}=require('playwright');
const location='https://fixtures.example.test/gallery';
const pixel='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const photo=(name,label,wrapper='main')=>'<'+wrapper+'><a href="/'+name+'.png"><img width="350" height="240" src="'+pixel+'" alt="'+label+'"></a></'+wrapper+'>';

(async()=>{
  const parent=path.resolve(process.env.MFGX_TEMP_ROOT||os.tmpdir());
  const work=await fs.mkdtemp(path.join(parent,'mfgx-document-selection-'));
  const ext=process.env.MFGX_EXTENSION_DIR||path.resolve(__dirname,'..');
  let context;
  try{
    context=await chromium.launchPersistentContext(path.join(work,'profile'),{
      channel:'chromium',headless:true,executablePath:process.env.CHROMIUM||undefined,
      ignoreDefaultArgs:['--disable-extensions'],
      args:['--disable-extensions-except='+ext,'--load-extension='+ext],
    });
    await context.route('https://fixtures.example.test/**',r=>r.abort());
    const workerFilter=w=>w.url().endsWith('/src/background.js');
    const worker=context.serviceWorkers().find(workerFilter)||await context.waitForEvent('serviceworker',{predicate:workerFilter,timeout:12000});
    const first=await context.newPage(), second=await context.newPage();
    let reloaded=false;
    await first.route(location,r=>r.fulfill({contentType:'text/html',body:'<title>First gallery</title>'+
      photo('shared-source','First document ')+(reloaded?photo('reload-only','Reloaded document'):photo('first-only','First only','section'))}));
    await second.route(location,r=>r.fulfill({contentType:'text/html',body:'<title>Second gallery</title>'+
      photo('shared-source','Second document')+photo('second-only','Second only','section')}));
    await first.goto(location);await second.goto(location);
    const panel=await context.newPage();
    await panel.goto(worker.url().split('/').slice(0,3).join('/')+'/sidepanel.html');
    await first.bringToFront();
    const card=name=>panel.locator('.media-card').filter({hasText:name+'.png'});
    const check=name=>card(name).locator('input[data-select]');
    const awaitSelected=async(input,want)=>{
      await input.waitFor({state:'attached'});
      await panel.waitForFunction(({id,want})=>[...document.querySelectorAll('input[data-select]')]
        .some(el=>el.dataset.select===id&&el.checked===want),{id:await input.getAttribute('data-select'),want});
    };
    await panel.locator('[data-quick=all]').click();
    await card('first-only').waitFor();
    await awaitSelected(check('shared-source'),true);
    await card('first-only').locator('label.card-check').click();
    await awaitSelected(check('first-only'),false);
    await panel.locator('#refresh').click();
    await panel.getByText(/deep scan complete/).waitFor();
    await card('first-only').waitFor();
    await awaitSelected(check('first-only'),false);
    await panel.locator('#clearSelection').click();
    await first.evaluate(html=>document.body.insertAdjacentHTML('beforeend',html),photo('late-photo','Late arrival','section'));
    await panel.locator('#refresh').click();
    await card('late-photo').waitFor();
    await awaitSelected(check('late-photo'),false);
    await card('shared-source').locator('label.card-check').click();
    await awaitSelected(check('shared-source'),true);
    // Keep the second viewer on exactly the same URL, and use the same
    // media URL with a different selection state in that distinct document.
    await card('shared-source').locator('label.card-check').click();
    await second.bringToFront();
    await card('second-only').waitFor();
    assert.equal(await card('first-only').count(),0);
    await awaitSelected(check('shared-source'),true);
    await first.bringToFront();
    await card('first-only').waitFor();
    await card('shared-source').locator('label.card-check').click();
    reloaded=true;
    await first.reload();
    await card('reload-only').waitFor();
    assert.equal(await card('first-only').count(),0);
    await awaitSelected(check('shared-source'),true);
    console.log(JSON.stringify({manualReviewSurvivedRescan:true,clearAllSurvivesNewDiscovery:true,sameUrlTabsIsolated:true,sameUrlReloadResets:true}));
  }finally{
    await context?.close();
    assert.equal(path.dirname(await fs.realpath(work)),await fs.realpath(parent));
    await fs.rm(work,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
