'use strict';
// Shared, generated clear H.264/AAC fixture; no downloaded content or credentials.
const fs=require('node:fs/promises');
const path=require('node:path');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');

module.exports=async function make120FpsFixture(temp,ff){
  execFileSync(ff,['-v','error','-f','lavfi','-i','testsrc2=size=1280x720:rate=120:duration=2',
    '-f','lavfi','-i','sine=frequency=587:sample_rate=48000:duration=2','-c:v','libx264','-preset','veryfast',
    '-pix_fmt','yuv420p','-g','120','-sc_threshold','0','-threads','2','-c:a','aac','-b:a','96k',
    '-hls_time','1','-hls_playlist_type','vod','-hls_segment_type','fmp4','-hls_fmp4_init_filename','init.mp4',
    '-hls_segment_filename','part%d.m4s','selected.m3u8'],{cwd:temp,stdio:'pipe',timeout:30000});
  const selected=await fs.readFile(path.join(temp,'selected.m3u8'),'utf8');
  const init=await fs.readFile(path.join(temp,'init.mp4'));
  const childAssets=new Map();
  for(const name of (await fs.readdir(temp)).filter(name=>/^part\d+\.m4s$/.test(name)).sort())
    childAssets.set('/'+name,await fs.readFile(path.join(temp,name)));
  assert.equal(childAssets.size,2);
  const original=Buffer.concat([init,...childAssets.values()]);
  return {selected,init,childAssets,original};
};
