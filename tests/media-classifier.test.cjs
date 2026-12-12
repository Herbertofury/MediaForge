const test=require('node:test');
const assert=require('node:assert/strict');
const C=require('../src/media-classifier.js');

test('smart classifier keeps real content and hides common page junk without deleting records',()=>{
  const page={hostname:'example.com'};
  const photo=C.classifyMediaRecord({type:'photo',url:'https://cdn.example.com/gallery/original-sunset.jpg',width:2400,height:1600,sizeBytes:1800000,source:'img',title:'Sunset photo'},page);
  const icon=C.classifyMediaRecord({type:'photo',url:'https://example.com/assets/favicon-icon.png',width:32,height:32,sizeBytes:2400,source:'img'},page);
  const ad=C.classifyMediaRecord({type:'photo',url:'https://ads.example.com/campaign/sponsored-banner.jpg',width:728,height:90,source:'stylesheet'},page);
  const pixel=C.classifyMediaRecord({type:'photo',url:'https://tracker.example.com/pixel.gif',width:1,height:1,sizeBytes:43,source:'network'},page);
  assert.equal(photo.likelyContent,true);
  assert.equal(icon.likelyContent,false);
  assert.equal(ad.bucket,'promo');
  assert.equal(pixel.bucket,'tracker');
});

test('provider awareness recognizes YouTube and Spotify media',()=>{
  assert.equal(C.providerForHost('music.youtube.com'),'youtube');
  assert.equal(C.providerForHost('open.spotify.com'),'spotify');
  const yt=C.classifyMediaRecord({type:'video',url:'https://www.youtube.com/watch?v=abc',streamingPage:true,nonDownloadable:true,source:'provider:youtube',provider:'youtube'},{});
  const sp=C.classifyMediaRecord({type:'audio',url:'https://open.spotify.com/track/abc',streamingPage:true,nonDownloadable:true,source:'provider:spotify',provider:'spotify'},{});
  assert.equal(yt.likelyContent,true);
  assert.equal(sp.likelyContent,true);
});


test('X smart view strongly prefers post media over site chrome, sports promos, and avatars',()=>{
  const page={hostname:'x.com'};
  const post=C.classifyMediaRecord({type:'photo',url:'https://pbs.twimg.com/media/GzABC?format=jpg&name=orig',width:1965,height:1005,source:'x-fast-dom',provider:'x',xPostMedia:true,inArticle:true,contentPriority:1380,semanticRegion:'x-post'},page);
  const sports=C.classifyMediaRecord({type:'photo',url:'https://ton.twimg.com/twitter-assets/sports-product/leagues/nfl.png',width:512,height:512,source:'inline-css',provider:'x',xSiteChrome:true,semanticRegion:'sidebar'},page);
  const avatar=C.classifyMediaRecord({type:'photo',url:'https://pbs.twimg.com/profile_images/123/avatar_normal.jpg',width:512,height:512,source:'img',provider:'x',xAvatar:true,inArticle:true},page);
  assert.equal(post.likelyContent,true);
  assert.equal(post.bucket,'content');
  assert.equal(sports.likelyContent,false);
  assert.equal(sports.bucket,'ui');
  assert.equal(avatar.likelyContent,false);
  assert.equal(avatar.bucket,'avatar');
  assert.ok(post.score > sports.score + 100);
});

test('adaptive manifests and individual fragments are not complete files',()=>{
  assert.equal(C.adaptiveSourceKind({url:'https://x.test/movie%2Empd?signature=a.b'}),'DASH');
  assert.equal(C.adaptiveSourceKind({url:'https://x.test/video.M3U8'}),'HLS');
  assert.equal(C.adaptiveSourceKind({url:'https://x.test/chunk.m4s'}),'stream segment');
  assert.equal(C.adaptiveSourceKind({url:'https://x.test/source',mime:'Application/DASH+XML; charset=UTF-8'}),'DASH');
  assert.equal(C.directMediaIssue({url:'https://x.test/movie.webm?name=x.mpd'}),'');
  assert.equal(C.directMediaIssue({url:'https://x.test/standalone.ts'}),'');
  assert.equal(C.directMediaIssue({url:'blob:https://x.test/00'}),'');
  assert.match(C.directMediaIssue({url:'https://x.test/stream.mpd'}),/not a complete media file/);
});

test('Commons original needs a matching file title, trusted host, and canonical bytes path',()=>{
  const {commonsOriginal}=require('../src/media-classifier.js');
  const page='https://commons.wikimedia.org/wiki/File:Fish_movie.webm';
  const src='https://upload.wikimedia.org/wikipedia/commons/6/6f/Fish_movie.webm';
  assert.deepEqual(commonsOriginal(page,src+'?utm_source=commons.wikimedia.org&utm_campaign=index&utm_content=original'),{
    type:'video',ext:'webm',url:src,filename:'Fish_movie.webm',original:true,
    provider:'wikimedia-commons',source:'provider:commons-original'
  });
  for(const bad of [
    src.replace('/commons/','/commons/transcoded/'),
    src.replace('Fish_movie','Other'),
    src.replace('/6/6f/','/6/7a/'),
    src.replace('upload.wikimedia.org','upload.wikimedia.org.example.net'),
    src.replace('https://','http://'),
    src.replace('https://','https://token@'),
    src+'?signature=unknown',
    src.replace('Fish_movie','Fish%2Fmovie'),
  ])assert.equal(commonsOriginal(page,bad),null,bad);
  assert.equal(commonsOriginal(page.replace('/wiki/File:', '/wiki/Category:'),src),null);
  assert.equal(commonsOriginal(page.replace('commons.wikimedia.org','example.net'),src),null);
});


test('Commons File page fragments are never downloadable media',()=>{
  const {directMediaIssue,zipSourceIssue}=require('../src/media-classifier.js');
  const page='https://commons.wikimedia.org/wiki/File:Photo.jpg#/maplink/0';
  const original='https://upload.wikimedia.org/wikipedia/commons/6/6f/Photo.jpg';
  assert.match(directMediaIssue({url:page,type:'photo',original:true}),/description page/);
  assert.match(zipSourceIssue({url:page,type:'photo'}),/description page/);
  assert.equal(directMediaIssue({url:original,type:'photo',original:true}),'');
  assert.equal(directMediaIssue({url:'https://example.net/wiki/File:Photo.jpg',type:'photo'}),'');
});


test('Commons gallery thumbnail must be an observed thumbnail URL, not original bytes',()=>{
  const {commonsPreview}=require('../src/media-classifier.js');
  assert.equal(commonsPreview('https://thumb.wikimedia.org/wikipedia/commons/thumb/6/6f/fish.webm/960px-fish.webm.jpg'),true);
  assert.equal(commonsPreview('https://upload.wikimedia.org/wikipedia/commons/6/6f/fish.webm'),false);
  assert.equal(commonsPreview('https://else.invalid/wikipedia/commons/thumb/name.jpg'),false);
});

test('Commons exposes original MIDI note data without promoting its rendered audio',()=>{
  const {commonsOriginal}=require('../src/media-classifier.js');
  const page='https://commons.wikimedia.org/wiki/File:0_pulse.mid';
  const upload='https://upload.wikimedia.org/wikipedia/commons/5/55/0_pulse.mid';
  assert.equal(commonsOriginal(page,upload)?.type,'audio');
  assert.equal(commonsOriginal(page,upload)?.ext,'mid');
  assert.equal(commonsOriginal(page,upload.replace('/commons/','/commons/transcoded/')+'/0_pulse.mid.mp3'),null);
});

test('An English Wikipedia file page can name the shared Commons original, not a local upload',()=>{
  const {commonsOriginal,directMediaIssue}=require('../src/media-classifier.js');
  const page='https://en.wikipedia.org/wiki/File:The_Earth_seen_from_Apollo_17.jpg';
  const upload='https://upload.wikimedia.org/wikipedia/commons/9/97/The_Earth_seen_from_Apollo_17.jpg';
  assert.equal(commonsOriginal(page,upload+'?utm_source=en.wikipedia.org&utm_campaign=index&utm_content=original')?.url,upload);
  assert.equal(commonsOriginal(page,upload+'?utm_source=commons.wikimedia.org'),null);
  assert.equal(commonsOriginal(page,upload.replace('/commons/','/en/')),null);
  assert.equal(commonsOriginal(page.replace('en.wikipedia.org','en.wikipedia.org.example.com'),upload),null);
  assert.equal(commonsOriginal(page.replace('/wiki/File:','/wiki/'),upload),null);
  assert.match(directMediaIssue({url:page+'#/maplink/0',type:'photo'}),/description page/);
});

test('Archive revisions remain accessible in All but are not picked by Best content',()=>{
  const {commonsRevision,quickFilterPass}=require('../src/media-classifier.js');
  const archive='https://upload.wikimedia.org/wikipedia/commons/archive/9/97/20200925203543%21Earth.jpg';
  assert.equal(commonsRevision(archive),true);
  assert.equal(commonsRevision(archive.replace('upload.wikimedia.org','example.com')),false);
  assert.equal(commonsRevision(archive.replace('20200925203543%21','')),false);
  const rec={commonsRevision:true,_class:{likelyContent:true}};
  assert.equal(quickFilterPass(rec,'smart'),false);
  assert.equal(quickFilterPass(rec,'all'),true);
});

test('NASA originals require an explicit matching official detail link; derivatives never substitute',()=>{
  const {nasaDetailId,nasaOriginal,nasaPreview}=require('../src/media-classifier.js');
  const page='https://images.nasa.gov/details/as11-40-5874';
  const official='https://images-assets.nasa.gov/image/as11-40-5874/as11-40-5874~orig.jpg';
  const preview=official.replace('~orig','~thumb');
  assert.equal(nasaDetailId(page+'?q=old'),'as11-40-5874');
  assert.equal(nasaOriginal(page,[preview,official,official])?.url,official);
  assert.equal(nasaOriginal(page,[official,official.replace('.jpg','.tiff')]),null);
  for(const suspect of [preview,official.replace('/as11-40-5874~','/other~'),
    official.replace('https://','http://'),official.replace('images-assets.nasa.gov','images-assets.nasa.gov.example.org'),
    official+'?signature=no',official.replace('.jpg','.html'),official.replace('/image/','/audio/')]){
    assert.equal(nasaOriginal(page,[suspect]),null,suspect);
  }
  assert.equal(nasaOriginal(page.replace('/details/','/search/'),[official]),null);
  assert.equal(nasaPreview(preview,page),true);
  assert.equal(nasaPreview(official,page),false);
});

test('bounded raster headers report complete dimensions or no evidence',()=>{
  const {rasterDimensions}=require('../src/media-classifier.js');
  const png=Buffer.from('89504e470d0a1a0a0000000d494844520000078000000438','hex');
  assert.deepEqual(rasterDimensions(png),{width:1920,height:1080});
  assert.equal(rasterDimensions(png.subarray(0,22)),null);
  const gif=Buffer.from('4749463839618007'+'3804','hex');
  assert.deepEqual(rasterDimensions(gif),{width:1920,height:1080});
  const jpeg=Buffer.from('ffd8ffe000040000ffc00008080438078001','hex');
  assert.deepEqual(rasterDimensions(jpeg),{width:1920,height:1080});
  assert.equal(rasterDimensions(Buffer.from('ffd8ffe0ffff0000ffda','hex')),null);
  const webp=Buffer.from('524946461600000057454250565038580a000000000000007f0700370400','hex');
  assert.deepEqual(rasterDimensions(webp),{width:1920,height:1080});
  assert.equal(rasterDimensions(Buffer.from('<html>not an image</html>')),null);
});

test('reads AVIF dimensions only from the primary item and refuses ambiguous or truncated metadata',()=>{
  const {rasterDimensions}=require('../src/media-classifier.js');
  const nums=(...values)=>{const b=Buffer.alloc(values.length*4);values.forEach((v,i)=>b.writeUInt32BE(v,i*4));return b;};
  const box=(name,...fields)=>{
    const payload=Buffer.concat(fields);
    return Buffer.concat([nums(payload.length+8),Buffer.from(name,'ascii'),payload]);
  };
  const extent=(w,h)=>box('ispe',nums(0,w,h));
  function image({brand='avif',primaryProps=[0x82],transform,duplicate=false,wide=false}={}){
    const prop=Buffer.from(primaryProps);
    const build=(index,properties)=>Buffer.concat([wide?nums(index):Buffer.from([index>>>8,index&255]),Buffer.from([properties.length]),properties]);
    const primaryId=wide?0x10001:2;
    return Buffer.concat([
      box('ftyp',Buffer.from(brand),nums(0),Buffer.from(brand)),
      box('meta',nums(0),
        box('pitm',nums(wide?0x01000000:0),wide?nums(primaryId):Buffer.from([0,primaryId])),
        box('iprp',box('ipco',extent(120,80),extent(3840,2160),...(transform?[box(transform,Buffer.from([0]))]:[])),
          box('ipma',nums(wide?0x01000000:0,duplicate?3:2),build(1,Buffer.from([1])),build(primaryId,prop),...(duplicate?[build(primaryId,prop)]:[])))),
    ]);
  }
  const plain=image();
  assert.deepEqual(rasterDimensions(plain),{width:3840,height:2160});
  assert.deepEqual(rasterDimensions(image({wide:true})),{width:3840,height:2160});
  for(const reject of [plain.subarray(0,-1),image({brand:'avis'}),image({brand:'mp42'}),
    image({primaryProps:[3]}),image({primaryProps:[1,2]}),image({duplicate:true}),
    image({primaryProps:[2,3],transform:'irot'}),image({primaryProps:[]})]){
    assert.equal(rasterDimensions(reject),null);
  }
});

test('explicitly identified responsive previews remain manually accessible',()=>{
  const {quickFilterPass}=require('../src/media-classifier.js');
  const preview={type:'photo',responsivePreview:true,_class:{likelyContent:true}};
  assert.equal(quickFilterPass(preview,'smart'),false);
  assert.equal(quickFilterPass(preview,'all'),true);
  assert.equal(quickFilterPass(preview,'photos'),true);
  assert.equal(quickFilterPass({type:'photo',responsivePreview:false,_class:{likelyContent:true}},'smart'),true);
});

test('discovery shares URL parsing without changing provider and stream precedence',()=>{
  const {discoverySourceKind,commonsFilePage,commonsRevision,nasaDerivative,adaptiveSourceKind}=require('../src/media-classifier.js');
  const nasa='https://images.nasa.gov/details/fixture';
  const plain='https://example.test/media';
  const urls=[
    'https://commons.wikimedia.org/wiki/File:Example.m3u8',
    'https://en.wikipedia.org/wiki/File:Example.svg',
    'https://wiki.example/wiki/File:Example.m3u8',
    'https://user@commons.wikimedia.org/wiki/File:Example.png',
    'https://upload.wikimedia.org/wikipedia/commons/archive/a/ab/20200925203543%21Example.jpg',
    'https://images-assets.nasa.gov/video/fixture/fixture~preview.mp4',
    'https://images-assets.nasa.gov/video/fixture/fixture~orig.mp4',
    'https://images-assets.nasa.gov/video/fixture/fixture~preview.mp4?opaque=true',
    'https://user@images-assets.nasa.gov/video/fixture/fixture~preview.mp4',
    'https://example.test/live%2Em3u8?q=raw',
    'https://example.test/%FFfile.mpd#x',
    'https://example.test/fragment.m4s',
    'https://example.test/video.mp4',
    'data:image/png;base64,data','blob:https://example.test/media','not a URL',null,
  ];
  for(const page of [nasa,plain])for(const url of urls)for(const mime of ['', 'application/dash+xml','audio/mpegurl','video/iso.segment','video/mp4']){
    const record={url,mime};
    const prior=commonsFilePage(url)?'commons-file-page':commonsRevision(url)?'commons-revision':
      nasaDerivative(url,page)?'nasa-derivative':adaptiveSourceKind(record);
    assert.equal(discoverySourceKind(record,page),prior,JSON.stringify([page,url,mime]));
  }
  assert.equal(discoverySourceKind({url:urls[0],mime:'audio/mpegurl'},nasa),'commons-file-page');
  assert.equal(discoverySourceKind({url:urls[5],mime:'application/dash+xml'},nasa),'nasa-derivative');
  assert.equal(discoverySourceKind({url:urls[9]},nasa),'HLS');
});
