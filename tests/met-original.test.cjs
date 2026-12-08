'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { metObjectId, metPublicOriginal } = require('../src/media-classifier.js');
const { getMetOriginal } = require('../src/background.js');

const page = 'https://www.metmuseum.org/art/collection/search/56353';
const data = {
  objectID: 56353, objectURL: page, isPublicDomain: true, title: 'The Great Wave',
  primaryImage: 'https://images.metmuseum.org/CRDImages/as/original/DP141067.jpg',
  primaryImageSmall: 'https://images.metmuseum.org/CRDImages/as/web-large/DP141067.jpg'
};

test('Met accepts only the museum collection page and exact public-domain record', () => {
  assert.equal(metObjectId(page), 56353);
  assert.equal(metPublicOriginal(page,data).url,data.primaryImage);
  for (const badPage of [
    'https://www.metmuseum.org.invalid/art/collection/search/56353',
    'https://www.metmuseum.org:8080/art/collection/search/56353',
    'http://www.metmuseum.org/art/collection/search/56353',
    'https://www.metmuseum.org/art/collection/search/056353',
    'https://name@www.metmuseum.org/art/collection/search/56353',
  ]) assert.equal(metObjectId(badPage),0);
  for (const changes of [
    { objectID: 12 }, { isPublicDomain: false }, { isPublicDomain: 'true' },
    { objectURL: page+'9' }, { primaryImage: data.primaryImageSmall },
    { primaryImage: data.primaryImage.replace('images.metmuseum.org','other.invalid') },
    { primaryImage: data.primaryImage+'?size=small' }, { primaryImage: '' },
  ]) assert.equal(metPublicOriginal(page,{...data,...changes}),null);
});

test('Met uses a fixed credential-free API and refuses incorrect or oversized results', async () => {
  const json = (body, status=200) => new Response(body,{status,headers:{'Content-Type':'application/json'}});
  let calls=0;
  const item=await getMetOriginal(page,async(url,options)=>{
    calls++;
    assert.equal(url,'https://collectionapi.metmuseum.org/public/collection/v1/objects/56353');
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    assert.ok(options.signal instanceof AbortSignal);
    return json(JSON.stringify(data));
  });
  assert.equal(calls,1);
  assert.equal(item.url,data.primaryImage);
  await assert.rejects(getMetOriginal(page,async()=>json('denied',403)),/could not verify/);
  await assert.rejects(getMetOriginal(page,async()=>json('x'.repeat(256*1024+1))),/exceeded/);
  await assert.rejects(getMetOriginal(page,async()=>json('{broken')),/unreadable/);
});
