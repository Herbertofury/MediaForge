const test = require('node:test');
const assert = require('node:assert/strict');
const api = import('../src/workshop/script-metadata.js');
const wrap = (lines, eol = '\n') => ['// ==UserScript==', ...lines, '// ==/UserScript=='].join(eol);

test('reads BOM, license comments, CRLF, locale and separate comment lines', async () => {
  const {inspectUserscriptMetadata: inspect} = await api;
  const source = '\ufeff/* Project license\r\n// ==UserScript==\r\n*/\r\n' +
    wrap(['// @name Preview', '// @name:PT-BR Prévia', '// independent comment',
      '// @description Inspect a script', '// continuation-like comment'], '\r\n');
  const result = inspect(source);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.fields.name, ['Preview']);
  assert.deepEqual(result.fields['name:pt-br'], ['Prévia']);
  assert.deepEqual(result.fields.description, ['Inspect a script']);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.unknown, []);
});

test('preserves target, privileges, dependencies and execution settings verbatim', async () => {
  const {inspectUserscriptMetadata: inspect} = await api;
  const lines = [
    '// @name Example', '// @match https://example.invalid/*', '// @match https://sample.invalid/*',
    '// @include *://example.invalid/*', '// @exclude https://example.invalid/account/*',
    '// @exclude-match https://example.invalid/private/*', '// @grant GM_getValue',
    '// @connect api.example.invalid', '// @require https://example.invalid/lib.js#sha256=opaque',
    '// @resource themes https://example.invalid/styles.css', '// @world isolated', '// @sandbox DOM',
    '// @inject-into content', '// @run-at document-idle', '// @noframes',
  ];
  const result = inspect(wrap(lines, '\r'));
  assert.equal(result.status, 'ok');
  assert.deepEqual({...result.fields}, {
    name: ['Example'], match: ['https://example.invalid/*', 'https://sample.invalid/*'],
    include: ['*://example.invalid/*'], exclude: ['https://example.invalid/account/*'],
    'exclude-match': ['https://example.invalid/private/*'], grant: ['GM_getValue'],
    connect: ['api.example.invalid'], require: ['https://example.invalid/lib.js#sha256=opaque'],
    resource: ['themes https://example.invalid/styles.css'], world: ['isolated'], sandbox: ['DOM'],
    'inject-into': ['content'], 'run-at': ['document-idle'], noframes: [''],
  });
});

test('retains unknown directives as inert data, including object property names', async () => {
  const {inspectUserscriptMetadata: inspect} = await api;
  const result = inspect(wrap(['// @name Example', '// @future-mode', '// @future-mode <b>title</b>',
    '// @constructor data']));
  assert.equal(result.status, 'ok');
  assert.equal(Object.getPrototypeOf(result.fields), null);
  assert.deepEqual(result.unknown, ['future-mode', 'constructor']);
  assert.deepEqual(result.fields['future-mode'], ['', '<b>title</b>']);
  assert.deepEqual(result.fields.constructor, ['data']);
});

test('duplicate singleton, invalid flags and contradictory grants are not silently repaired', async () => {
  const {inspectUserscriptMetadata: inspect} = await api;
  const result = inspect(wrap(['// @name One', '// @name Two', '// @noframes maybe',
    '// @grant none', '// @grant GM_getValue', '// @match', '// @?? bad']));
  assert.equal(result.status, 'malformed');
  assert.deepEqual(result.fields.name, ['One', 'Two']);
  assert.deepEqual(result.fields.match, ['']);
  assert.equal(result.warnings.length, 5);
  assert.equal(inspect(wrap(['// @name Same', '// @name Same'])).status, 'ok');
});

test('a block must lead the source, and malformed blocks stop before executable content', async () => {
  const {inspectUserscriptMetadata: inspect} = await api;
  const header = wrap(['// @name Example']);
  assert.equal(inspect('<html>\n' + header).status, 'missing');
  assert.equal(inspect('const text = `\n' + header + '\n`;').status, 'missing');
  assert.equal(inspect('/*\n' + header + '\n*/').status, 'missing');
  const incomplete = '// ==UserScript==\n// @name Preserved';
  assert.equal(inspect(incomplete).status, 'malformed');
  const result = inspect(incomplete + '\nconst example = 42;\n// @version ignored');
  assert.equal(result.status, 'malformed');
  assert.equal(result.fields.version, undefined);
  assert.equal(inspect('// ==UserScript==\n// ==UserScript==\n// ==/UserScript==').status, 'malformed');
  assert.equal(inspect(null).status, 'malformed');
});

test('ignores the body and later lookalike metadata without executing anything', async () => {
  const {inspectUserscriptMetadata: inspect} = await api;
  const first = wrap(['// @name First', '// @require https://example.invalid/a.js']);
  const body = '\nthrow new Error("not executed");\n' + wrap(['// @name Not inspected']);
  assert.deepEqual(inspect(first + body), inspect(first));
  assert.equal(inspect(first + '\n' + 'x'.repeat(70_000)).status, 'ok', 'body lines are not inspected');
});

test('source, preamble, header and line bounds discard partial disclosures', async () => {
  const {inspectUserscriptMetadata: inspect, MAX_USERSCRIPT_LENGTH} = await api;
  const header = wrap(['// @name Example']);
  const tooLong = [
    header + '\n' + 'x'.repeat(MAX_USERSCRIPT_LENGTH),
    '// comment\n'.repeat(64) + header,
    wrap(['// @name Example', ...Array(256).fill('// comment')]),
    wrap(['// @name Example', ...Array(17).fill('// ' + 'x'.repeat(4000))]),
    wrap(['// @name ' + 'x'.repeat(4096)]),
  ];
  for (const source of tooLong) {
    const result = inspect(source);
    assert.equal(result.status, 'too-large');
    assert.deepEqual(Object.keys(result.fields), []);
  }
});
test('extracts only a valid complete header, preserving declarations and line endings', async () => {
  const {extractUserscriptHeader: extract} = await api;
  const header = wrap(['// @name Example','// @version 2.1','// @match https://example.invalid/*'], '\r\n');
  assert.equal(extract('\ufeff/* License */\r\n' + header + '\r\nsecretFunction()'), header + '\r\n');
  assert.equal(extract(header), header);
  assert.equal(extract('secretFunction();\n' + header), '');
  assert.equal(extract(wrap(['// @name Ambiguous', '// @name Duplicate'])), '');
});
