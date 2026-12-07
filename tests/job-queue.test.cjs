const test = require('node:test');
const assert = require('node:assert/strict');
const B = require('../src/background.js');

function fixture(t, { session = true, failOpen = false, failCleanup = false } = {}) {
  const saved = new Map([['unrelated', { retained: true }]]);
  const removed = [];
  const area = {
    async set(items) { for (const [key, value] of Object.entries(items)) saved.set(key, value); },
    async remove(key) { removed.push(key); if (failCleanup) throw new Error('cleanup unavailable'); saved.delete(key); },
    async get(defaults) { return defaults; }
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
