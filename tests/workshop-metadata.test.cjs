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

test('shows dependency evidence by source line without rewriting or guessing equivalent URLs', async () => {
  const {inspectUserscriptMetadata: inspect, extractUserscriptHeader: extract} = await api;
  const source = '/* License */\r\n' + wrap([
    '// @name Dependencies',
    '// @require https://example.invalid/a.js?a=1&b=2#sha256=old',
    '// @require https://example.invalid/a.js?a=1&b=2#sha256=new',
    '// @require https://example.invalid/a.js?a=1&b=2#sha256=new',
    '// @require https://example.invalid/a.js?b=2&a=1#sha256=new',
    '// @require https://example.invalid/A.js?a=1&b=2#sha256=new',
    '// @resource icon https://example.invalid/old.png',
    '// @resource icon https://example.invalid/new.png',
    '// @resource icon    https://example.invalid/new.png',
    '// @resource ICON https://example.invalid/older.png',
    '// @resource missing-target',
  ], '\r\n');
  const report = inspect(source);
  assert.equal(report.status, 'ok');
  assert.deepEqual(report.warnings, [
    'Line 5: same literal @require URL as line 4, but the URL fragments differ; review integrity declarations.',
    'Line 6: identical @require declaration already appears on line 5.',
    'Line 10: this @resource name has a different target on line 9; review which target your manager uses.',
    'Line 11: identical @resource declaration already appears on line 10.',
    'Line 13: @resource needs a name and a target to compare.',
  ]);
  assert.equal(extract(source), source.slice('/* License */\r\n'.length));
  assert.equal(report.fields.require.length, 5);
  assert.equal(report.fields.resource.length, 5);
});

test('optional local page scope previews a conservative match and exclusion subset',async()=>{
 const {compareUserscriptMetadata}=await import('../src/workshop/script-metadata.js');
 const script=(name,...lines)=>'// ==UserScript==\n// @name '+name+'\n'+lines.map(x=>'// '+x).join('\n')+'\n// ==/UserScript==';
 const current=script('Current','@match *://*.example.invalid/*');
 const proposed=script('Proposed','@match https://review.example.invalid/*','@exclude-match https://review.example.invalid/private/*');
 const at=url=>compareUserscriptMetadata(current,proposed,url).pageReview;
 assert.deepEqual(at('https://review.example.invalid/private/article'),{current:'matches',proposed:'excluded'});
 assert.deepEqual(at('https://review.example.invalid/docs/article'),{current:'matches',proposed:'matches'});
 assert.deepEqual(at('http://example.invalid/'),{current:'matches',proposed:'no-match'});
 assert.deepEqual(at('https://review.example.invalid.other.invalid/'),{current:'no-match',proposed:'no-match'});
 for(const url of ['https://review.example.invalid/a?token=fixture','https://review.example.invalid/a#x','https://a:b@example.invalid/a',
  'https://example.invalid:443/a','ftp://example.invalid/','https://256.300.20.99/a','http://example.invalid/a/../b'])
  assert.deepEqual(at(url),{invalid:true});
 const uncommon=script('Legacy','@include /^https:\\/\\/example.invalid/');
 assert.equal(compareUserscriptMetadata(current,uncommon,'https://example.invalid').pageReview.proposed,'unsupported');
 const suffix=script('Complex','@match https://review.example.invalid/*/more/*');
 assert.equal(compareUserscriptMetadata(current,suffix,'https://review.example.invalid/docs/more/a').pageReview.proposed,'unsupported');
 assert.equal(Object.hasOwn(compareUserscriptMetadata(current,proposed),'pageReview'),false);
});

test('distinct scripts report differing fragments only for exact absolute dependency addresses',async()=>{
 const {compareUserscriptMetadata}=await import('../src/workshop/script-metadata.js');
 const script=(name,...urls)=>'// ==UserScript==\n// @name '+name+'\n'+urls.map(url=>'// @require '+url).join('\n')+'\n// ==/UserScript==';
 const first=script('Current','./shared.js#sha256=a','https://cdn.example.invalid/shared.js?token=fixture#sha256=original',
   'http://modules.example.invalid/same.js#v1','https://bad:login@safe.example.invalid/foo.js#first');
 const second=script('Different','https://cdn.example.invalid/shared.js?token=fixture#sha256=replacement',
   './shared.js#sha256=b','http://modules.example.invalid/same.js#v1','https://bad:login@safe.example.invalid/foo.js#second');
 const report=compareUserscriptMetadata(first,second);
 assert.deepEqual(report.requireFragmentReview,{count:1,rows:[{current:2,proposed:1}]});
 assert.doesNotMatch(JSON.stringify(report.requireFragmentReview),/https|token|original|replacement/);
 assert.equal(compareUserscriptMetadata(first,second.replace('Different','Current')).requireFragmentReview,undefined);
 assert.equal(compareUserscriptMetadata(first,second.replace('token=fixture','token=changed')).requireFragmentReview,undefined);
});

test('compares single canonical SHA-256 pins without guessing multi-pin or malformed fragments',async()=>{
  const {compareUserscriptMetadata}=await import('../src/workshop/script-metadata.js');
  const first=Buffer.alloc(32,171),second=Buffer.alloc(32,197);
  const before='sha256='+first.toString('hex').toUpperCase();
  const same='sha256-'+first.toString('base64');
  const changed='sha256-'+second.toString('base64');
  const addr='https://example.invalid/lib.js?private=literal';
  const header=(name,fragment,address=addr)=>[
    '// ==UserScript==','// @name '+name,'// @require '+address+(fragment===null?'':'#'+fragment),'// ==/UserScript==',
  ].join('\n');
  const diff=(prior,next)=>compareUserscriptMetadata(header('Before',prior),header('After',next)).requireFragmentReview;
  const result=[
    [before,same,'same-sha256'],[before,changed,'different-sha256'],[before,null,'proposed-no-fragment'],
    [null,changed,'current-no-fragment'],[before,'',undefined],[before,changed+';'+same,undefined],
    [before,'sha384='+'a'.repeat(96),undefined],[before,'sha256-'+first.toString('base64').slice(0,-2)+'9=',undefined]
  ];
  for(const [prior,next,checksum] of result){
    const tested=diff(prior,next);
    assert.deepEqual(tested,{count:1,rows:[{current:1,proposed:1,...(checksum?{checksum}:{})}]});
    assert.doesNotMatch(JSON.stringify(tested),/https|private=|sha256=/);
  }
  const duplicates=header('After',same).replace('// ==/UserScript==','// @require '+addr+'#'+changed+'\n// ==/UserScript==');
  assert.deepEqual(compareUserscriptMetadata(header('Before',before),duplicates).requireFragmentReview,
    {count:1,rows:[{current:1,proposed:1}]});
  assert.equal(compareUserscriptMetadata(header('Before',before),header('After',changed,addr+'-other')).requireFragmentReview,undefined);
});
