const test = require('node:test');
const assert = require('node:assert/strict');
const Z = require('../src/zip-core.js');

test('crc32 matches the standard check vector', () => {
  const bytes = new TextEncoder().encode('123456789');
  assert.equal(Z.crc32(bytes), 0xcbf43926);
});

test('sanitizes unsafe ZIP paths without flattening folders', () => {
  assert.equal(Z.sanitizePath('../bad:name/a?.png'), 'bad_name/a_.png');
});

test('builds a valid stored ZIP envelope', async () => {
  const blob = Z.buildStoredZip([
    { name: 'one.txt', data: new TextEncoder().encode('one') },
    { name: 'folder/two.txt', data: new TextEncoder().encode('two') }
  ], { date: new Date('2026-01-01T00:00:00Z') });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint32(bytes.length - 22, true), 0x06054b50);
  assert.equal(view.getUint16(bytes.length - 12, true), 2);
});

test('normalizes compatibility separators before removing traversal segments', () => {
  for (const separator of ['／', '＼']) {
    assert.equal(Z.sanitizePath(`．．${separator}outside.txt`), 'outside.txt');
    assert.equal(Z.sanitizePath(`safe${separator}．．${separator}file.txt`), 'safe/file.txt');
  }
});

test('emitted ZIP local and central names exclude normalized traversal', async () => {
  const payload = Uint8Array.of(7, 8, 9);
  const blob = Z.buildStoredZip([{ name: '．．／outside.txt', data: payload }]);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const nameLength = view.getUint16(26, true);
  assert.equal(new TextDecoder().decode(bytes.subarray(30, 30 + nameLength)), 'outside.txt');
  assert.deepEqual(bytes.subarray(30 + nameLength, 33 + nameLength), payload);
  const central = 33 + nameLength;
  assert.equal(view.getUint32(central, true), 0x02014b50);
  const centralNameLength = view.getUint16(central + 28, true);
  assert.equal(new TextDecoder().decode(bytes.subarray(central + 46, central + 46 + centralNameLength)), 'outside.txt');
});

test('path length cap cannot create directory-only or traversal entries', () => {
  assert.equal(Z.sanitizePath('a'.repeat(239) + '/file.txt'), 'a'.repeat(239));
  assert.equal(Z.sanitizePath('a'.repeat(237) + '/..x'), 'a'.repeat(237));
  assert.equal(Z.sanitizePath('a'.repeat(238) + '/.hidden'), 'a'.repeat(238));
});


test('Windows reserved file and directory names remain extractable candidates', () => {
  for (const [raw, expected] of [
    ['CON.txt', '_CON.txt'], ['safe/nul.tar.gz', 'safe/_nul.tar.gz'],
    ['AUX/PRN.txt', '_AUX/_PRN.txt'], ['cOm¹/chart.png', '_cOm1/chart.png'],
    ['LPT².PNG', '_LPT2.PNG'], ['NUL .txt', '_NUL .txt'],
    ['COM10.txt', 'COM10.txt'], ['console.png', 'console.png'],
    ['safe/.hidden', 'safe/.hidden']
  ]) {
    const actual = Z.sanitizePath(raw);
    assert.equal(actual, expected);
    assert.equal(Z.sanitizePath(actual), actual, 'worker and archive re-sanitization must agree');
  }
  assert.equal(Z.sanitizePath('', 'NUL.txt'), '_NUL.txt');
  assert.equal(Z.sanitizePath('', '../file.txt'), 'file.txt');
});

test('path cap cannot create a reserved Windows device name', () => {
  const parent = 'a'.repeat(236);
  const actual = Z.sanitizePath(parent + '/CONsole.jpg');
  assert.equal(actual, parent + '/_CO');
  assert.ok(actual.length <= 240);
  assert.equal(Z.sanitizePath(actual), actual);
  assert.equal(Z.sanitizePath('a'.repeat(235) + '/LPT1extra.png'), 'a'.repeat(235) + '/_LPT');
});

test('stored ZIP records share portable names and preserve exact synthetic payloads', async () => {
  const rows = [
    { name: 'CON.txt', data: Uint8Array.of(7, 8, 9), expected: '_CON.txt' },
    { name: 'LPT¹/file.dat', data: Uint8Array.of(2, 3), expected: '_LPT1/file.dat' },
    { name: 'safe/ordinary.bin', data: Uint8Array.of(0, 255), expected: 'safe/ordinary.bin' }
  ];
  const bytes = new Uint8Array(await Z.buildStoredZip(rows).arrayBuffer());
  const view = new DataView(bytes.buffer);
  const decoder = new TextDecoder();
  let local = 0;
  const offsets = [];
  for (const row of rows) {
    offsets.push(local);
    assert.equal(view.getUint32(local, true), 0x04034b50);
    const len = view.getUint16(local + 26, true);
    const size = view.getUint32(local + 18, true);
    assert.equal(decoder.decode(bytes.subarray(local + 30, local + 30 + len)), row.expected);
    assert.equal(size, row.data.length);
    assert.equal(view.getUint32(local + 14, true), Z.crc32(row.data));
    assert.deepEqual(bytes.subarray(local + 30 + len, local + 30 + len + size), row.data);
    local += 30 + len + size;
  }
  let central = local;
  for (const [i, row] of rows.entries()) {
    assert.equal(view.getUint32(central, true), 0x02014b50);
    const len = view.getUint16(central + 28, true);
    assert.equal(decoder.decode(bytes.subarray(central + 46, central + 46 + len)), row.expected);
    assert.equal(view.getUint32(central + 42, true), offsets[i]);
    assert.equal(view.getUint32(central + 16, true), Z.crc32(row.data));
    central += 46 + len;
  }
  assert.equal(view.getUint32(central, true), 0x06054b50);
  assert.equal(view.getUint16(central + 10, true), rows.length);
});

test('stored ZIP rejects sanitized duplicate filenames and file-parent conflicts before payload reads', async t => {
  for (const names of [
    ['same.txt', 'same.txt'],
    ['Folder/photo.PNG', 'folder/photo.png'],
    ['Ａ.txt', 'A.txt'],
    ['CON.txt', '_CON.txt'],
    ['a'.repeat(239) + '/file.txt', 'a'.repeat(239)],
    ['clip', 'clip/frame.png'],
    ['clip/frame.png', 'clip'],
    ['folder/Clip', 'FOLDER/clip/frame.png'],
    ['FOLDER/clip/frame.png', 'folder/Clip']
  ]) {
    const rows = names.map(name => ({ name, get data() { throw new Error('Payload was read before namespace validation'); } }));
    await t.test(names.join(' <> '), () => assert.throws(() => Z.buildStoredZip(rows), /Duplicate or conflicting ZIP path after sanitization/));
  }
});
test('actual synthetic payloads cannot produce a duplicate-name ZIP', () => {
  assert.throws(() => Z.buildStoredZip([
    { name: 'one.txt', data: Uint8Array.of(1) }, { name: 'ONE.txt', data: Uint8Array.of(2) }
  ]), /Duplicate or conflicting ZIP path after sanitization/);
});
test('actual synthetic payloads cannot produce a file-parent ZIP', () => {
  assert.throws(() => Z.buildStoredZip([
    { name: 'clip', data: Uint8Array.of(1) }, { name: 'clip/frame.png', data: Uint8Array.of(2) }
  ]), /Duplicate or conflicting ZIP path after sanitization/);
});

test('valid shared folders and sanitized paths preserve exact stored ZIP bytes', async () => {
  const rows = [
    { name: 'Folder/a.bin', data: Uint8Array.of(1, 2, 3) },
    { name: 'folder/b.bin', data: Uint8Array.of(4, 5) },
    { name: 'CON.txt', data: Uint8Array.of(6) },
    { name: '資料/普通.bin', data: Uint8Array.of(0, 255) }
  ];
  const bytes = Buffer.from(await Z.buildStoredZip(rows, { date: new Date(2026, 0, 1, 0, 0, 0) }).arrayBuffer());
  assert.equal(bytes.length, 432);
  assert.equal(require('node:crypto').createHash('sha256').update(bytes).digest('hex'),
    '5a6d0f40329c6673e3c33408ef8ae9f0c05d6bc09592a74816aaa20734b16af0');
});
