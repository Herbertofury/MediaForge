'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright');

async function main() {
  assert.ok(process.env.MFGX_EXTENSION_DIR, 'Use an unpacked test ZIP');
  const extension = path.resolve(process.env.MFGX_EXTENSION_DIR);
  const owner = await fs.mkdtemp(path.join(path.resolve(process.env.MFGX_TEMP_ROOT || os.tmpdir()), 'mfgx-workshop-'));
  let context;
  try {
    context = await chromium.launchPersistentContext(owner, {
      headless: true, viewport: {width: 1120, height: 840}, reducedMotion: 'reduce',
      ...(process.env.CHROMIUM ? {executablePath: process.env.CHROMIUM} : {channel: 'chromium'}),
      args: ['--disable-extensions-except='+extension, '--load-extension='+extension]
    });
    const service = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const origin = new URL(service.url()).origin;
    // URL.origin for extension URLs is "null" in Node's URL implementation.
    assert.equal(new URL(service.url()).protocol, 'chrome-extension:');
    assert.ok(origin === 'null' || origin.startsWith('chrome-extension://'));
    const prefix = 'chrome-extension://' + new URL(service.url()).hostname;
    const attempts = [];
    await context.route(/^https?:\/\//, route => {
      attempts.push(route.request().url());
      return route.abort();
    });
    const panel = await context.newPage();
    await panel.setViewportSize({width: 320, height: 640});
    await panel.goto(prefix+'/sidepanel.html');
    assert.equal(await panel.getByRole('button', {name:'Settings', exact:true}).count(), 1);
    const [page] = await Promise.all([
      context.waitForEvent('page'),
      panel.getByRole('link',{name:/Script Workshop/}).click()
    ]);
    await page.getByRole('heading',{name:'Discover',exact:true}).waitFor();
    await page.setViewportSize({width: 375, height: 800});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.getByRole('heading',{name:'Picviewer CE+',exact:true}).waitFor();
    await page.getByRole('radio',{name:'List',exact:true}).focus();
    await page.keyboard.press('Space');
    assert.ok(await page.getByRole('radio',{name:'List',exact:true}).isChecked());
    await page.getByRole('searchbox').fill('not on this list');
    await page.getByText('0 matching listings',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Clear search',exact:true}).click();
    await page.getByRole('heading',{name:'Picviewer CE+',exact:true}).waitFor();
    const fixture = '// ==UserScript==\n// @name Harmless preview\n// @match https://example.invalid/*\n// @require https://example.invalid/unused.js\n// ==/UserScript==\nwindow.workshopRanFixture = true;';
    await page.getByLabel('Userscript text',{exact:true}).fill(fixture);
    await page.getByRole('button',{name:'Inspect metadata',exact:true}).click();
    await page.getByText('https://example.invalid/unused.js',{exact:true}).waitFor();
    assert.equal(await page.evaluate(() => window.workshopRanFixture), undefined);
    assert.equal(await page.evaluate(() => localStorage.getItem('mediaforge.workshop.layout.v1')), 'list');
    await page.reload();
    await page.getByRole('heading',{name:'Picviewer CE+',exact:true}).waitFor();
    assert.ok(await page.getByRole('radio',{name:'List',exact:true}).isChecked());
    assert.equal(await page.getByLabel('Userscript text',{exact:true}).inputValue(), '');
    await page.setViewportSize({width: 1120, height: 840});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(attempts, [], 'Opening, browsing and inspecting must not start external requests');
    console.log('Workshop packaged Chromium: sidebar entry, keyboard view, narrow/desktop layout, exact metadata, no execution or network, no saved source.');
  } finally {
    await context?.close();
    await fs.rm(owner,{recursive:true,force:true});
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
