'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs/promises'), path=require('node:path'), os=require('node:os');
const {createHash}=require('node:crypto');
const {chromium}=require('playwright');
const midi=process.env.MFGX_COMMONS_MIDI==='1';
const wikipedia=process.env.MFGX_WIKIPEDIA_FILE==='1';
const name=wikipedia?'The_Earth_seen_from_Apollo_17.jpg':midi?'2024.03.12-10.33.05-AM.mid':'Ex1402-dive11_fish.webm';
const mediaType=wikipedia?'photo':midi?'audio':'video';
const mime=wikipedia?'image/jpeg':midi?'audio/midi':'video/webm';
const previewMime=midi?'audio/ogg':'video/webm';
const site=wikipedia?'en.wikipedia.org':'commons.wikimedia.org';
const pageUrl='https://'+site+'/wiki/File:'+name;
const original='https://upload.wikimedia.org/wikipedia/commons/'+(wikipedia?'9/97/':midi?'d/d9/':'6/6f/')+name;
const preview=wikipedia?original.replace('/commons/','/commons/thumb/')+'/960px-'+name:
  original.replace('/commons/','/commons/transcoded/')+'/'+name+(midi?'.ogg':'.1080p.vp9.webm');
const decorated=original+'?utm_source='+site+'&utm_campaign=index&utm_content=original';
const player=wikipedia?'<img src="'+preview+'">':
  '<'+mediaType+' preload="none"><source type="'+previewMime+'" src="'+preview+'"></'+mediaType+'>';
const digest=b=>createHash('sha256').update(b).digest('hex');

(async()=>{
  const parent=path.resolve(process.env.MFGX_TEMP_ROOT||os.tmpdir());
  const work=await fs.mkdtemp(path.join(parent,'mfgx-commons-'));
  const extension=process.env.MFGX_EXTENSION_DIR||path.resolve(__dirname,'..');
  const live=process.env.MFGX_COMMONS_LIVE==='1';
  let context;
  try{
    context=await chromium.launchPersistentContext(path.join(work,'profile'),{
      channel:'chromium',headless:true,executablePath:process.env.CHROMIUM||undefined,
      ignoreDefaultArgs:['--disable-extensions'],acceptDownloads:true,downloadsPath:path.join(work,'downloads'),
      args:['--disable-extensions-except='+extension,'--load-extension='+extension],
    });
    const descriptionLink=pageUrl+'#/maplink/0';
    const miniature='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    const archived=original.replace('/commons/','/commons/archive/').replace('/'+name,'/20200925203543%21'+name);
    const history=wikipedia?'<a href="'+archived+'"><img src="'+preview+'" alt="Older revision"></a>':'';
    if(!live)await context.route('https://'+site+'/**',req=>req.request().url()===pageUrl
      ?req.fulfill({contentType:'text/html',body:'<title>Commons owned fixture</title><meta property="og:video" content="'+decorated.replace(/&/g,'&amp;')+'"><main><div id="file">'+player+'</div>'+history+'<a href="'+descriptionLink+'"><img data-full="'+descriptionLink+'" src="'+miniature+'" alt="Map location"></a><div class="fullMedia"><a class="internal" href="'+decorated.replace(/&/g,'&amp;')+'">Original file</a></div></main>'})
      :req.abort());
    if(!live)await context.route('https://upload.wikimedia.org/**',req=>req.abort());
    const mediaForge=worker=>{
      const url=new URL(worker.url());
      return url.protocol==='chrome-extension:'&&url.pathname==='/src/background.js';
    };
    let worker;
    const extensionDeadline=Date.now()+18000;
    do {
      for(const candidate of context.serviceWorkers().filter(mediaForge)){
        if(await candidate.evaluate(()=>chrome.runtime?.getManifest?.().name==='MediaForge GX').catch(()=>false)){
          worker=candidate;
          break;
        }
      }
      if(!worker)await new Promise(resolve=>setTimeout(resolve,40));
    }while(!worker&&Date.now()<extensionDeadline);
    assert.ok(worker,'MediaForge extension service worker did not start');
    const source=await context.newPage();
    await source.goto(pageUrl,{waitUntil:'domcontentloaded'});
    await source.locator('.fullMedia a.internal').waitFor();
    const get=type=>worker.evaluate(async({url,type})=>{
      const [tab]=await chrome.tabs.query({url});
      return chrome.tabs.sendMessage(tab.id,{type,force:true},{frameId:0});
    },{url:pageUrl,type});
    for(const kind of ['mfgx:getFastPageState','mfgx:getPageState']){
      const result=await get(kind);
      assert.equal(result.ok,true,result.error);
      assert.equal(result.records.filter(rec=>rec.url===original&&rec.original&&rec.type===mediaType).length,1);
      assert.equal(result.records.some(rec=>rec.url===decorated),false);
      assert.equal(result.records.some(rec=>rec.url===preview&&rec.original),false);
      assert.equal(result.records.find(rec=>rec.url===original).provider,'wikimedia-commons');
      if(!live)assert.equal(result.records.some(rec=>rec.url===descriptionLink&&(rec.original||!rec.nonDownloadable)),false,
        'file description and map links cannot become downloadable originals');

      if(wikipedia){
        const revisions=result.records.filter(rec=>rec.url.startsWith('https://upload.wikimedia.org/wikipedia/commons/archive/'));
        assert.ok(revisions.length>0,'file history remains discoverable');
        assert.ok(revisions.every(rec=>rec.commonsRevision&&!rec.original&&!rec.nonDownloadable),
          'older revisions are downloadable but never labeled current originals');
      }
      if(kind==='mfgx:getPageState'&&!wikipedia)assert.ok(result.records.some(rec=>rec.url===preview),'individual transcodes must remain discoverable');
    }
    if(live){
      const panel=await context.newPage();
      const extensionOrigin=worker.url().split('/').slice(0,3).join('/');
      await panel.goto(extensionOrigin+'/sidepanel.html');
      await source.bringToFront();
      if(wikipedia){
        await panel.locator('[data-quick=all]').click();
        const historyCards=panel.locator('.media-card').filter({has:panel.locator('.meta-chip[title="OLDER REVISION"]')});
        await historyCards.first().waitFor();
        assert.equal(await historyCards.locator('input[data-select]:checked').count(),0,'older revisions are never automatically selected');
      }
      const card=panel.locator('.media-card').filter({has:panel.locator('.meta-chip[title="ORIGINAL"]')})
        .filter({hasText:name});
      await card.getByRole('button',{name:'Download',exact:true}).click({timeout:15000});
      let saved;
      const deadline=Date.now()+26000;
      do {
        saved=(await worker.evaluate(url=>chrome.downloads.search({url,state:'complete'}),original))[0];
        if(saved)break;
        await new Promise(resolve=>setTimeout(resolve,150));
      }while(Date.now()<deadline);
      assert.ok(saved,'the original file must really land on disk');
      const reference=await fetch(original,{
        redirect:'error',headers:{'User-Agent':'MediaForgeQA/1.0 (one public CC0 original verification; github.com/Herbertofury/MediaForge)'},
      });
      assert.ok(reference.ok&&reference.headers.get('content-type')?.split(';')[0]===mime);
      const observed=await fs.readFile(saved.filename), expected=Buffer.from(await reference.arrayBuffer());
      assert.equal(digest(observed),digest(expected));
      assert.equal(observed.length,expected.length);
      if(midi)assert.equal(observed.subarray(0,4).toString('ascii'),'MThd');
      console.log(JSON.stringify({livePublicCommons:true,bytes:observed.length,sha256:digest(observed),downloadedUrl:saved.url,previewNotSelected:true,unauthenticated:true}));
    }else console.log(JSON.stringify({exactCanonicalOriginal:true,mediaType,labelInFastAndDeep:true,previewNotPromoted:true,trackingDuplicate:false}));
  }finally{
    await context?.close();
    assert.equal(path.dirname(await fs.realpath(work)),await fs.realpath(parent));
    await fs.rm(work,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});

