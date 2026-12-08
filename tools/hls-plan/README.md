# MediaForge clear HLS planner (experimental CLI)

This offline Rust tool reads an already-authorized HLS master playlist from stdin.
It returns a zero-based video variant index and, if the manifest declares a
separate default audio stream, a zero-based index into the parsed media entries.
It never prints URIs, fetches a resource, reads browser state, handles keys,
transcodes media, or writes a file. It is not part of the browser installer.

Build and test with Rust 1.99.0:

```sh
cargo test --locked --manifest-path tools/hls-plan/Cargo.toml
cargo build --locked --release --manifest-path tools/hls-plan/Cargo.toml
mediaforge-hls-plan < authorized-master.m3u8
```

An example result is
`{"schema":1,"kind":"hls_plan","variant_index":1,"width":1280,"height":720,"fps":120,"audio":"in_band","audio_index":null}`.
Dimensions and cadence are manifest declarations, not output measurements.
The tool ranks pixel count before known frame rate, never using bitrate to
settle a visual tie. It excludes trick-play and explicitly identified audio-only
variants. Missing evidence, unsupported indirection, keyed input, and ambiguous
same-resolution color range fail explicitly rather than falling back. An audio
group with several non-default choices requires a choice; codecs without a
declared audio track leave audio unverified. Any future download layer must
separately verify clear child playlists, actual output tracks and job completion.

## Fixture comparison

On Windows, `compare_fixture.py` takes the pinned [yt-dlp 2026.12.06
Windows executable](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.06),
an existing development scratch directory, and the compiled planner executable.
It verifies the reference SHA-256 and generates two clear two-second streams
locally using FFmpeg and FFprobe. The reference sees only a temporary loopback
server; the planner reads only the local manifest. The harness then remuxes its
selected clear fixture via FFmpeg and compares decoded video hashes, frame
timestamps, and audio to the reference. It authenticates no service and touches
no browser profile. Planner time and full download time cover different work
and must not be reported as a speedup.

The parser is [m3u8-rs 6.0.1](https://crates.io/crates/m3u8-rs/6.0.1), MIT;
locked transitive crate versions appear in Cargo.lock. No dependency has
been added to the extension runtime.
