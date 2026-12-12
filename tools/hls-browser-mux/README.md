# Local clear HLS stream-copy worker

Build with Rust 1.99.0 and its wasm32-unknown-unknown target, wasm-pack 0.14.0,
and the locked wasm-bindgen 0.2.100 CLI in the local wasm-pack cache. Fetch the locked Cargo graph before attempting the offline reproduction. Use a dedicated path under the canonical
workspace for output and a configured shared Cargo target cache.

From the repository root, run:

    python tools/hls-browser-mux/build_disk.py <absolute-build-dir>
    python tools/hls-browser-mux/bundle.py check <absolute-build-dir>

Use `write` in place of `check` only when deliberately refreshing reviewed
runtime assets and license notices. The extension never fetches runtime code
from the web. The Rust wrapper uses MemorySource for local synthetic URLs;
it neither fetches user URLs nor receives account credentials. The extension
preflights manifests and validates fragments before using the worker. Browser
input is capped at 128 MiB with temporary storage and 15 MiB on the memory-only path. The pre-existing in-band disk path is unchanged.

For extension CSP, the bundle replaces the pinned js-sys global-object fallback with a fixed globalThis function. Unexpected code is rejected; JavaScript eval remains forbidden.

The test uses FFmpeg to check decoded pictures, full PCM and ordered encoded
packet hashes. It separately compares the authored fMP4 track ticks with the
saved classic MP4's timing tables and edit list, at exact rational precision.
This avoids relying on a reference muxer's timescale rounding or ffprobe's
heuristic duration for the last AAC packet.

The disk build materializes the exact SHA-256 pinned hls-transmux registry
archive and applies its reviewed portable file I/O changes only in the build
directory. Browser code writes source segments and then fragmented MP4 to
private temporary files; the local worker copies indexed encoded samples into
a classic MP4. Writable files aren't published until the final size matches.
