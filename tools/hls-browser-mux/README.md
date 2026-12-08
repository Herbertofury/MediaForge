# Local clear HLS stream-copy worker

Build with Rust 1.99.0 and its wasm32-unknown-unknown target, wasm-pack 0.14.0,
and the locked wasm-bindgen 0.2.100 CLI in the local wasm-pack cache. Fetch the locked Cargo graph before attempting the offline reproduction. Use a dedicated path under the canonical
workspace for output and a configured shared Cargo target cache.

From the repository root, run:

    python tools/hls-browser-mux/build.py <absolute-build-dir>
    python tools/hls-browser-mux/bundle.py check <absolute-build-dir>

Use `write` in place of `check` only when deliberately refreshing reviewed
runtime assets and license notices. The extension never fetches runtime code
from the web. The Rust wrapper uses MemorySource for local synthetic URLs;
it neither fetches user URLs nor receives account credentials. The extension
preflights manifests and validates fragments before using the worker. Browser
input is capped at 15 MiB; the standalone native helper is better for large
clear split downloads. The pre-existing in-band disk path is unchanged.

For extension CSP, the bundle replaces the pinned js-sys global-object fallback with a fixed globalThis function. Unexpected code is rejected; JavaScript eval remains forbidden.

The test uses FFmpeg to check decoded pictures, full PCM and ordered encoded
packet hashes. It separately compares the authored fMP4 track ticks with the
saved classic MP4's timing tables and edit list, at exact rational precision.
This avoids relying on a reference muxer's timescale rounding or ffprobe's
heuristic duration for the last AAC packet.
