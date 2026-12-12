"""Owned DASH fixture: format choice, network footprint and decoded timing/audio."""
import hashlib
import http.server
import json
import pathlib
import subprocess
import sys
import tempfile
import threading
import xml.etree.ElementTree as ET

TERMS = ('https://github.com/MPEGGroup/DASHSchema',
         'https://github.com/emarsden/dash-mpd-core')
YTDLP_SHA256 = 'ac8abef21e2c2a6a341cff7969b05497aad40390b22beb5ab1bd1cdcf8792df5'


def run(*args, root):
    return subprocess.check_output(args, cwd=root, stderr=subprocess.PIPE, timeout=35)


def build(root, *, variable=False, audio_delay=False, bframes=False, duration=2, time_names=False):
    assert type(duration) is int and 1 <= duration <= 60
    # Preserve native source timing: deliberately do not normalize the high
    # track back to CFR when generating the variable-cadence test case.
    chain = (
        r'[0:v]split=2[high_src][source];[high_src]select=not(eq(mod(n\,5)\,1)+eq(mod(n\,9)\,4))[high];'
        '[source]scale=320:180,fps=30[low]'
        if variable else '[0:v]split=2[high][source];[source]scale=320:180,fps=30[low]'
    )
    segment_names = ['-media_seg_name', 'time-$RepresentationID$-$Time$.m4s'] if time_names else []
    offsets = ['-itsoffset', '0.183'] if audio_delay else []
    fps_mode = ['-fps_mode:v:0', 'passthrough'] if variable else []
    picture_reorder = ['-bf', '3'] if bframes else []
    rate = 44100 if audio_delay else 48000
    run('ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=120',
        *offsets, '-f', 'lavfi', '-i', f'sine=frequency=880:sample_rate={rate}', '-t', str(duration),
        '-filter_complex_threads', '2', '-filter_complex',
        chain,
        '-map', '[high]', '-map', '[low]', '-map', '1:a:0',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-threads', '2',
        *fps_mode, '-g:v:0', '120', '-g:v:1', '30', '-sc_threshold', '0', *picture_reorder, '-c:a', 'aac',
        '-f', 'dash', '-seg_duration', '1', '-use_template', '1', '-use_timeline', '1',
        '-adaptation_sets', 'id=0,streams=v id=1,streams=a', *segment_names, 'authored.mpd', root=root)
    ns = 'urn:mpeg:dash:schema:mpd:2011'
    ET.register_namespace('', ns)
    manifest = ET.parse(root/'authored.mpd')
    video, audio = manifest.findall('.//{*}AdaptationSet')
    best, preview = video.findall('{*}Representation')
    assert best.get('width') == '1280' and preview.get('width') == '320'
    preview.set('bandwidth', str(2 * int(best.attrib['bandwidth'])))
    manifest.write(root/'crowded.mpd', encoding='utf-8', xml_declaration=True)
    video.remove(preview)
    manifest.write(root/'selected.mpd', encoding='utf-8', xml_declaration=True)
    sound = audio.find('{*}Representation')
    assert sound is not None
    if time_names:
        # FFmpeg names its first AAC file after encoder priming (-1024) while
        # authoring a zero-start DASH timeline. Publish the same encoded bytes
        # at the manifest's advertised name; do not change the stream clock.
        priming = root / f"time-{sound.attrib['id']}--1024.m4s"
        advertised = root / f"time-{sound.attrib['id']}-0.m4s"
        if priming.exists() and not advertised.exists():
            priming.rename(advertised)
        assert advertised.is_file()
    return best.attrib['id'], preview.attrib['id'], sound.attrib['id']


def shared_templates(root):
    """Move only identical FFmpeg templates to a shared AdaptationSet."""
    mpd = ET.parse(root / 'crowded.mpd')
    for group in mpd.findall('.//{*}AdaptationSet'):
        tracks = group.findall('{*}Representation')
        assert tracks
        templates = [track.find('{*}SegmentTemplate') for track in tracks]
        facts = [[(element.tag, element.attrib) for element in template.iter()]
                 for template in templates]
        assert all(fact == facts[0] for fact in facts), facts
        for track, template in zip(tracks, templates):
            track.remove(template)
        group.insert(0, templates[0])
    mpd.write(root / 'shared.mpd', encoding='utf-8', xml_declaration=True)


def recompose(root, high, audio):
    # Prototype serializer for the proposed safe product boundary: only reviewed
    # scalar metadata is retained, and every template comes from our own code.
    source = ET.parse(root/'authored.mpd').getroot()
    mpd = ET.Element('MPD', {
        'xmlns': 'urn:mpeg:dash:schema:mpd:2011',
        'profiles': 'urn:mpeg:dash:profile:isoff-live:2011',
        'type': 'static', 'mediaPresentationDuration': 'PT2S',
        'minBufferTime': 'PT2S',
    })
    period = ET.SubElement(mpd, 'Period', id='0', start='PT0S')
    for kind, track in [('video', high), ('audio', audio)]:
        aset = ET.SubElement(period, 'AdaptationSet', contentType=kind)
        choice = next(rep for rep in source.findall('.//{*}Representation') if rep.get('id') == track)
        keys = ('id', 'mimeType', 'bandwidth', 'codecs', 'width', 'height', 'frameRate', 'audioSamplingRate')
        target = ET.SubElement(aset, 'Representation', {k: choice.attrib[k] for k in keys if k in choice.attrib})
        template = choice.find('{*}SegmentTemplate')
        assert template is not None
        design = ET.SubElement(target, 'SegmentTemplate', timescale=template.attrib['timescale'],
                               startNumber=template.attrib['startNumber'],
                               initialization=f'init-stream{track}.m4s',
                               media=f'chunk-stream{track}-$Number%05d$.m4s')
        timeline = ET.SubElement(design, 'SegmentTimeline')
        for slot in template.findall('{*}SegmentTimeline/{*}S'):
            ET.SubElement(timeline, 'S', {k: str(int(v)) for k, v in slot.attrib.items() if k in ('t','d','r')})
    ET.ElementTree(mpd).write(root/'recomposed.mpd', encoding='utf-8', xml_declaration=True)


def probe(root, source):
    picture = run('ffmpeg', '-v', 'error', '-i', source, '-map', '0:v:0', '-f', 'framemd5', '-', root=root)
    pcm = run('ffmpeg', '-v', 'error', '-i', source, '-map', '0:a:0', '-f', 's16le', '-', root=root)
    return [line for line in picture.splitlines() if not line.startswith(b'#')], pcm


def reference(root, yt_dlp, helper, ffmpeg):
    high, lo, audio = build(root)
    recompose(root, high, audio)
    for mpd in ('crowded', 'selected', 'recomposed'):
        # Generated, filesystem-only fixtures. Never run an upstream MPD via FFmpeg in this test.
        run('ffmpeg', '-v', 'error', '-protocol_whitelist', 'file', '-i', mpd+'.mpd',
            '-map', '0:v:0', '-map', '0:a:0', '-c', 'copy', mpd+'.mp4', root=root)
    expected_frames, expected_pcm = probe(root, 'crowded.mp4')
    assert len(expected_frames) == 240
    assert probe(root, 'selected.mp4') == (expected_frames, expected_pcm)
    assert probe(root, 'recomposed.mp4') == (expected_frames, expected_pcm)
    counts = {}
    for local, selector in [('direct-video', high), ('direct-audio', audio)]:
        parts = sorted(root.glob(f'chunk-stream{selector}-*.m4s'))
        counts[local] = len(parts)
        with (root/(local+'.mp4')).open('xb') as dest:
            for part in [root/f'init-stream{selector}.m4s', *parts]:
                dest.write(part.read_bytes())
    assert counts == {'direct-video': 2, 'direct-audio': 3}, counts
    run('ffmpeg', '-v', 'error', '-i', 'direct-video.mp4', '-i', 'direct-audio.mp4',
        '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', 'naive.mp4', root=root)
    naive_frames, naive_pcm = probe(root, 'naive.mp4')
    assert [line.split(b',')[-1] for line in naive_frames] == [line.split(b',')[-1] for line in expected_frames]
    class Handler(http.server.SimpleHTTPRequestHandler):
        requests = []
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=root, **kwargs)
        def log_message(self, *_):
            pass
        def do_GET(self):
            self.requests.append(self.path)
            if self.path == '/denied.mpd':
                data = (root/'crowded.mpd').read_bytes().replace(
                    b'chunk-stream$RepresentationID$-', b'denied-stream$RepresentationID$-')
                self.send_response(200)
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            elif self.path == '/repeat.mpd':
                data = (root/'crowded.mpd').read_bytes().replace(
                    b'chunk-stream$RepresentationID$-', b'repeat-stream$RepresentationID$-')
                self.send_response(200)
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            elif self.path.startswith('/repeat-stream'):
                name = self.path.removeprefix('/repeat-stream')
                if name == f'{high}-00002.m4s':
                    name = f'{high}-00001.m4s'
                data = (root/('chunk-stream' + name)).read_bytes()
                self.send_response(200)
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            elif self.path.startswith('/denied-stream'):
                self.send_error(403)
            else:
                super().do_GET()
    protected = (root/'crowded.mpd').read_bytes().replace(b'</AdaptationSet>',
        b'<ContentProtection schemeIdUri="urn:test:protected"/></AdaptationSet>', 1)
    (root/'protected.mpd').write_bytes(protected)
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        try:
            origin = f'http://127.0.0.1:{server.server_port}'
            command = (helper, '--fetch-clear-dash', ffmpeg)
            good = subprocess.run([*command, 'candidate.mp4'], input=(origin+'/crowded.mpd').encode(),
                                  cwd=root, capture_output=True, timeout=35)
            assert good.returncode == 0, good
            receipt = json.loads(good.stdout)
            assert (receipt["kind"],receipt["width"],receipt["height"],receipt["fps"],receipt["segments"]) == ("downloaded_dash",1280,720,120,5), receipt
            assert Handler.requests == ['/crowded.mpd', f'/init-stream{high}.m4s', f'/init-stream{audio}.m4s',
                *[f'/chunk-stream{high}-{i:05}.m4s' for i in range(1,3)],
                *[f'/chunk-stream{audio}-{i:05}.m4s' for i in range(1,4)]], Handler.requests
            assert probe(root, 'candidate.mp4') == (expected_frames, expected_pcm)
            expected = {
                '/protected.mpd': ('unsupported_dash_structure', ['/protected.mpd']),
                '/repeat.mpd': ('unverified_fragment_sequence', ['/repeat.mpd',
                    f'/init-stream{high}.m4s', f'/init-stream{audio}.m4s',
                    f'/repeat-stream{high}-00001.m4s', f'/repeat-stream{high}-00002.m4s']),

                '/denied.mpd': ('server_denied_access', ['/denied.mpd',
                    f'/init-stream{high}.m4s', f'/init-stream{audio}.m4s', f'/denied-stream{high}-00001.m4s']),
            }
            for target, (reason, trace) in expected.items():
                Handler.requests.clear()
                rejected = subprocess.run([*command, 'refused.mp4'], input=(origin+target).encode(),
                                          cwd=root, capture_output=True, timeout=35)
                assert rejected.returncode == 1 and json.loads(rejected.stdout)['reason'] == reason, rejected
                assert Handler.requests == trace, Handler.requests
                assert not (root/'refused.mp4').exists() and not list(root.glob('.mediaforge-http-*'))
            url = f'http://127.0.0.1:{server.server_port}/crowded.mpd'
            info = json.loads(run(yt_dlp, '--ignore-config', '--no-cache-dir', '--no-playlist',
                                 '--dump-single-json', url, root=root))
            run(yt_dlp, '--ignore-config', '--no-cache-dir', '--no-playlist',
                '--no-progress', '--no-part', '-o', 'yt-dlp.mp4', url, root=root)
        finally:
            server.shutdown()
            thread.join()
    chosen = next(x for x in info['requested_formats'] if x['vcodec'] != 'none')
    assert (chosen['width'], chosen['height'], chosen['format_id']) == (1280, 720, high)
    yt_frames, yt_pcm = probe(root, 'yt-dlp.mp4')
    assert [line.split(b',')[-1] for line in yt_frames] == [line.split(b',')[-1] for line in expected_frames]
    return {
        'selected': [chosen['width'], chosen['height'], chosen.get('fps')],
        'yt_dlp_pts_equal': yt_frames == expected_frames,
        'yt_dlp_pcm_bytes': len(yt_pcm), 'yt_dlp_pcm_equal': yt_pcm == expected_pcm,
        'candidate_timing_and_pcm_equal': True, 'candidate_preview_requests': 0,
        'frame_count': len(expected_frames), 'full_timing_equal': True,
        'reference_pcm_bytes': len(expected_pcm), 'selected_pcm_equal': True, 'recomposed_pcm_and_timing_equal': True,
        'naive_pcm_bytes': len(naive_pcm), 'naive_pts_equal': naive_frames == expected_frames,
        'pcm_sha256': hashlib.sha256(expected_pcm).hexdigest(),
        'unequal_fragment_counts': counts,
        'references': TERMS,
    }


if __name__ == '__main__':
    yt_dlp = pathlib.Path(sys.argv[1]).resolve(strict=True)
    if hashlib.sha256(yt_dlp.read_bytes()).hexdigest() != YTDLP_SHA256:
        raise SystemExit('use the pinned yt-dlp release for this comparison')
    parent = pathlib.Path(sys.argv[2]).resolve(strict=True)
    with tempfile.TemporaryDirectory(dir=parent, prefix='loopback-dash-') as temp:
        helper, ffmpeg = (str(pathlib.Path(arg).resolve(strict=True)) for arg in sys.argv[3:5])
        print(json.dumps(reference(pathlib.Path(temp), str(yt_dlp), helper, ffmpeg)))
