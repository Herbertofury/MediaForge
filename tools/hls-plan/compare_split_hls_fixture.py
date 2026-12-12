"""Selected clear split fMP4 HLS product acceptance on owned loopback fixtures."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import argparse
import json
import subprocess
import xml.etree.ElementTree as ET

import compare_dash_fixture as fixture


class Handler(SimpleHTTPRequestHandler):
    requests = []
    duplicate = None

    def log_message(self, *args):
        pass

    def do_GET(self):
        self.requests.append(self.path)
        if self.duplicate and self.path == self.duplicate[0]:
            self.path = self.duplicate[1]
        super().do_GET()


def media_playlist(root, role, track):
    rep = next(x for x in ET.parse(root / 'authored.mpd').findall('.//{*}Representation')
               if x.attrib['id'] == track)
    template = rep.find('{*}SegmentTemplate')
    number = int(template.attrib['startNumber'])
    ticks = int(template.attrib['timescale'])
    resources = []
    init = f'init-stream{track}.m4s'
    rows = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-TARGETDURATION:2',
            f'#EXT-X-MEDIA-SEQUENCE:{number}', f'#EXT-X-MAP:URI="{init}"']
    for item in template.findall('{*}SegmentTimeline/{*}S'):
        repeats = int(item.attrib.get('r', '0'))
        assert 0 <= repeats <= 10
        for _ in range(repeats + 1):
            part = f'chunk-stream{track}-{number:05}.m4s'
            assert (root / part).is_file()
            rows.extend([f'#EXTINF:{int(item.attrib["d"])/ticks:.9f},', part])
            resources.append(part)
            number += 1
    (root / f'{role}.m3u8').write_text('\n'.join(rows + ['#EXT-X-ENDLIST', '']), encoding='ascii')
    return init, resources


def run(root, binary, ffmpeg, mode):
    video, _, audio = fixture.build(root, variable=mode == 'vfr', audio_delay=mode == 'delayed', bframes=mode != 'baseline')
    vi, vparts = media_playlist(root, 'video', video)
    ai, aparts = media_playlist(root, 'audio', audio)
    (root / 'master.m3u8').write_text(
        '#EXTM3U\n#EXT-X-VERSION:7\n'
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="sound",NAME="Fixture",DEFAULT=YES,AUTOSELECT=YES,URI="audio.m3u8"\n'
        '#EXT-X-STREAM-INF:BANDWIDTH=30000000,RESOLUTION=1280x720,FRAME-RATE=120,AUDIO="sound"\n'
        'video.m3u8\n', encoding='ascii')
    exact = ['/master.m3u8', '/video.m3u8', '/audio.m3u8', '/'+vi, '/'+ai,
             *['/'+part for part in [*vparts, *aparts]]]
    fixture.run(str(ffmpeg), '-nostdin', '-v', 'error', '-protocol_whitelist', 'file', '-f', 'hls', '-i',
                'master.m3u8', '-map', '0:v:0', '-map', '0:a:0', '-c', 'copy', 'reference.mp4', root=root)
    Handler.requests = []
    Handler.duplicate = None
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Handler, directory=root)) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            own = f'http://127.0.0.1:{server.server_port}/master.m3u8'.encode()
            def product(name):
                return subprocess.run((binary, '--fetch-clear-fmp4-mp4', ffmpeg, name), cwd=root,
                                      input=own, capture_output=True, timeout=35)
            good = product('candidate.mp4')
            assert good.returncode == 0, good
            receipt = json.loads(good.stdout)
            assert (receipt['kind'], receipt['width'], receipt['height'], receipt['fps'], receipt['segments']) == (
                'downloaded_split_fmp4', 1280, 720, 120, len(vparts) + len(aparts)), receipt
            assert Handler.requests == exact, Handler.requests
            frames, pcm = fixture.probe(root, 'candidate.mp4')
            assert (frames, pcm) == fixture.probe(root, 'reference.mp4')
            assert len(frames) == (170 if mode == 'vfr' else 240) and pcm
            def packet_rows(name):
                raw = fixture.run('ffprobe', '-v', 'error', '-show_packets', '-show_streams',
                    '-show_data_hash', 'SHA256', '-show_entries',
                    'packet=stream_index,pts,dts,duration,data_hash:stream=index,codec_type,time_base',
                    '-of', 'json', name, root=root)
                probe = json.loads(raw)
                return (probe['streams'], probe['packets'])
            assert packet_rows('candidate.mp4') == packet_rows('reference.mp4')
            Handler.duplicate = ('/'+aparts[-1], '/'+aparts[-2])
            bad = product('repeated-audio.mp4')
            assert bad.returncode != 0 and b'unverified_fragment_sequence' in bad.stdout, bad
            assert not (root / 'repeated-audio.mp4').exists()
            Handler.duplicate = ('/'+ai, '/'+vi)
            wrong = product('missing-audio.mp4')
            assert wrong.returncode != 0 and b'unexpected_track_layout' in wrong.stdout, wrong
            assert not (root / 'missing-audio.mp4').exists()
            Handler.duplicate = None
            audio_list = root/'audio.m3u8'
            audio_list.write_text(audio_list.read_text().replace(aparts[-1], 'https://example.invalid/private.m4s'), encoding='ascii')
            Handler.requests = []
            offsite = product('outside.mp4')
            assert offsite.returncode != 0 and b'cross_origin_child_not_authorized' in offsite.stdout, offsite
            assert Handler.requests == exact[:3] and not (root / 'outside.mp4').exists()
            assert not list(root.glob('.mediaforge-http-*'))
            print(json.dumps({'mode':mode,'frames':len(frames),'PCMBytes':len(pcm),'orderedSources':exact,'refusedDuplicate':True,
                              'refusedWrongTrack':True,'completeDiskSave':True}))
        finally:
            server.shutdown()
            thread.join()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('binary', type=Path)
    parser.add_argument('ffmpeg', type=Path)
    parser.add_argument('temp_parent', type=Path)
    parser.add_argument('--mode',choices=['baseline','bframes','delayed','vfr'],default='baseline')
    args = parser.parse_args()
    with TemporaryDirectory(prefix='mediaforge-split-hls-fixture-', dir=args.temp_parent.resolve(strict=True)) as work:
        run(Path(work), args.binary.resolve(strict=True), args.ffmpeg.resolve(strict=True), args.mode)
