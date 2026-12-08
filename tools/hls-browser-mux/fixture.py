"""Create an authored loopback split HLS fixture and compare the actual saved file."""
import importlib.util
import json
import pathlib
import sys
import xml.etree.ElementTree as ET

sys.dont_write_bytecode=True
from fixture_clock import reject_altered_timing, verify_timeline
source=pathlib.Path(__file__).resolve().parents[1]/'hls-plan/compare_dash_fixture.py'
spec=importlib.util.spec_from_file_location('fixture',source)
fixture=importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)

def make_media(work,role,track):
 rep=next(x for x in ET.parse(work/'authored.mpd').findall('.//{*}Representation') if x.attrib['id']==track)
 t=rep.find('{*}SegmentTemplate'); i=int(t.attrib['startNumber']); first=i
 scale=int(t.attrib['timescale']); assert scale>0
 lines=['#EXTM3U','#EXT-X-VERSION:7','#EXT-X-TARGETDURATION:2','#EXT-X-PLAYLIST-TYPE:VOD',f'#EXT-X-MEDIA-SEQUENCE:{first}',f'#EXT-X-MAP:URI="init-stream{track}.m4s"']
 for s in t.findall('{*}SegmentTimeline/{*}S'):
  repeats=int(s.attrib.get('r','0')); assert 0<=repeats<=60
  for _ in range(repeats+1):
   name=f'chunk-stream{track}-{i:05}.m4s'; assert (work/name).is_file()
   lines.extend([f'#EXTINF:{int(s.attrib["d"])/scale:.9f},',name]); i+=1
 assert first==1 and i-first>=1
 lines.append('#EXT-X-ENDLIST')
 (work/f'{role}.m3u8').write_text('\n'.join(lines)+'\n',encoding='ascii')
 return i-first

def packet_hashes(work, file):
    data=json.loads(fixture.run('ffprobe','-v','error','-show_packets','-show_streams',
        '-show_data_hash','SHA256','-show_entries','packet=stream_index,data_hash:stream=index,codec_type',
        '-of','json',file,root=work))
    kinds={track['index']:track['codec_type'] for track in data['streams']}
    values={}
    for packet in data['packets']:
        values.setdefault(kinds[packet['stream_index']],[]).append(packet['data_hash'])
    return values

def build(work,mode):
    work.mkdir()
    video,_,audio=fixture.build(work,variable=mode in ('vfr','long'),audio_delay=mode=='delayed',bframes=mode!='baseline',duration=40 if mode=='long' else 2)
    make_media(work,'video',video)
    make_media(work,'audio',audio)
    master=['#EXTM3U','#EXT-X-VERSION:7',
      '#EXT-X-STREAM-INF:BANDWIDTH=40000000,RESOLUTION=320x180,FRAME-RATE=30,CODECS="avc1.64002a,mp4a.40.2"',
      'never-fetch-preview.m3u8',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="sound",NAME="Fixture",DEFAULT=YES,AUTOSELECT=YES,URI="audio.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=30000000,RESOLUTION=1280x720,FRAME-RATE=120,CODECS="avc1.64002a,mp4a.40.2",AUDIO="sound"',
      'video.m3u8']
    (work/'source.m3u8').write_text('\n'.join(master)+'\n',encoding='ascii')
    (work/'oracle.m3u8').write_text('\n'.join(master[:2]+master[4:])+'\n',encoding='ascii')
    fixture.run('ffmpeg','-v','error','-protocol_whitelist','file','-i','oracle.m3u8','-map','0:v:0','-map','0:a:0','-c','copy','expected.mp4',root=work)

def compare(work,saved):
    reference_frames,reference_pcm=fixture.probe(work,'expected.mp4')
    actual_frames,actual_pcm=fixture.probe(work,saved)
    assert actual_frames==reference_frames and actual_pcm==reference_pcm
    assert packet_hashes(work,'expected.mp4')==packet_hashes(work,saved), 'encoded packet contents changed'
    # ffprobe 6.1.1 reports the remuxer's rounded video offset and guesses a
    # full last AAC packet. Read the original trun and output stts/ctts/elst.
    verify_timeline(work,saved)
    if work.name.endswith("baseline"):
        reject_altered_timing(work,saved)
    print(json.dumps({'frames':len(actual_frames),'pcmBytes':len(actual_pcm),'encodedPacketsExact':True,'originalTimelineExact':True}))

if __name__=='__main__':
    op,work,arg=sys.argv[1:]
    work=pathlib.Path(work)
    if op=='build' and arg in ('baseline','bframes','vfr','delayed','long'):
        build(work,arg)
    elif op=='compare':
        compare(work,arg)
    else:
        raise SystemExit('Invalid fixture operation')
