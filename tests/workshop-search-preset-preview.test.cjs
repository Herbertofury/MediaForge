const assert=require('node:assert/strict');
const test=require('node:test');
const parser=import('../src/workshop/search-preset-preview.mjs');
const encode=value=>new TextEncoder().encode(JSON.stringify(value)).buffer;

test('SearchJumper preview is bounded and distinguishes shape from advanced behavior',async()=>{
  const {inspectSearchPresetCollection,MAX_PRESET_BYTES}=await parser;
  const inputs=[
    {name:'Duplicate name',url:'https://example.invalid/s?q=%s&fixed=yes',icon:'https://not-contacted.invalid/a'},
    {name:'Duplicate name',url:'https://manual.invalid/path'},
    {name:'Form fill',url:'https://example.invalid/#p{input=%s}'},
    {name:'Context',url:'https://example.invalid/?q=%s&src=%u'},
    {name:'Bytes',url:'https://example.invalid/?q=%s&image=%b'},
    {name:'Header',url:'https://example.invalid/?q=%s',headers:{authorization:'secret-fixture'}},
    {name:'Plain HTTP',url:'http://example.invalid/?q=%s'},
    {name:'Local',url:'https://127.0.0.1/?q=%s'},
    {name:'Ambiguous',url:'https://example.invalid/?q=%s&%71=fixed'},
    {name:'Hidden destination',url:'https://user:secret-fixture@example.invalid/?q=%s'},
    {name:'Not a URL',url:null},
    {name:'Invalid shape',url:'https://example.invalid/\r?q=%s'},
  ];
  const result=inspectSearchPresetCollection(encode([{type:'General',sites:inputs},{type:'Images',selectImg:true,sites:[{name:'Image mode',url:'https://example.invalid/?q=%s'}]}]));
  assert.deepEqual(result.counts,{keyword:1,bookmark:1,advanced:9,invalid:2});
  assert.deepEqual(result.rows.slice(0,2),[
    {index:1,group:'General',name:'Duplicate name',state:'keyword',host:'example.invalid'},
    {index:2,group:'General',name:'Duplicate name',state:'bookmark',host:'manual.invalid'}
  ]);
  assert.doesNotMatch(JSON.stringify(result),/secret-fixture|not-contacted|https:|fixed=yes|#p/);
  assert.equal(inspectSearchPresetCollection(encode({sites:inputs})).status,'expected-groups');
  assert.equal(inspectSearchPresetCollection(new Uint8Array([0xff]).buffer).status,'invalid-json');
  assert.equal(inspectSearchPresetCollection(new ArrayBuffer(MAX_PRESET_BYTES+1)).status,'too-large');
  assert.equal(inspectSearchPresetCollection(encode([{sites:Array(1201).fill(null)}])).status,'too-many');
});

test('only exact recognized imports can construct normal search targets',async()=>{
  const {knownPresetTarget,inspectSearchPresetCollection}=await parser;
  const templates=[
    'https://www.google.com/search?q=%s','https://www.google.com/search?q=%s&token=private',
    'https://www.google.com/other?q=%s','https://unknown.invalid/search?q=%s'
  ];
  const rows=inspectSearchPresetCollection(encode([{sites:templates.map(url=>({name:'same label',url}))}])).rows;
  assert.deepEqual(rows.map(row=>row.provider),['google',undefined,undefined,undefined]);
  const words='r\u00e9sum\u00e9 + & % #360';
  assert.deepEqual([...new URL(knownPresetTarget('google',words)).searchParams],[['q',words]]);
  assert.equal(knownPresetTarget('toString',words),null);
  assert.equal(knownPresetTarget('google','x'.repeat(241)),null);
  assert.equal(knownPresetTarget('google','  '),null);
});
