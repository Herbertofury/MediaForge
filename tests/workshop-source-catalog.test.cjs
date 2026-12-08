const assert = require('node:assert/strict');
const test = require('node:test');

test('offline source inventory: seven distinct research listings, stable HTTPS pins, no advertised scores or unrequested parity', async () => {
  const {entries, findEntries} = await import('../src/workshop/source-catalog.mjs');
  assert.deepEqual(entries.map(row=>row.id), ['picviewer','pagetual','searchjumper','downloadallcontent','x-downloader','easy-offline','true-url']);
  assert.equal(new Set(entries.map(row=>row.source)).size, 7);
  for (const row of entries) {
    const source = new URL(row.source);
    assert.equal(source.origin, 'https://github.com');
    assert.match(source.pathname, /^\/hoothin\/(?:UserScripts|SearchJumper)\/blob\/[0-9a-f]{40}\/.*\.user\.js$/);
    assert.ok(row.version && row.license && row.compatibility);
    assert.equal(Object.hasOwn(row,'rating') || Object.hasOwn(row,'installs'),false);
  }
  assert.deepEqual(findEntries('hoothin rotate').map(row=>row.id),['picviewer']);
  assert.deepEqual(findEntries('yulei direct','Downloads').map(row=>row.id),['true-url']);
  assert.equal(findEntries('yulei direct','Browsing').length,0);
  assert.equal(findEntries('', 'Browsing').length,2);
  assert.equal(findEntries('', 'Downloads').length,4);
});

