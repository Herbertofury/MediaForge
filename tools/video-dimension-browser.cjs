'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { execFileSync } = require('node:child_process');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

(async () => {
  const temp = await fs.mkdtemp(path.join(process.env.MFGX_TEMP_ROOT || os.tmpdir(), 'mfgx-video-dimensions-'));
  const extension = process.env.MFGX_EXTENSION_DIR || path.resolve(__dirname, '..');
  const files = new Map();
  const server = http.createServer((req, res) => {
    if (files.has(req.url)) {
      const bytes = files.get(req.url);
      return res.writeHead(200, { 'Content-Type': 'video/webm', 'Content-Length': bytes.length }).end(bytes);
    }
    const names = req.url === '/large-first' ? ['large', 'small'] : ['small', 'large'];
    const sources = names.map(name => '<source src="/'+name+'.webm" type="video/webm">').join('');
    res.writeHead(200, { 'Content-Type': 'text/html' }).end('<main><video id="clip" src="/'+names[0]+'.webm" muted preload="auto" width="320" height="180">'+sources+'</video></main>');
  });
  let context;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:'+server.address().port;
    context = await chromium.launchPersistentContext(path.join(temp, 'profile'), {
      channel: 'chromium', headless: true, executablePath: process.env.CHROMIUM || undefined,
      ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--disable-extensions-except='+extension, '--load-extension='+extension]
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 18000 });
    const page = await context.newPage();
    for (const [name, width, height] of [['small', 160, 90], ['large', 320, 180]]) {
      const bytes = execFileSync(process.env.FFMPEG || 'ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
        'testsrc2=size='+width+'x'+height+':rate=10', '-t', '0.5',
        '-threads', '1', '-c:v', 'libvpx', '-f', 'webm', 'pipe:1'
      ]);
      assert.ok(bytes.length);
      files.set('/'+name+'.webm', Buffer.from(bytes));
    }
    for (const [name, other, width, height] of [['small', 'large', 160, 90], ['large', 'small', 320, 180]]) {
      const url = origin+'/'+name+'-first';
      await page.goto(url);
      await page.waitForFunction(() => document.querySelector('#clip').videoWidth > 0);
      assert.deepEqual(await page.locator('#clip').evaluate(v => [new URL(v.currentSrc).pathname, v.videoWidth, v.videoHeight]), ['/'+name+'.webm', width, height]);
      const state = await worker.evaluate(async url => {
        const [tab] = await chrome.tabs.query({ url });
        return chrome.tabs.sendMessage(tab.id, { type: 'mfgx:getPageState', force: true }, { frameId: 0 });
      }, url);
      assert.equal(state.ok, true, state.error);
      const known = state.records.find(row => row.url === origin+'/'+name+'.webm');
      const unknown = state.records.find(row => row.url === origin+'/'+other+'.webm');
      assert.deepEqual([known?.width, known?.height], [width, height]);
      assert.deepEqual([unknown?.width, unknown?.height], [0, 0], 'undecoded alternate must retain unknown intrinsic dimensions');
    }
    console.log('Confirmed 160x90 and 320x180 only for each decoded video source; both alternates remain discoverable.');
  } finally {
    await context?.close();
    server.close();
    await fs.rm(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
