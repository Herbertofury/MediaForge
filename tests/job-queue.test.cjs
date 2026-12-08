const test = require('node:test');
const assert = require('node:assert/strict');
const B = require('../src/background.js');

function fixture(t, { session = true, failOpen = false, failCleanup = false } = {}) {
  const saved = new Map([['unrelated', { retained: true }]]);
  const removed = [];
  const area = {
    async set(items) { for (const [key, value] of Object.entries(items)) saved.set(key, value); },
    async remove(key) { removed.push(key); if (failCleanup) throw new Error('cleanup unavailable'); for(const name of [key].flat())saved.delete(name); },
    async get(defaults) {
      if(typeof defaults==='object'&&!Array.isArray(defaults))return defaults;
      return Object.fromEntries([defaults].flat().filter(key=>saved.has(key)).map(key=>[key,saved.get(key)]));
    }
  };
  const chrome = {
    storage: { local: area, ...(session ? { session: area } : {}) },
    runtime: { getURL: (url) => `chrome-extension://fixture/${url}` },
    tabs: { async create(options) { if (failOpen) throw new Error('tab creation rejected'); return { id: 42, ...options }; } }
  };
  const previous = globalThis.chrome;
  globalThis.chrome = chrome;
  t.after(() => { if (previous === undefined) delete globalThis.chrome; else globalThis.chrome = previous; });
  return { saved, removed };
}
const record = { url: 'https://example.test/video.mp4', type: 'video' };
const queue = { gif: () => B.queueGif(record, {}), zip: () => B.queueZip([record]) };

for (const [kind, start] of Object.entries(queue)) {
  for (const session of [true, false]) {
    test(`${kind} tab creation failure releases only its own ${session ? 'session' : 'local'} job`, async (t) => {
      const f = fixture(t, { session, failOpen: true });
      await assert.rejects(start(), /tab creation rejected/);
      assert.deepEqual([...f.saved.keys()], ['unrelated']);
      assert.equal(f.removed.length, 1);
      assert(f.removed[0].startsWith(`${kind}Job:`));
    });
  }
  test(`${kind} opened tab retains its job for consumption`, async (t) => {
    const f = fixture(t);
    const result = await start();
    assert.equal(result.ok, true); assert.equal(result.queued, true);
    assert.equal(result[`${kind === 'gif' ? 'converter' : 'zipper'}TabId`], 42);
    assert(f.saved.has(`${kind}Job:${result.jobId}`));
    assert.equal(f.removed.length, 0);
  });
  test(`${kind} cleanup failure does not mask original tab failure`, async (t) => {
    const f = fixture(t, { failOpen: true, failCleanup: true });
    await assert.rejects(start(), /tab creation rejected/);
    assert.equal(f.removed.length, 1);
    assert(f.saved.has('unrelated'));
  });
}

test('only the explicit clip editor opens a visible tab; quick GIF stays background', async (t) => {
  const f=fixture(t);
  const requests=[];
  const create=chrome.tabs.create;
  chrome.tabs.create=async args=>{requests.push(args);return create(args);};
  const quick=await B.queueGif(record,{}, {reviewRange:'true'});
  const editor=await B.queueGif(record,{}, {reviewRange:true});
  assert.deepEqual(requests.map(r=>r.active),[false,true]);
  assert.equal(Object.hasOwn(f.saved.get('gifJob:'+quick.jobId),'reviewRange'),false);
  assert.equal(f.saved.get('gifJob:'+editor.jobId).reviewRange,true);
});

test('GIF worker accepts the smoother presets and bounds unsupported requests', async t => {
  const f=fixture(t);
  for(const [requested,expected] of [[undefined,20],[30,30],[40,40],[50,50],[120,50]]){
    const result=await B.queueGif(record,{},{fps:requested});
    assert.equal(f.saved.get('gifJob:'+result.jobId).fps,expected);
  }
});

test('gallery tab can start its jobs, each worker can only complete the matching job', t => {
  fixture(t);
  chrome.runtime.id='fixture';
  const sender=(page,tab=page,id='fixture')=>({id,url:'chrome-extension://'+id+'/'+page,tab:{url:'chrome-extension://'+id+'/'+tab}});
  assert.equal(B.trustedSender(sender('sidepanel.html'),{type:'mfgx:convertGif'}),true);
  assert.equal(B.trustedSender(sender('sidepanel.html'),{type:'mfgx:queueZip'}),true);
  assert.equal(B.trustedSender(sender('sidepanel.html','sidepanel.html','outside'),{type:'mfgx:convertGif'}),false);
  assert.equal(B.trustedSender(sender('settings.html','sidepanel.html'),{type:'mfgx:convertGif'}),false);
  assert.equal(B.trustedSender(sender('converter.html#id-1'),{type:'mfgx:convertGif'}),false);
  assert.equal(B.trustedSender(sender('converter.html#id-1'),{type:'mfgx:gifComplete',jobId:'id-1'}),true);
  assert.equal(B.trustedSender(sender('converter.html#id-1'),{type:'mfgx:gifComplete',jobId:'id-2'}),false);
  assert.equal(B.trustedSender(sender('sidepanel.html'),{type:'mfgx:zipComplete',jobId:'id-1'}),false);
  assert.equal(B.trustedSender(sender('zipper.html#id-1'),{type:'mfgx:zipComplete',jobId:'id-1'}),true);
  assert.equal(B.trustedSender(sender('zipper.html#id-1'),{type:'mfgx:gifComplete',jobId:'id-1'}),false);
});

test('acknowledges failures before cleanup and leaves a retryable job, then cleans on success', async t=>{
 const f=fixture(t); const start=await queue.gif();
 const {jobId}=start;const sender={tab:{id:42}};
 const args={jobId,type:'mfgx:gifDone',ok:false,error:'Decode stopped at https://fixture.test/path?token=secret'};
 assert.deepEqual(await B.settleGif(args,sender),{ok:true});
 assert.equal(f.saved.get('mfgxGifLast').status,'failed');
 assert.doesNotMatch(f.saved.get('mfgxGifLast').error,/secret/);
 assert.equal(f.saved.get('gifJob:'+jobId).stage,'failed');
 assert.deepEqual(await B.settleGif({...args,ok:true},sender),{ok:true});
 assert.equal(f.saved.get('mfgxGifLast').status,'saved');
 assert.ok(!f.saved.has('gifJob:'+jobId));assert.ok(!f.saved.has('gifWorker:42'));
});
test('durably reports closed conversion tabs without mistaking an uncertain save for a failed file',async t=>{
 const f=fixture(t); const {jobId}=await queue.gif();
 assert.deepEqual(await B.settleGif({type:'mfgx:gifSaving',jobId},{tab:{id:42}}),{ok:true});
 await B.closedGif(42);
 assert.match(f.saved.get('mfgxGifLast').error,/Check your downloads/);
 assert.equal(f.saved.get('mfgxGifLast').tabId,null);
 assert.ok(!f.saved.has('gifJob:'+jobId));
});
test('a GIF success receipt retains bounded size and rendition evidence, not source URLs',async t=>{
 const f=fixture(t);
 const sender={tab:{id:42}};
 for(const valid of [true,false]){
  const {jobId}=await queue.gif();
  const data={sourceWidth:1920,sourceHeight:1080,gifWidth:480,gifHeight:270,alternate:true};
  const videoSize={...data,sourceWidth:valid?1920:Infinity,url:'https://fixture.test/video?secret'};
  assert.deepEqual(await B.settleGif({type:'mfgx:gifDone',jobId,ok:true,videoSize},sender),{ok:true});
  const receipt=f.saved.get('mfgxGifLast');
  assert.equal(receipt.status,'saved');
  assert.deepEqual(receipt.videoSize,valid?data:undefined);
  assert.doesNotMatch(JSON.stringify(receipt),/secret|https:/);
 }
});
test('ordinary web tabs cannot spoof converter outcomes',t=>{
 fixture(t);
 assert.equal(B.trustedSender({tab:{url:'https://fixture.test'}},{type:'mfgx:gifDone',jobId:'x'}),false);
 assert.equal(B.trustedSender({}, {type:'mfgx:gifSaving',jobId:'x'}),false);
});

test('GIF and ZIP queue the best observed bytes for a known X attachment',async t=>{
 const f=fixture(t);
 const small='https://video.twimg.com/ext_tw_video/12345678/pu/vid/640x360/a.mp4';
 const large='https://video.twimg.com/ext_tw_video/12345678/pu/vid/1920x1080/b.mp4';
 const record={type:'video',url:small,variants:[{url:large}]};
 const gif=await B.queueGif(record,{});
 assert.equal(f.saved.get('gifJob:'+gif.jobId).sourceUrl,large);
 const zip=await B.queueZip([record]);
 assert.equal(f.saved.get('zipJob:'+zip.jobId).records[0].url,large);
 assert.equal(record.url,small);
});

test('ZIP rejects an incomplete selection instead of queueing only direct siblings',async t=>{
 const f=fixture(t);
 for(const unusable of [
   {url:'blob:https://example.test/temporary',type:'video'},
   {url:'https://example.test/player',nonDownloadable:true},
   {url:'https://example.test/playlist.m3u8',type:'video'},
   {url:'',type:'video'},
 ]) {
   await assert.rejects(B.queueZip([record,unusable]),/selected|not a complete media file|direct downloadable/i);
   assert.deepEqual([...f.saved.keys()],['unrelated']);
 }
 const result=await B.queueZip([record]);
 assert.equal(result.count,1);
 assert.equal(f.saved.get('zipJob:'+result.jobId).records.length,1);
});