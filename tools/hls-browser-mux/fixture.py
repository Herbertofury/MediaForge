"""Create an authored loopback split HLS fixture and compare the actual saved file."""
import fractions
import importlib.util
import json
import pathlib
import sys
import xml.etree.ElementTree as ET

sys.dont_write_bytecode=True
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
  repeats=int(s.attrib.get('r','0')); assert 0<=repeats<=10
  for _ in range(repeats+1):
   name=f'chunk-stream{track}-{i:05}.m4s'; assert (work/name).is_file()
   lines.extend([f'#EXTINF:{int(s.attrib["d"])/scale:.9f},',name]); i+=1
 assert first==1 and i-first>=1
 lines.append('#EXT-X-ENDLIST')
 (work/f'{role}.m3u8').write_text('\n'.join(lines)+'\n',encoding='ascii')
 return i-first

def packets(work, file):
 r=json.loads(fixture.run('ffprobe','-v','error','-show_packets','-show_streams','-show_data_hash','SHA256','-show_entries','packet=stream_index,pts,dts,duration,data_hash:stream=index,codec_type,time_base,start_pts','-of','json',file,root=work))
 stream={v['index']:(v['codec_type'],fractions.Fraction(v['time_base'])) for v in r['streams']}
 starts={stream[v['index']][0]:str(v['start_pts']*stream[v['index']][1]) for v in r['streams']}
 values={}
 for v in r['packets']:
  k,s=stream[v['stream_index']]
  values.setdefault(k,[]).append((v['data_hash'],*[v.get(x,0)*s for x in ('pts','dts','duration')]))
 return starts,values


def build(work,mode):
    work.mkdir()
    video,_,audio=fixture.build(work,variable=mode=='vfr',audio_delay=mode=='delayed',bframes=mode!='baseline')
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
    starts,reference=packets(work,'expected.mp4')
    actual_starts,actual=packets(work,saved)
    if (starts,reference)!=(actual_starts,actual):
        reasons={'referenceStarts':starts,'actualStarts':actual_starts,'tracks':{}}
        for kind in sorted(set(reference)|set(actual)):
            wanted,got=reference.get(kind,[]),actual.get(kind,[])
            differences={}
            for i,(left,right) in enumerate(zip(wanted,got)):
                for field,expected,value in zip(('hash','pts','dts','duration'),left,right):
                    if expected!=value:
                        differences.setdefault(field,{'packet':i,'expected':str(expected),'actual':str(value)})
            reasons['tracks'][kind]={'expectedPackets':len(wanted),'actualPackets':len(got),'firstDifferences':differences}
        ffprobe=fixture.run('ffprobe','-version',root=work).decode('utf-8').splitlines()[0]
        raise AssertionError(json.dumps({'probe':ffprobe,**reasons},sort_keys=True))

    print(json.dumps({'frames':len(actual_frames),'pcmBytes':len(actual_pcm),'encodedPacketsExact':True,'originalTimelineExact':True}))

if __name__=='__main__':
    op,work,arg=sys.argv[1:]
    work=pathlib.Path(work)
    if op=='build' and arg in ('baseline','bframes','vfr','delayed'):
        build(work,arg)
    elif op=='compare':
        compare(work,arg)
    else:
        raise SystemExit('Invalid fixture operation')
