'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs/promises'), path=require('node:path'), os=require('node:os');
const http=require('node:http');
const {chromium}=require('playwright');
const header=Buffer.from('89504e470d0a1a0a0000000d494844520000078000000438','hex');
// Synthetic 1280x720 blue still encoded by FFmpeg/libaom.
const avif=Buffer.from('AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAAD5bWV0YQAAAAAAAAAvaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAFBpY3R1cmVIYW5kbGVyAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAASEAAABFAAAAKGlpbmYAAAAAAAEAAAAaaW5mZQIAAAAAAQAAYXYwMUNvbG9yAAAAAGppcHJwAAAAS2lwY28AAAAUaXNwZQAAAAAAAAUAAAAC0AAAABBwaXhpAAAAAAMICAgAAAAMYXYxQ4EFDAAAAAATY29scm5jbHgAAgACAAIAAAAAF2lwbWEAAAAAAAAAAQABBAECgwQAAABNbWRhdAoLAAAALUz/s8yvkAQyNhAAkwAAAKAAIAHFePL6q9WE8MwpKtji+1SBjM/XrRmE6Xb2pmoNeW6HyorpZzeypURVpOyDfg==','base64');
const icon='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const total=16*1024*1024;
const observed=[];
const server=http.createServer((req,res)=>{
  if(req.url==='/'){
    res.setHeader('Content-Type','text/html');
    return res.end('<title>Image metadata fixture</title><main><a href="/supported-photo.png"><img width="100" alt="Range photo" src="'+icon+
      '"></a><a href="/ignores-range-photo.png"><img width="100" alt="No range photo" src="'+icon+
      '"></a><a href="/primary-photo.avif"><img width="100" alt="AVIF primary item" src="'+icon+'"></a></main>');
  }
  if(!['/supported-photo.png','/ignores-range-photo.png','/primary-photo.avif'].includes(req.url)){res.writeHead(404);return res.end();}
  observed.push([req.url,req.method,req.headers.range||null]);
  res.setHeader('Content-Type',req.url.endsWith('.avif')?'image/avif':'image/png');
  if(req.method==='HEAD'){res.setHeader('Content-Length',total);return res.end();}
  if(req.url!=='/ignores-range-photo.png'&&req.headers.range==='bytes=0-32767'){
    const body=Buffer.alloc(32768);
    if(req.url.endsWith('.avif')){
      avif.copy(body);
      // Declare a valid free-space box beyond the prefix, without changing
      // the encoded item's offsets or metadata.
      body.writeUInt32BE(total-avif.length,avif.length);
      body.write('free',avif.length+4,'ascii');
    }else header.copy(body);
    res.writeHead(206,{'Content-Range':'bytes 0-32767/'+total,'Content-Length':body.length});
    return res.end(body);
  }
  // Test a server that ignores Range. Offer an enormous length but never
  // write the rest: the metadata client must close the body promptly.
  res.writeHead(200,{'Content-Length':total});
  res.write(header);
});

(async()=>{
  const parent=path.resolve(process.env.MFGX_TEMP_ROOT||os.tmpdir());
  const work=await fs.mkdtemp(path.join(parent,'mfgx-image-header-'));
  const ext=process.env.MFGX_EXTENSION_DIR||path.resolve(__dirname,'..');
  let context;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const port=server.address().port;
    context=await chromium.launchPersistentContext(path.join(work,'profile'),{
      channel:'chromium',headless:true,executablePath:process.env.CHROMIUM||undefined,
      ignoreDefaultArgs:['--disable-extensions'],
      args:['--disable-extensions-except='+ext,'--load-extension='+ext],
    });
    const mediaForge=w=>w.url().endsWith('/src/background.js');
    const worker=context.serviceWorkers().find(mediaForge)||await context.waitForEvent('serviceworker',{predicate:mediaForge,timeout:12000});
    const page=await context.newPage();
    await page.goto('http://127.0.0.1:'+port+'/');
    const panel=await context.newPage();
    await panel.goto(worker.url().split('/').slice(0,3).join('/')+'/sidepanel.html');
    await page.bringToFront();
    await panel.locator('[data-quick=all]').click();
    const target=name=>panel.locator('.media-card').filter({hasText:name});
    const supported=target('supported-photo.png'), refused=target('ignores-range-photo.png');
    await supported.locator('.meta-chip[title="2.1 MP"]').waitFor({timeout:15000});
    await target('primary-photo.avif').locator('.meta-chip[title="0.9 MP"]').waitFor({timeout:15000}).catch(async error=>{
      throw Error(JSON.stringify({cards:await panel.locator('.media-card').allTextContents(),observed}),{cause:error});
    });
    await refused.locator('.meta-chip.size').waitFor({timeout:10000});
    assert.equal(await refused.locator('.meta-chip[title="2.1 MP"]').count(),0);
    const get=observed.filter(x=>x[1]==='GET');
    assert.equal(get.filter(x=>x[0]==='/supported-photo.png'&&x[2]==='bytes=0-32767').length,1);
    assert.equal(get.filter(x=>x[0]==='/ignores-range-photo.png'&&x[2]==='bytes=0-32767').length,1);
    assert.equal(get.filter(x=>x[0]==='/primary-photo.avif'&&x[2]==='bytes=0-32767').length,1);
    assert.equal(get.some(x=>x[2]===null),false,'metadata alone must never request an entire original');
    console.log(JSON.stringify({boundedRemoteProbe:true,readAtMostBytes:32768,frame:'1920×1080',ignoresRangeUnknown:true,unboundedGets:0}));
  }finally{
    await context?.close();
    server.closeAllConnections();
    if(server.listening)await new Promise(resolve=>server.close(resolve));
    assert.equal(path.dirname(await fs.realpath(work)),await fs.realpath(parent));
    await fs.rm(work,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
