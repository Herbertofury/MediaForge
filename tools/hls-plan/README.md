# MediaForge clear HLS planner (experimental CLI)

By default this offline Rust tool reads an already-authorized HLS master playlist from stdin.
It returns a zero-based video variant index and, if the manifest declares a
separate default audio stream, a zero-based index into the parsed media entries.
The default build never prints URIs, fetches a resource, reads browser state,
handles keys, or transcodes media. The optional assembly mode writes one new file only when all
local segments have been validated. It is not part of the browser installer.

Build and test with Rust 1.99.0:

```sh
cargo test --locked --manifest-path tools/hls-plan/Cargo.toml
cargo build --locked --release --manifest-path tools/hls-plan/Cargo.toml
mediaforge-hls-plan < authorized-master.m3u8
mediaforge-hls-plan --inspect-media < selected-clear-vod.m3u8
mediaforge-hls-plan --assemble-ts /private/local-segments output.ts < selected-clear-vod.m3u8
```

Use `mediaforge-hls-plan --help` to see the exact options supported by your
binary. `--version` identifies the CLI build, and `--capabilities` prints
schema-1 JSON listing whether network acquisition is enabled and which commands
are available. These commands do not read stdin, contact any site, or open a file.

An example result is
`{"schema":1,"kind":"hls_plan","variant_index":1,"width":1280,"height":720,"fps":120,"audio":"in_band","audio_index":null}`.
Dimensions and cadence are manifest declarations, not output measurements.
The tool ranks pixel count before known frame rate, never using bitrate to
settle a visual tie. It excludes trick-play and explicitly identified audio-only
variants. Missing evidence, unsupported indirection, keyed input, and ambiguous
same-resolution color range fail explicitly rather than falling back. An audio
group with several non-default choices requires a choice; codecs without a
declared audio track leave audio unverified. Any future download layer must
verify every selected child playlist and independently check actual output tracks
and job completion. The opt-in child inspection mode verifies a narrow class of
simple, complete, clear VOD manifests and reports the declared duration and
expected segment count. It rejects open live playlists, encryption, declared
gaps, byte ranges, multiple or changing initialization maps, discontinuities, and other unsupported
child tags. Passing this gate does not say segment files were downloaded.

Assembly takes an explicitly named, owner-controlled local directory and a new
output path on a filesystem that supports atomic hard links. It takes only
simple ASCII MPEG-TS basenames inside the named directory; URL references,
subdirectories, links, and device filenames are not accepted. It copies
the playlist order exactly with a 2 GiB cap, rejects missing or malformed
188-byte packets, and never replaces existing output. The staged file is
removed on normal completion or error. Packet validation alone does not
prove playback integrity or detect a shortened file ending on a whole packet;
a later acquisition layer must verify completeness before invoking this mode.

## Explicit HTTP acquisition experiment

Build with `cargo build --locked --release --features fetch --manifest-path tools/hls-plan/Cargo.toml`
to add `--fetch-clear-ts OUTPUT.ts`. Give the single authorized HLS master URL
on stdin, not a command-line argument, and choose a new output filename in an
owner-controlled directory. The build without this feature makes no requests.

This preview requests only HTTPS (or literal loopback HTTP for tests) and only
the exact origin explicitly supplied. It sends no auth, cookies, browser data,
or referrer, uses standard TLS validation, and follows no redirects. It checks
the whole selected child before acquiring segments and accepts only HTTP 200
identity bodies with one bounded exact Content-Length. Partial responses,
403, 429, cross-origin resources, AES/DRM, unknown audio, and ambiguous audio
layouts are reported without any fallback. The TS path requires in-band audio.
The direct fragmented MP4 path accepts in-band audio and one clear initialization block. It copies the original initialization and fragments byte for byte, rejects protection in the initialization before requesting any fragments, and fails closed on incomplete or unrecognized media boxes.
The native fMP4 routes check each movie-fragment sequence, even within a
single response, and stop on missing, repeated, or reordered fragments.
For a split HLS or DASH source, each track has its own sequence and must
provide a matching video or audio initialization. This is a conservative
subset, not support for arbitrary sequence resets or multi-period manifests. The explicit remux path accepts only an unambiguous separate audio choice and
simple MPEG-TS video/audio playlists with matching sequence and segment count
and at most 50 ms cumulative drift at each advertised boundary. It uses the
caller-selected FFmpeg executable for local stream copy only; it does not
transcode, run a shell, accept remote inputs in FFmpeg, or rescue a failed track
by silently saving video alone. Network time, request count, and
size are bounded. Any failure before atomic publication leaves no final file.
The feature still has no extension integration or verified live-site coverage;
independently validate decoded tracks/timecodes before calling an output usable.

## Split clear fMP4 HLS preview (native CLI)

With the `fetch` feature, pipe one authorized same-origin master playlist URL
to `mediaforge-hls-plan --fetch-clear-fmp4-mp4 ABSOLUTE_FFMPEG_PATH OUTPUT.mp4`.
The helper selects the highest evidenced visual variant and its unambiguous
default audio. A supported split source has one video track in the primary
initialization, one audio track in the selected audio initialization, and
separate consecutive movie-fragment sequences. Unequal audio/video segment
counts are allowed: the tracks use their original timestamps, not segment
numbers or an arbitrary offset.

All selected fragments are checked and staged privately. A short, repeated,
misassigned or cross-origin fragment leaves no final file. Only a new, generated
local HLS master with fixed staging names is given to the explicitly chosen
FFmpeg executable; it receives no remote inputs, authentication, or keys. Both
tracks are copied without re-encoding. This is not yet part of the browser
extension or a claim of live-site coverage.

`compare_split_hls_fixture.py PLANNER_EXE FFMPEG_EXE SCRATCH_PARENT` verifies a
fully authored loopback stream (including original encoded packet hashes and
timing, decoded frames, PCM, selected requests and refusals). Repeat with
`--mode bframes`, `--mode delayed` and `--mode vfr` to check out-of-order
presentation, delayed 44.1 kHz audio and irregular cadence.

## Fixture comparison

On Windows, `compare_fixture.py` takes the pinned [yt-dlp 2026.12.06
Windows executable](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.06),
an existing development scratch directory, and the compiled planner executable.
Build the helper with `--features fetch` for the comparison. The harness verifies the reference SHA-256 and generates two clear two-second streams
locally using FFmpeg and FFprobe. The reference sees only a temporary loopback
server; the opt-in downloader is tested against that same private fixture. The harness rejects a packet-aligned partial transfer, a redirect, cross-origin children, and denied segments. It then remuxes its
selected clear fixture after byte-for-byte Rust assembly and compares decoded video hashes, frame
timestamps, and audio to the reference. It authenticates no service and touches
no browser profile. The split fixture verifies the chosen default audio, all 240 video frames and exact frame timestamps, and rejects mismatched track schedules before acquiring media. Set `MEDIAFORGE_STREAMLINK_ORACLE=1` with Streamlink 8.6.3 installed in the fixture Python environment to compare a second reference. The fragmented fixture additionally verifies byte identity, decoded audio and all 240 video frames without invoking a muxer during download. Planner time and full download time cover different work
and must not be reported as a speedup.

The parser is [m3u8-rs 6.0.1](https://crates.io/crates/m3u8-rs/6.0.1), MIT;
locked transitive crate versions appear in Cargo.lock. No dependency has
been added to the extension runtime.


## Clear, static DASH preview

- Inspect a local DASH manifest: `mediaforge-hls-plan --inspect-dash < clip.mpd`.
- With the existing `fetch` feature compiled, pipe the permitted manifest URL on
  standard input to `mediaforge-hls-plan --fetch-clear-dash ABSOLUTE_FFMPEG_PATH OUTPUT.mp4`.
  Provide a trusted local FFmpeg build. The destination must not already exist.
- The first supported shape is a static, single-period ISO live profile MPD
  (the profile can be used for static content) with clear H.264 and one AAC-LC
  audio track. It requires explicit, finite, contiguous SegmentTimeline entries
  and same-origin relative $Number$ resources. Unsupported structures, including
  live/dynamic or protected content, alternate audio and unsupported codecs,
  fail rather than downloading a lower-quality fallback.
- The helper ranks declared renditions by picture dimensions and frame cadence
  before bitrate, retrieves only the chosen audio and video, and validates the
  clear fragment layout. It retains separate audio and video timescales and
  reconstructs a new manifest with only fixed local names. FFmpeg receives that
  manifest with the file-only protocol whitelist and stream copy; it never
  receives the remote manifest or a remote URL.
- Windows acceptance: run `python tools/hls-plan/compare_dash_fixture.py
  PINNED_YT_DLP_EXE SCRATCH_PARENT PLANNER_EXE FFMPEG_EXE`. The owned loopback
  test checks exact decoded picture hashes, timestamps, and PCM, plus the
  transfer trace and refusal behavior. This remains a standalone draft helper,
  not browser integration or a claim of arbitrary DASH support.
