const test=require('node:test');
const assert=require('node:assert/strict');
const core=import('../src/workshop/greasy-fork-catalog.mjs');

test('Greasy Fork search only encodes one explicit query and constructs safe listing URLs',async()=>{
  const {catalogRows,catalogUrl}=await core;
  const url=catalogUrl('  images + & #2  ');
  assert.equal(url.origin,'https://api.greasyfork.org');
  assert.equal(url.pathname,'/en/scripts.json');
  assert.deepEqual([...url.searchParams],[['q','images + & #2']]);
  assert.throws(()=>catalogUrl('x'),/2 to 80/);
  const seed={id:42,name:'<script> café \u202e',description:'Visible',version:'2',users:[{name:'Author'}],url:'javascript:bad',code_url:'https://example.invalid/code'};
  assert.deepEqual(catalogRows([seed,{...seed,name:'duplicate'},{...seed,id:'42'}]),[{
    id:42,name:'<script> café',description:'Visible',version:'2',authors:['Author'],url:'https://greasyfork.org/en/scripts/42'
  }]);
  assert.equal(catalogRows(Array.from({length:20},(_,i)=>({...seed,id:i+1}))).length,12);
});

test('Greasy Fork reads bounded JSON without cookies, referrals, redirects or automatic retry',async()=>{
  const {searchCatalog}=await core;
  const call=body=>async (url,options)=>{
    assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');
    assert.equal(options.referrerPolicy,'no-referrer');assert.equal(options.cache,'no-store');
    assert.equal(url.hostname,'api.greasyfork.org');
    return body;
  };
  const json=(body)=>new Response(body,{headers:{'Content-Type':'application/json'}});
  assert.deepEqual(await searchCatalog('test',call(json('[]'))),[]);
  await assert.rejects(searchCatalog('test',call(new Response('<h1>Challenge</h1>'))),/did not return JSON/);
  await assert.rejects(searchCatalog('test',call(new Response('',{status:429}))),/limiting searches/);
  await assert.rejects(searchCatalog('test',call(json(new Uint8Array(256*1024+1)))),/too large/);
  await assert.rejects(searchCatalog('test',call(json('{"fake":1}'))),/listing array/);
  await assert.rejects(searchCatalog('test',call(json('[{"id":"test","name":"Fake"}]'))),/usable listing/);
});
