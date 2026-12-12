'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),http=require('node:http'),path=require('node:path'),os=require('node:os');
const {chromium}=require('playwright');

(async()=>{
  const parent=path.resolve(process.env.MFGX_TEMP_ROOT||os.tmpdir());
  const work=await fs.mkdtemp(path.join(parent,'mfgx-gallery-action-'));
  const extension=process.env.MFGX_EXTENSION_DIR||path.resolve(__dirname,'..');
  const asset=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="220" height="130"><rect fill="steelblue" width="220" height="130"/></svg>');
  let head=0;
  const server=http.createServer((req,res)=>{
    if(req.url==='/watch')return res.writeHead(200,{'Content-Type':'text/html'}).end('<title>Gallery action fixture</title><main><img src="/media.svg" width="220" height="130" alt="Genuine image"></main>');
    if(req.url==='/media.svg'){
      res.writeHead(200,{'Content-Type':'image/svg+xml','Content-Length':asset.length,'Cache-Control':'no-store'});
      if(req.method==='HEAD'){head++;return res.end();}
      return res.end(asset);
    }
    return res.writeHead(404).end();
  });
  let context;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    context=await chromium.launchPersistentContext(path.join(work,'profile'),{
      channel:'chromium',headless:true,executablePath:process.env.CHROMIUM||undefined,
      ignoreDefaultArgs:['--disable-extensions'],acceptDownloads:true,downloadsPath:path.join(work,'downloads'),
      args:['--disable-extensions-except='+extension,'--load-extension='+extension],
    });
    const matches=worker=>new URL(worker.url()).protocol==='chrome-extension:'&&new URL(worker.url()).pathname==='/src/background.js';
    const worker=context.serviceWorkers().find(matches)||await context.waitForEvent('serviceworker',{predicate:matches,timeout:18000});
    const ext=new URL(worker.url());
    const source=await context.newPage();
    await source.goto(origin+'/watch');
    await worker.evaluate(()=>chrome.storage.local.set({autoProbeSizes:false}));
    const panel=await context.newPage();
    await panel.goto('chrome-extension://'+ext.hostname+'/sidepanel.html');
    await source.bringToFront();
    await panel.waitForFunction(()=>document.querySelector('#pageMeta')?.textContent.includes('deep scan complete'));
    await panel.locator('[data-quick=all]').click();
    const control=panel.locator('.media-card').filter({hasText:'/media.svg'}).getByRole('button',{name:'Download',exact:true});
    await control.waitFor({timeout:12000});
    await panel.waitForFunction(()=>document.querySelector('#pageMeta')?.textContent.includes('deep scan complete'));
    await control.focus();
    await control.evaluate(node=>{window.galleryHeldAction=node;});
    const tier=await panel.evaluate(()=>{
      const actual=document.querySelector('.media-card .meta-chip.size');
      if(!actual)return false;
      // Exercise the real probe/prepare/render pipeline with one new observation.
      records[0].sizeBytes=321;
      prepareRecord(records[0]);
      requestRender();
      return true;
    });
    assert.equal(tier,true);
    await panel.waitForFunction(()=>[...document.querySelectorAll('.media-card .meta-chip.size')].some(chip=>chip.textContent==='321 B'));
    assert.equal(await control.evaluate(node=>node===window.galleryHeldAction&&node===document.activeElement),true,
      'metadata refresh must preserve the mounted Download button and keyboard focus');
    const commonsPolicy=await panel.evaluate(()=>{
      const rec={type:'photo',provider:'wikimedia-commons',original:true,
        url:'https://upload.wikimedia.org/wikipedia/commons/6/6f/fish.jpg'};
      const thumb='https://thumb.wikimedia.org/wikipedia/commons/thumb/6/6f/fish.jpg/960px-fish.jpg';
      return [thumbUrl(rec),thumbUrl({...rec,thumb}),needsImageDimensions(rec)];
    });
    assert.deepEqual(commonsPolicy,['','https://thumb.wikimedia.org/wikipedia/commons/thumb/6/6f/fish.jpg/960px-fish.jpg',false]);
    await panel.evaluate(async()=>{records[0].sizeBytes=0; await probeAllMetadata(records,++probeGeneration);});
    await panel.waitForFunction(()=>[...document.querySelectorAll('.media-card .meta-chip.size')].some(chip=>chip.textContent!=='Size ?'&&chip.textContent!=='321 B'));
    assert.ok(head>0);
    assert.equal(await control.evaluate(node=>node===window.galleryHeldAction&&node===document.activeElement),true,
      'new real metadata must update labels without replacing the action');
    await panel.keyboard.press('Enter');
    let row;
    const deadline=Date.now()+12000;
    do{
      [row]=await worker.evaluate(url=>chrome.downloads.search({url,state:'complete'}),origin+'/media.svg');
      if(row)break;
      await new Promise(resolve=>setTimeout(resolve,50));
    }while(Date.now()<deadline);
    assert.ok(row,'keyboard action must still save the chosen media');
    assert.deepEqual(await fs.readFile(row.filename),asset);
    console.log(JSON.stringify({preservedAction:true,keyboardFocus:true,metadataRefreshed:true,exactBytes:true}));
    const saveJson=panel.getByRole('button',{name:'JSON',exact:true});
    const receipt=panel.locator('#manifestExportStatus');
    const cdp=await context.newCDPSession(panel);
    await cdp.send('Browser.setDownloadBehavior',{behavior:'deny'});
    await saveJson.click();
    await receipt.getByText(/JSON (?:save not confirmed|export canceled)/).waitFor();
    assert.notEqual(await panel.locator('#statusPill').textContent(),'JSON EXPORTED');
    const outputDir=path.join(work,'manifest-originals');
    await fs.mkdir(outputDir);
    await cdp.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:outputDir});
    await saveJson.click();
    await receipt.getByText('Selected media JSON saved.',{exact:true}).waitFor();
    const files=await fs.readdir(outputDir,{recursive:true,withFileTypes:true});
    const outputs=files.filter(entry=>entry.isFile());
    assert.equal(outputs.length,1);
    const json=await fs.readFile(path.join(outputs[0].parentPath,outputs[0].name),'utf8');
    const manifest=JSON.parse(json);
    assert.equal(manifest.count,1);
    assert.equal(manifest.page.url,origin+'/watch');
    assert.equal(manifest.records[0].url,origin+'/media.svg');
    assert.equal(json,JSON.stringify(manifest,null,2),'retained exact generated JSON bytes');
    console.log('Manifest export completion: denied save reported, retry writes one exact JSON, and success requires a terminal browser receipt.');

  }finally{
    await context?.close();
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    assert.equal(path.dirname(await fs.realpath(work)),await fs.realpath(parent));
    await fs.rm(work,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});

