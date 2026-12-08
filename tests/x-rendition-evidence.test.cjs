const test=require('node:test');
const assert=require('node:assert/strict');
const X=require('../src/x-media.js');
const prefix='https://video.twimg.com/ext_tw_video/12345678/pu/vid/';
const lower={url:prefix+'640x360/preview.mp4',bitrate:6000000};
const unmeasured={url:prefix+'1920x1080/first.mp4'};
const measured={url:prefix+'1920x1080/second.mp4',bitrate:2200000};
const single=variant=>X.normalizeMediaEntity({type:'video',media_key:'7_owned',video_info:{variants:[variant]}},{tweetId:'123456789'},0);
test('best download never inherits a different rendition’s bitrate',()=>{
 for(const [first,last] of [[lower,unmeasured],[unmeasured,lower]]){
  const sparse=X.mergeRecord(single(first),single(last));
  assert.equal(sparse.url,unmeasured.url);
  assert.equal(sparse.bitrate,0);
  const known=X.mergeRecord(sparse,single(measured));
  assert.equal(X.bestObservedRecord(known).url,measured.url);
  assert.equal(X.gifSourceCandidates(known.url,known)[0],measured.url);
 }
});
test('duplicate URL observations join valid bitrate and dimension evidence for that URL only',()=>{
 const bare='https://video.twimg.com/ext_tw_video/12345678/source.mp4';
 const a={url:bare,width:1920,height:1080}, b={url:bare,bitrate:3000000};
 for(const pair of [[a,b],[b,a]]){
  const best=X.chooseBestVariant([...pair,measured]);
  assert.deepEqual([best.url,best.width,best.height,best.bitrate],[bare,1920,1080,3000000]);
 }
});
test('invalid dimensions or bitrate cannot outrank real renditions',()=>{
 const fake={...lower,width:'Infinity',height:99999999,bitrate:'Infinity'};
 const partial={...lower,width:6144,height:-1};
 assert.equal(X.chooseBestVariant([fake,partial,measured]).url,measured.url);
 const parsed=X.normalizeVideoVariant(fake);
 assert.deepEqual([parsed.width,parsed.height,parsed.bitrate],[640,360,0]);
});
