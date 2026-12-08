const test = require('node:test');
const assert = require('node:assert/strict');
const X = require('../src/x-media.js');

test('chooses highest visual quality before bitrate', () => {
  const best = X.chooseBestVariant([
    { content_type:'video/mp4', bitrate:4000000, url:'https://video.twimg.com/ext_tw_video/1/pu/vid/640x360/a.mp4' },
    { content_type:'video/mp4', bitrate:2000000, url:'https://video.twimg.com/ext_tw_video/1/pu/vid/1280x720/b.mp4' },
    { content_type:'application/x-mpegURL', url:'https://video.twimg.com/a.m3u8' }
  ]);
  assert.match(best.url, /1280x720/);
  assert.equal(best.width, 1280);
  assert.equal(best.height, 720);
});

test('upgrades X photos to original resolution URL', () => {
  const url = X.originalPhotoUrl('https://pbs.twimg.com/media/ABC123.jpg?name=small');
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('name'), 'orig');
  assert.equal(parsed.searchParams.get('format'), 'jpg');
  assert.equal(parsed.pathname, '/media/ABC123');
});

test('collects photo, video and animated gif from nested X payload', () => {
  const media = [
    { type:'photo', media_key:'3_photo', media_url_https:'https://pbs.twimg.com/media/PIC.png?name=small', original_info:{width:2048,height:1365} },
    { type:'video', media_key:'7_video', media_url_https:'https://pbs.twimg.com/ext_tw_video_thumb/111/pu/img/v.jpg', video_info:{ duration_millis:5000, variants:[
      {content_type:'video/mp4',bitrate:832000,url:'https://video.twimg.com/ext_tw_video/111/pu/vid/640x360/a.mp4'},
      {content_type:'video/mp4',bitrate:2176000,url:'https://video.twimg.com/ext_tw_video/111/pu/vid/1280x720/b.mp4'}
    ]}},
    { type:'animated_gif', media_key:'16_gif', media_url_https:'https://pbs.twimg.com/tweet_video_thumb/222/x.jpg', video_info:{ variants:[
      {content_type:'video/mp4',bitrate:0,url:'https://video.twimg.com/tweet_video/222/anim.mp4'}
    ]}}
  ];
  const json = {
    data: {
      tweet: {
        rest_id: '1234567890123456789',
        core: { user_results: { result: { legacy: { screen_name: 'tester' } } } },
        legacy: { extended_entities: { media } }
      }
    }
  };
  const out = X.collectMedia(json);
  assert.equal(out.length, 3);
  assert.equal(out.find(x=>x.type==='photo').url.includes('name=orig'), true);
  assert.match(out.find(x=>x.type==='video').url, /1280x720/);
  assert.equal(out.find(x=>x.type==='gif').ext, 'mp4');
  assert.equal(out.every(x=>x.handle==='tester'), true);
});

test('rejects non-twimg video variants', () => {
  assert.equal(X.normalizeVideoVariant({content_type:'video/mp4',url:'https://evil.example/video.mp4'}), null);
});

test('normalizes legacy X photo size suffixes without corrupting format or identity', () => {
  for (const size of ['small','large','orig','thumb','medium']) {
    const raw=`https://pbs.twimg.com/media/ABC123.jpg:${size}`;
    const parsed=new URL(X.originalPhotoUrl(raw));
    assert.equal(parsed.pathname,'/media/ABC123');
    assert.equal(parsed.searchParams.get('format'),'jpg');
    assert.equal(parsed.searchParams.get('name'),'orig');
    assert.equal(X.mediaKey(raw),'ABC123');
    assert.equal(X.fileExt(raw,'bin'),'jpg');
  }
});

test('legacy photo normalization keeps query format precedence and stays scoped', () => {
  const u=new URL(X.originalPhotoUrl('https://pbs.twimg.com/media/ABC123.jpg:large?format=png&name=small'));
  assert.equal(u.searchParams.get('format'),'png');
  assert.equal(X.mediaKey('https://example.com/media/ABC123.jpg:large'),'ABC123.jpg:large');
  assert.equal(X.fileExt('https://example.com/media/ABC123.jpg:large','bin'),'bin');
  assert.equal(X.mediaKey('https://pbs.twimg.com/media/ABC123.jpg:custom'),'ABC123.jpg:custom');
});

for (const richFirst of [true, false]) {
  test(`duplicate video records preserve known duration (rich first: ${richFirst})`, () => {
    const entity = (duration, resolution) => ({
      type: 'video', media_key: '7_shared',
      video_info: { ...(duration ? { duration_millis: duration } : {}), variants: [{
        content_type: 'video/mp4',
        url: `https://video.twimg.com/ext_tw_video/123456/pu/vid/${resolution}/clip.mp4`
      }] }
    });
    const rich = entity(5000, '640x360');
    const sparse = entity(0, '1280x720');
    const nodes = (richFirst ? [rich, sparse] : [sparse, rich]).map(media => ({
      rest_id: '123456789', legacy: { extended_entities: { media: [media] } }
    }));
    const out = X.collectMedia(nodes);
    assert.equal(out.length, 1);
    assert.equal(out[0].durationMs, 5000);
    assert.equal(out[0].variants.length, 2);
    assert.match(out[0].url, /1280x720/);
  });
}

for (const richFirst of [true, false]) {
  test(`duplicate photos retain discovered original dimensions (rich first: ${richFirst})`, () => {
    const sparse = { type: 'photo', media_key: '3_photo', media_url_https: 'https://pbs.twimg.com/media/PHOTO.jpg' };
    const rich = { ...sparse, original_info: { width: 2048, height: 1365 } };
    const records = (richFirst ? [rich, sparse] : [sparse, rich]).map(photo => ({
      rest_id: '123456789', legacy: { entities: { media: [photo] } }
    }));
    const out = X.collectMedia(records);
    assert.equal(out.length, 1);
    assert.equal(out[0].width, 2048);
    assert.equal(out[0].height, 1365);
    assert.equal(X.qualityLabel(out[0]), '2048×1365');
    assert.equal(new URL(out[0].url).searchParams.get('name'), 'orig');
  });
}

test('photo enrichment keeps dimension pairs and never downgrades known size', () => {
  const photos = [
    { width: 640, height: 480 }, { width: 2048, height: 1365 },
    { width: 1280, height: 720 }, { width: 9999, height: 0 }
  ].map(original_info => ({
    type: 'photo', media_key: '3_photo', original_info,
    media_url_https: 'https://pbs.twimg.com/media/PHOTO.jpg'
  }));
  const out = X.collectMedia({ rest_id: '123456789', entities: { media: photos } });
  assert.equal(out.length, 1);
  assert.deepEqual([out[0].width, out[0].height], [2048, 1365]);
});

test('duplicate video URLs retain richer quality evidence regardless of discovery order', () => {
  const sparse = { content_type: 'video/mp4', url: 'https://video.twimg.com/quality.mp4' };
  const rich = { ...sparse, width: 1920, height: 1080, bitrate: 4000000 };
  const other = { content_type: 'video/mp4', url: 'https://video.twimg.com/other.mp4', width: 640, height: 360, bitrate: 500000 };
  for (const list of [[sparse, other, rich], [rich, other, sparse]]) {
    const best = X.chooseBestVariant(list);
    assert.equal(best.url, rich.url);
    assert.equal(best.width, 1920); assert.equal(best.height, 1080);
    const media = X.normalizeMediaEntity({ type: 'video', video_info: { variants: list.slice(0, 2) }, media_info: { variants: list.slice(2) } }, { tweetId: '123456', handle: 'test' }, 1);
    assert.equal(media.url, rich.url);
    assert.equal(media.variants.length, 2);
    assert.equal(media.variants[0].bitrate, 4000000);
  }
});

test('GIF fallback is ordered and cannot cross to a different X attachment', () => {
  const main='https://video.twimg.com/ext_tw_video/12345678/pu/vid/1920x1080/recent.mp4';
  const fallback='https://video.twimg.com/ext_tw_video/12345678/pu/vid/640x360/play';
  const unrelated='https://video.twimg.com/ext_tw_video/12345679/pu/vid/1920x1080/other.mp4';
  const playlist='https://video.twimg.com/ext_tw_video/12345678/main.m3u8';
  const record={variants:[{url:unrelated},{url:fallback,contentType:'video/mp4'},{url:playlist,contentType:'video/mp4'}]};
  assert.deepEqual(X.gifSourceCandidates(main,record),[main,fallback]);
  assert.equal(X.xVideoAsset('https://pbs.twimg.com/tweet_video_thumb/GifAsset_1.jpg'),'tweet_video:GifAsset_1');
  assert.equal(X.xVideoAsset('https://video.twimg.com/tweet_video/GifAsset_1.mp4'),'tweet_video:GifAsset_1');
  assert.equal(X.gifConvertible({type:'video',url:'https://example.test/direct',mime:'video/webm'}),true);
  assert.equal(X.gifConvertible({type:'video',url:playlist,mime:'video/mp4'}),false);
  assert.equal(X.gifConvertible({type:'gif',url:'https://example.test/poster.gif'}),false);
  assert.equal(X.gifConvertible({type:'video',url:'https://example.test/video.mp4',nonDownloadable:true}),false);
});

test('enriched records change fingerprint even when the preferred URL stays the same', () => {
  const base={tweetId:'12345678',type:'video',key:'video',url:'https://video.twimg.com/ext_tw_video/12345678/pu/vid/1920x1080/one.mp4',variants:[
    {url:'https://video.twimg.com/ext_tw_video/12345678/pu/vid/1920x1080/one.mp4'}
  ]};
  const update={...base,variants:[...base.variants,{url:'https://video.twimg.com/ext_tw_video/12345678/pu/vid/640x360/two.mp4'}]};
  const combined=X.mergeRecord(base,update);
  assert.equal(combined.url,base.url);
  assert.notEqual(X.mediaFingerprint(combined),X.mediaFingerprint(base));
  assert.equal(X.mergeRecord(combined,base).variants.length,2);
  assert.equal(X.normalizeMediaEntity({type:'animated_gif',media_url_https:'https://pbs.twimg.com/tweet_video_thumb/onlyposter.jpg'},{tweetId:'12345678'},1),null);
});


test('X preserves direct post authors across sparse duplicate entities and new renditions', () => {
  const media = (id, size='640x360') => ({type:'video', media_key:'7_wire', video_info:{variants:[
    {content_type:'video/mp4',url:'https://video.twimg.com/ext_tw_video/'+id+'/pu/vid/'+size+'/test.mp4'}
  ]}});
  const known = {rest_id:'123456789',user:{screen_name:'ActualAuthor'},
    legacy:{id_str:'123456789', extended_entities:{media:[media('7777777')]}}};
  const sparse = {rest_id:'123456789',legacy:{id_str:'123456789',extended_entities:{media:[media('7777777','1280x720')]}}};
  for(const input of [[known,sparse],[sparse,known]]){
    const [record]=X.collectMedia(input);
    assert.equal(record.handle,'ActualAuthor');
    assert.equal(record.xAuthor,'ActualAuthor');
    assert.equal(record.variants.length,2);
    assert.match(record.url,/1280x720/);
  }
  const authorOnlyUpdate={...sparse,user:{screen_name:'ActualAuthor'}};
  const [unknown]=X.collectMedia(sparse), [enriched]=X.collectMedia(authorOnlyUpdate);
  assert.notEqual(X.mediaFingerprint(unknown),X.mediaFingerprint(enriched));
  assert.equal(X.collectMedia({...known,user:{screen_name:'x'}})[0].xAuthor,'x');
});

test('X does not assign a reposted attachment or a nested other post to the enclosing author', () => {
  const photo={type:'photo',media_key:'3_shared',media_url_https:'https://pbs.twimg.com/media/Test.jpg'};
  const base={rest_id:'999991234',user:{screen_name:'Creator'},
    legacy:{extended_entities:{media:[{...photo,source_status_id_str:'999999999'}]}}};
  const inner={rest_id:'999999999',user:{screen_name:'Other'},
    legacy:{extended_entities:{media:[photo]}}};
  const records=X.collectMedia({...base,quoted_status_result:{result:inner}});
  assert.equal(records.length,2);
  const copy=records.find(r=>r.tweetId==='999991234');
  assert.equal(copy.xForeignPostId,'999999999');
  assert.equal(copy.xAuthor,null);
  assert.equal(copy.handle,'x');
  assert.equal(records.find(r=>r.tweetId==='999999999').xAuthor,'Other');
  const [unknownInner]=X.collectMedia({rest_id:'999991234',user:{screen_name:'Creator'},
    quoted_status_result:{result:{...inner,user:undefined}}});
  assert.equal(unknownInner.xAuthor,null);
});

test('conflicting explicit authors are not promoted by an additional sparse observation', () => {
  const media={type:'photo',media_key:'3_conflict',media_url_https:'https://pbs.twimg.com/media/Conflict.jpg'};
  const post=handle=>({rest_id:'12345678',user:{screen_name:handle},legacy:{entities:{media:[media]}}});
  const [rec]=X.collectMedia([post('First'),post('Second'),post(null)]);
  assert.equal(rec.xAuthorAmbiguous,true);
  assert.equal(rec.xAuthor,null);
  assert.equal(rec.handle,'x');
  assert.equal(X.mergeRecord(rec,X.collectMedia(post('First'))[0]).xAuthor,null);
});

test('the two shipped X parser worlds have identical behavior and bytes', () => {
  const fs=require('node:fs');
  assert.deepEqual(fs.readFileSync(require.resolve('../src/x-media-page.js')),
    fs.readFileSync(require.resolve('../src/x-media.js')));
});


test('creator quick filter is available only for a real X or Twitter profile media tab',()=>{
  assert.equal(X.creatorMediaHandle('https://x.com/Mixed_CASE/media?ref=fixture'),'mixed_case');
  assert.equal(X.creatorMediaHandle('https://mobile.twitter.com/author/media/'),'author');
  for(const url of ['/author/media','https://x.com/author/likes','https://x.com/i/media',
      'https://x.com/author/media/extra','https://x.com:8443/author/media',
      'https://x.com.evil.test/author/media','https://user@x.com/author/media',
      'http://x.com/author/media','https://x.com/%61uthor/media']) {
    assert.equal(X.creatorMediaHandle(url),null,url);
  }
});

test('creator batch matches observed post and explicit author, not filename or page URL',()=>{
  const own={type:'video',url:'https://video.twimg.com/ext_tw_video/12345678/pu/vid/1920x1080/source.mp4',
    tweetId:'123456789',xAuthor:'Creator',xObservedPost:{id:'123456789',author:'CREATOR'}};
  assert.equal(X.confirmedCreatorVideo(own,'creator'),true);
  assert.equal(X.confirmedCreatorVideo({...own,type:'gif'},'creator'),true);
  for(const change of [{xAuthor:null},{xAuthor:'Other'},{xAuthorAmbiguous:true},{xForeignPostId:'987654321'},
     {xObservedPost:undefined},{xObservedPost:{id:'987654321',author:'Creator'}},{xObservedPost:{id:'123456789',author:'Other'}},
     {tweetId:'none'},{nonDownloadable:true},{type:'photo'},{url:'https://elsewhere.example/source.mp4'},
     {url:'https://video.twimg.com/live.m3u8',variants:{}}]){
    assert.equal(X.confirmedCreatorVideo({...own,pageUrl:'https://x.com/Creator/media',handle:'Creator',...change},'creator'),false);
  }
});

test('selects the best observed source only within the same attachment',()=>{
 const root='https://video.twimg.com/ext_tw_video/';
 const small=root+'12345678/pu/vid/640x360/a.mp4';
 const large=root+'12345678/pu/vid/1920x1080/b.mp4';
 const foreign=root+'99999999/pu/vid/3840x2160/c.mp4';
 const r={type:'video',url:small,width:640,height:360,variants:[{url:foreign},{url:large},{url:small}],xAuthor:'owner'};
 assert.deepEqual(X.gifSourceCandidates(small,r),[large,small]);
 const selected=X.bestObservedRecord(r);
 assert.equal(selected.url,large);
 assert.deepEqual([selected.width,selected.height,selected.xAuthor],[1920,1080,'owner']);
 assert.equal(r.url,small);
 const external={...r,url:'https://example.test/video.mp4'};
 assert.equal(X.bestObservedRecord(external),external);
});

test('requests the original known X photo rather than its thumbnail',()=>{
 const small={type:'image',url:'https://pbs.twimg.com/media/Fixture.png?format=png&name=small'};
 const original=X.bestObservedRecord(small);
 assert.equal(new URL(original.url).searchParams.get('name'),'orig');
 assert.equal(new URL(original.url).searchParams.get('format'),'png');
 assert.match(small.url,/name=small/);
 const external={type:'image',url:'https://example.test/media/Fixture.png?name=small'};
 assert.equal(X.bestObservedRecord(external),external);
});

test('original photo rule does not rewrite avatars, posters, or ambiguous requesting URLs', () => {
  for (const raw of [
    'https://pbs.twimg.com/profile_images/123/face_normal.jpg',
    'https://pbs.twimg.com/ext_tw_video_thumb/456/pu/img/poster.jpg',
    'https://pbs.twimg.com/media/',
    'https://pbs.twimg.com/media/nested/asset.jpg',
    'https://alice@pbs.twimg.com/media/photo.jpg',
    'https://pbs.twimg.com:8443/media/photo.jpg'
  ]) {
    assert.equal(X.originalPhotoUrl(raw), null, raw);
    const row = {type:'image',url:raw};
    assert.equal(X.bestObservedRecord(row), row, raw);
  }
  const raw = 'https://pbs.twimg.com/media/AbC_123-456.png?name=4096x4096&client=fixture';
  const original = new URL(X.originalPhotoUrl(raw));
  assert.equal(original.pathname, '/media/AbC_123-456');
  assert.equal(original.searchParams.get('format'), 'png');
  assert.equal(original.searchParams.get('name'), 'orig');
  assert.equal(original.searchParams.get('client'), 'fixture');
});