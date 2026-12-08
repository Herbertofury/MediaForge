import hashlib, http.server, json, os, pathlib, re, shutil, subprocess, sys, tempfile, threading, time
exe = sys.argv[1]
assert hashlib.sha256(pathlib.Path(exe).read_bytes()).hexdigest() == 'ac8abef21e2c2a6a341cff7969b05497aad40390b22beb5ab1bd1cdcf8792df5'
def run(*cmd):
    return subprocess.check_output(cmd, stderr=subprocess.PIPE)
parent=pathlib.Path(sys.argv[2])
with tempfile.TemporaryDirectory(dir=parent, prefix='loopback-hls-') as scratch:
    root=pathlib.Path(scratch)
    for name, size, fps in [('preview', '320x180', 30), ('best', '1280x720', 120)]:
        run('ffmpeg', '-v','error','-f','lavfi','-i',f'testsrc2=size={size}:rate={fps}:duration=2','-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=2','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-g',str(fps),'-sc_threshold','0','-threads','2','-c:a','aac','-b:a','96k','-hls_time','1','-hls_playlist_type','vod','-hls_segment_filename',str(root/f'{name}-%02d.ts'),str(root/f'{name}.m3u8'))
    master = root/'clear-master.m3u8'
    master.write_text('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=320x180,FRAME-RATE=30.000,CODECS="avc1.42e01e,mp4a.40.2"\npreview.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=1700000,RESOLUTION=1280x720,FRAME-RATE=120.000,CODECS="avc1.42e01e,mp4a.40.2"\nbest.m3u8\n',encoding='ascii')
    helper = sys.argv[3]
    start = time.perf_counter()
    choice = json.loads(subprocess.check_output([helper], input=master.read_bytes()))
    plan_seconds = time.perf_counter() - start
    assert choice == {"schema": 1, "kind": "hls_plan", "variant_index": 1, "width": 1280, "height": 720,
                      "fps": 120, "audio": "in_band", "audio_index": None}, choice
    def split_fixture(name, only, source):
        run('ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', source, *only, '-hls_time', '10',
            '-hls_playlist_type', 'vod', '-hls_segment_filename', str(root/f'{name}-%02d.ts'), str(root/f'{name}.m3u8'))
    split_fixture("split-video", ["-an","-c:v","libx264","-preset","ultrafast","-threads","2"],
                  "testsrc2=size=1280x720:rate=120:duration=2")
    split_fixture("preferred-audio", ["-vn","-c:a","aac","-b:a","96k"],
                  "sine=frequency=440:sample_rate=48000:duration=2")
    split_fixture("alternate-audio", ["-vn","-c:a","aac","-b:a","96k"],
                  "sine=frequency=880:sample_rate=48000:duration=2")
    split_master = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="main",NAME="Preferred",DEFAULT=YES,URI="preferred-audio.m3u8"\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="main",NAME="Alternative",DEFAULT=NO,URI="alternate-audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=2100000,RESOLUTION=1280x720,FRAME-RATE=120,AUDIO="main",CODECS="avc1.42e01e,mp4a.40.2"\nsplit-video.m3u8\n'
    (root/'split-master.m3u8').write_text(split_master, encoding='ascii')
    (root/'misaligned-master.m3u8').write_text(split_master.replace("preferred-audio.m3u8","misaligned-audio.m3u8"), encoding='ascii')
    (root/'misaligned-audio.m3u8').write_text(re.sub(r'(?<=#EXTINF:)[0-9.]+','2.200000',
        (root/'preferred-audio.m3u8').read_text(encoding='ascii')),encoding='ascii')
    class Handler(http.server.SimpleHTTPRequestHandler):
        requested=[]
        def __init__(self,*a,**kw): super().__init__(*a,directory=root,**kw)
        def log_message(self,*_): pass
        def do_GET(self):
            self.requested.append(self.path)
            if self.path in ("/short/master.m3u8", "/cross/master.m3u8", "/denied/master.m3u8", "/limited/master.m3u8", "/unverifiable/master.m3u8"):
                altered = master.read_bytes().replace(b"preview.m3u8", b"/preview.m3u8").replace(b"best.m3u8", b"child.m3u8")
                self.reply(altered)
            elif self.path in ("/short/child.m3u8", "/cross/child.m3u8", "/denied/child.m3u8", "/limited/child.m3u8", "/unverifiable/child.m3u8"):
                changed = (root/"best.m3u8").read_bytes().replace(b"best-00.ts", b"/best-00.ts")
                if self.path == "/cross/child.m3u8":
                    changed = changed.replace(b"best-01.ts", b"http://127.0.0.1:1/must-not-contact.ts")
                else:
                    changed = changed.replace(b"best-01.ts", b"second.ts")
                self.reply(changed)
            elif self.path == "/short/second.ts":
                packet = (root/"best-01.ts").read_bytes()
                self.reply(packet[:-188], len(packet))
            elif self.path == "/denied/second.ts":
                self.send_error(403)
            elif self.path == "/limited/second.ts":
                self.send_error(429)
            elif self.path == "/unverifiable/second.ts":
                self.send_response(200)
                self.end_headers()
                self.wfile.write((root/"best-01.ts").read_bytes())
            elif self.path == "/redirect/master.m3u8":
                self.send_response(302)
                self.send_header("Location", "/never-follow")
                self.send_header("Content-Length", "0")
                self.end_headers()
            else:
                super().do_GET()
        def reply(self, body, advertised=None):
            self.send_response(200)
            self.send_header("Content-Length", str(advertised if advertised is not None else len(body)))
            self.end_headers()
            self.wfile.write(body)
    with http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler) as srv:
        threading.Thread(target=srv.serve_forever,daemon=True).start()
        url=f'http://127.0.0.1:{srv.server_port}/clear-master.m3u8'
        args=(exe,'--ignore-config','--no-cache-dir','--no-playlist')
        parsed=json.loads(run(*args,'--dump-single-json',url))
        formats=[{k:f.get(k) for k in ['width','height','fps','tbr','vcodec','acodec']} for f in parsed['formats']]
        assert parsed['height']==720 and parsed['width']==1280 and parsed['fps']==120, formats
        dst=root/'observed.mp4'
        started=time.perf_counter()
        run(*args,'--quiet','--no-progress','--no-part','-o',str(dst),url)
        elapsed=time.perf_counter()-started
        requests_reference = [p for p in Handler.requested if p.endswith('.ts')]
        probe=json.loads(run('ffprobe','-v','error','-count_frames','-show_streams','-print_format','json',str(dst)))
        v=next(t for t in probe['streams'] if t['codec_type']=='video')
        a=next(t for t in probe['streams'] if t['codec_type']=='audio')
        assert (v['width'],v['height'],v['avg_frame_rate'],int(v['nb_read_frames']),a['codec_name'])==(1280,720,'120/1',240,'aac'),probe
        ref=run('ffmpeg','-v','error','-i',str(root/'best.m3u8'),'-map','0:v:0','-f','framemd5','-')
        out=run('ffmpeg','-v','error','-i',str(dst),'-map','0:v:0','-f','framemd5','-')
        def hashes(b): return [line.rsplit(b',',1)[-1].strip() for line in b.splitlines() if not line.startswith(b'#')]
        assert hashes(ref)==hashes(out) and len(hashes(out))==240
        native = root/'selected-with-ffmpeg.mp4'
        variant = ['preview.m3u8', 'best.m3u8'][choice['variant_index']]
        child = json.loads(subprocess.check_output([helper, "--inspect-media"], input=(root/variant).read_bytes()))
        assert child == {"schema": 1, "kind": "media_playlist", "segments": 2, "media_sequence": 0,
                         "declared_duration_ms": 2000}, child
        download = root/'fetched-native.ts'
        before = len(Handler.requested)
        fetched = json.loads(subprocess.check_output([helper, "--fetch-clear-ts", str(download)], input=url.encode()))
        http_trace = Handler.requested[before:]
        assert http_trace == ["/clear-master.m3u8", "/best.m3u8", "/best-00.ts", "/best-01.ts"], http_trace
        source = (root/'best-00.ts').read_bytes() + (root/'best-01.ts').read_bytes()
        assert fetched == {"schema": 1, "kind": "downloaded_ts", "width": 1280, "height": 720, "fps": 120,
                           "segments": 2, "bytes": len(source)}, fetched
        assert download.read_bytes() == source
        for name, reason in [("short", "segment_transfer_incomplete"), ("cross", "cross_origin_child_not_authorized"),
                             ("denied", "server_denied_access"), ("redirect", "redirect_not_followed"),
                             ("limited", "server_rate_limited"), ("unverifiable", "missing_or_out_of_bounds_content_length")]:
            negative = root/f'network-{name}-must-not-exist.ts'
            before = len(Handler.requested)
            case = f'http://127.0.0.1:{srv.server_port}/{name}/master.m3u8'
            check = subprocess.run([helper, "--fetch-clear-ts", str(negative)], input=case.encode(), capture_output=True)
            assert check.returncode == 1 and json.loads(check.stdout)["reason"] == reason, check
            assert not negative.exists() and not list(root.glob(".mediaforge-http-*")), name
            if name in ("denied", "limited"):
                assert Handler.requested[before:].count(f"/{name}/second.ts") == 1
            if name in ("cross", "redirect"):
                assert "/best-00.ts" not in Handler.requested[before:] and "/never-follow" not in Handler.requested[before:]
        transport = root/'native-joined.ts'
        assembled = json.loads(subprocess.check_output(
            [helper, "--assemble-ts", str(root), str(transport)], input=(root/variant).read_bytes()))
        source_bytes = (root/'best-00.ts').read_bytes() + (root/'best-01.ts').read_bytes()
        assert assembled == {"schema": 1, "kind": "assembled_ts", "segments": 2, "bytes": len(source_bytes)}, assembled
        assert transport.read_bytes() == source_bytes
        repeat = subprocess.run([helper, "--assemble-ts", str(root), str(transport)],
                                input=(root/variant).read_bytes(), capture_output=True)
        assert repeat.returncode == 1 and json.loads(repeat.stdout)["reason"] == "output_already_exists"
        assert transport.read_bytes() == source_bytes
        broken = root/'best-01.ts'
        broken.write_bytes(broken.read_bytes()[:-1])
        partial = root/'must-not-exist.ts'
        bad = subprocess.run([helper, "--assemble-ts", str(root), str(partial)],
                             input=(root/variant).read_bytes(), capture_output=True)
        assert bad.returncode == 1 and json.loads(bad.stdout)["reason"] == "incomplete_transport_packet"
        assert not partial.exists() and not list(root.glob(".mediaforge-segments-*.part"))
        run('ffmpeg','-v','error','-i',str(transport),'-map','0:v:0','-map','0:a:0','-c','copy',str(native))
        native_frames=run('ffmpeg','-v','error','-i',str(native),'-map','0:v:0','-f','framemd5','-')
        assert hashes(native_frames)==hashes(out), 'decoded video frames changed'
        encoded_timing=lambda f: json.loads(run('ffprobe','-v','error','-select_streams','v:0','-show_entries',
                                               'frame=best_effort_timestamp_time,duration_time',
                                               '-of','json',str(f)))['frames']
        assert encoded_timing(native)==encoded_timing(dst), 'video timestamps changed'
        pcm=lambda f: run('ffmpeg','-v','error','-i',str(f),'-map','0:a:0','-f','s16le','-')
        assert pcm(native)==pcm(dst), 'decoded audio changed'
        ffmpeg = str(pathlib.Path(shutil.which('ffmpeg')).absolute())
        second_reference = None
        if os.environ.get("MEDIAFORGE_STREAMLINK_ORACLE") == "1":
            streamlink = (sys.executable, "-m","streamlink","--no-config")
            assert run(*streamlink,"--version").decode().strip()=="streamlink 8.6.3"
            stream_out = root/'streamlink-output.ts'
            before = len(Handler.requested)
            run(*streamlink,"--loglevel","error","--output",str(stream_out),"hls://"+url,"best")
            stream_trace = Handler.requested[before:]
            stream_frames = run('ffmpeg','-v','error','-i',str(stream_out),'-map','0:v:0','-f','framemd5','-')
            stream_probe = json.loads(run('ffprobe','-v','error','-count_frames','-show_streams','-print_format','json',str(stream_out)))
            stream_video = next(t for t in stream_probe['streams'] if t['codec_type']=='video')
            stream_audio = pcm(stream_out)
            second_reference = {
                "version":"8.6.3", "width":stream_video["width"], "height":stream_video["height"],
                "frames":len(hashes(stream_frames)), "frameHashesMatch":hashes(stream_frames)==hashes(out),
                "audioMatchesNativeTs":stream_audio==pcm(download), "audioMatchesReferenceMp4":stream_audio==pcm(dst),
                "rawTsBytesMatch":stream_out.read_bytes()==download.read_bytes(),
                "fetchedPreviewSegments":any(path.startswith('/preview-') for path in stream_trace),
                "segmentPaths":[path for path in stream_trace if path.endswith('.ts')],
            }
        split_dest = root/'split-selected.mp4'
        before = len(Handler.requested)
        split_url = f'http://127.0.0.1:{srv.server_port}/split-master.m3u8'
        split_result = json.loads(subprocess.check_output([helper, "--fetch-clear-mp4", ffmpeg, str(split_dest)], input=split_url.encode()))
        split_trace = Handler.requested[before:]
        assert split_trace == ["/split-master.m3u8","/split-video.m3u8","/preferred-audio.m3u8","/split-video-00.ts","/preferred-audio-00.ts"], split_trace
        assert split_result["kind"] == "downloaded_mp4" and split_result["fps"] == 120 and split_result["segments"] == 2, split_result
        baseline_split = root/'split-reference.mp4'
        run('ffmpeg','-v','error','-i',str(root/'split-video-00.ts'),'-i',str(root/'preferred-audio-00.ts'),
            '-map','0:v:0','-map','1:a:0','-c','copy', str(baseline_split))
        assert hashlib.sha256(pcm(split_dest)).digest()==hashlib.sha256(pcm(baseline_split)).digest()
        assert pcm(split_dest)!=pcm(root/'alternate-audio-00.ts')
        assert encoded_timing(split_dest)==encoded_timing(baseline_split)
        split_hashes = run('ffmpeg','-v','error','-i',str(split_dest),'-map','0:v:0','-f','framemd5','-')
        split_control = run('ffmpeg','-v','error','-i',str(baseline_split),'-map','0:v:0','-f','framemd5','-')
        assert hashes(split_hashes)==hashes(split_control) and len(hashes(split_hashes))==240
        failed_sync = root/'misaligned-must-not-exist.mp4'
        before = len(Handler.requested)
        bad_sync_url = f'http://127.0.0.1:{srv.server_port}/misaligned-master.m3u8'
        check = subprocess.run([helper,"--fetch-clear-mp4",ffmpeg,str(failed_sync)],input=bad_sync_url.encode(),capture_output=True)
        assert check.returncode==1 and json.loads(check.stdout)["reason"]=="unaligned_audio_and_video_playlists", check
        assert not any(p.endswith('.ts') for p in Handler.requested[before:]) and not failed_sync.exists()
        assert sorted(requests_reference) == ['/best-00.ts','/best-01.ts']
        assert not any(p.startswith('/preview-') for p in Handler.requested)
        print(json.dumps({'reference':run(exe,'--version').decode().strip(),'formats':formats,'selected':f"{v['width']}x{v['height']}@120",'videoFrameHashes':240,'audio':a['codec_name'],'referenceSegments':requests_reference,'nativeHttpTrace':http_trace,'referenceDownloadSeconds':round(elapsed,3),'rustPlanStartupSeconds':round(plan_seconds,4),'equalFrameTimestamps':True,'equalDecodedAudio':True,'verifiedChildPlaylist':True,'assembledByteForByte':len(source_bytes),'noPartialOutput':True,'neverOverwroteOutput':True,'noPacketAlignedShortOutput':True,'redirectNotFollowed':True,'noCrossOriginSegments':True,'403Respected':True,'429Respected':True,'missingLengthRejected':True,'splitTrackFrames':240,'splitTrackAudioMatches':True,'unalignedSplitRejected':True,'splitTrace':split_trace,'optionalStreamlinkReference':second_reference}))
        srv.shutdown()
