'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require('playwright');

(async () => {
  const temp = await fs.mkdtemp(path.join(process.env.MFGX_TEMP_ROOT || os.tmpdir(), 'mfgx-adaptive-'));
  const extension = process.env.MFGX_EXTENSION_DIR || path.resolve(__dirname, '..');
  const media = await fs.readFile(path.join(__dirname, '../tests/fixtures/gif-recovery-motion.webm'));
  const playlist = Buffer.from('<MPD type="static"><Period/></MPD>');
  const hls = Buffer.from('#EXTM3U\n#EXT-X-ENDLIST\n');
  let context, server;
  try {
    const files = {
      '/selected.mpd': ['application/dash+xml', playlist],
      '/stream.M3U8': ['application/vnd.apple.mpegurl', hls],
      '/video%2Empd': ['application/dash+xml', playlist],
      '/piece.m4s': ['video/iso.segment', Buffer.from('not a whole video')],
      '/original.webm': ['video/webm', media],
    };
    server = http.createServer((req, res) => {
      const file = files[new URL(req.url, 'http://localhost').pathname];
      if (file) return res.writeHead(200, {'Content-Type': file[0], 'Content-Length': file[1].length}).end(file[1]);
      if (req.url !== '/') return res.writeHead(404).end();
      res.writeHead(200, {'Content-Type': 'text/html'}).end(
        '<!doctype html><main><video src="/selected.mpd" preload="none" width="180" height="95"></video>' +
        '<video src="/stream.M3U8" preload="none"></video>' +
        '<video src="/original.webm" preload="none" width="180" height="95"></video></main>'
      );
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    context = await chromium.launchPersistentContext(path.join(temp, 'profile'), {
      channel: 'chromium', headless: true, executablePath: process.env.CHROMIUM || undefined,
      ignoreDefaultArgs: ['--disable-extensions'], acceptDownloads: true, downloadsPath: path.join(temp, 'downloads'),
      args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', {timeout: 18000});
    const ext = worker.url().split('/').slice(0, 3).join('/');
    const page = await context.newPage();
    // Use named files in this disposable profile to allow disk readback.
    const session = await context.newCDPSession(page);
    await session.send('Browser.setDownloadBehavior', {behavior:'allow', downloadPath:path.join(temp,'downloads')});
    await page.goto(origin + '/');
    const panel = await context.newPage();
    await panel.goto(ext + '/sidepanel.html');
    const snapshot = await panel.evaluate(async url => {
      const [tab] = await chrome.tabs.query({url: url+'/*'});
      return chrome.tabs.sendMessage(tab.id, {type: 'mfgx:getFastPageState'});
    }, origin);
    const record = name => ({url: origin + name, type: 'video'});
    const send = (type, detail) => panel.evaluate(input => chrome.runtime.sendMessage(input), {type, ...detail});
    const manifests = ['/selected.mpd?x=1', '/stream.M3U8', '/video%2Empd', '/piece.m4s'];
    const got = await send('mfgx:download', {record: record(manifests[0])});
    if (got?.ok) {
      const id = got.downloadId;
      if (typeof id === 'number')
        await panel.waitForFunction(async id => (await chrome.downloads.search({id}))[0]?.state === 'complete', id);
      assert.fail('Adaptive XML was accepted by the direct download path');
    }
    for (const url of manifests) {
      const refused = await send('mfgx:download', {record: record(url)});
      assert.equal(refused?.ok, false, JSON.stringify(refused));
      assert.match(refused.error, /not (?:a )?(?:complete|direct) media file/i);
    }
    const seen = snapshot.records || snapshot.media?.records;
    assert.ok(Array.isArray(seen), Object.keys(snapshot).join(', '));
    const dash = seen.find(r => r.url.endsWith('/selected.mpd'));
    assert.ok(dash?.nonDownloadable && dash.adaptiveKind === 'DASH', JSON.stringify(seen));
    assert.equal(seen.find(r => r.url.endsWith('/original.webm'))?.nonDownloadable, undefined);
    const zip = await send('mfgx:queueZip', {records: [record('/selected.mpd')]});
    const gif = await send('mfgx:convertGif', {record: record('/stream.M3U8')});
    assert.equal(zip.ok, false);
    assert.equal(gif.ok, false);
    const batch = await send('mfgx:trackSelectionBatch', {records:[record('/selected.mpd'),record('/original.webm?example=.mpd')]});
    assert.equal(batch.ok, true);
    assert.equal(batch.receipt.items.length, 1);
    assert.equal(batch.receipt.skipped, 1);
    const id = batch.receipt.items[0].id;
    // A URL containing ".mpd" in its query remains a valid direct media file.
    await panel.waitForFunction(async id => (await chrome.downloads.search({id}))[0]?.state === 'complete', id);
    const saved = await panel.evaluate(async id => (await chrome.downloads.search({id}))[0], id);
    assert.equal(saved.fileSize, media.length);
    let contents;
    for (let i=0; i<20; i++) {
      try { contents = await fs.readFile(saved.filename); break; }
      catch (err) { if (err.code !== 'ENOENT') throw err; }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.deepEqual(contents, media, 'browser download must contain the exact original bytes on disk');
    assert.equal(await panel.evaluate(async () => (await chrome.downloads.search({})).length), 1);
    console.log(JSON.stringify({adaptiveRejected: 4, directBytes: media.length, exactReadback: true, mixedBatchMarkedSkipped: true}));
  } finally {
    await context?.close();
    if (server) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    await fs.rm(temp, {recursive: true, force: true});
  }
})().catch(error => {console.error(error); process.exitCode = 1;});
