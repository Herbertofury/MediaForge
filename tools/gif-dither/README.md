# MediaForge Rust GIF palette mapper

This dependency-free local WebAssembly module accelerates only the maximum-quality
ordered-dither palette mapping step. The existing palette, GIF writer and timing
remain unchanged. Each 16x16x16 RGB cell excludes a palette index only when its
minimum weighted squared distance exceeds the minimum maximum distance of another
index. Equality is retained, and the earliest original palette index wins ties.

The extension passes its existing 64-by-256 rounded and clipped byte table to
the mapper. It uses the original JavaScript path if local WASM does not load or a
frame is outside 32,768 through 2,073,600 pixels. Module memory is limited to 32 MiB.
The module is bundled from the same repository; it has no remote code or imports.

From the repository root with Rust 1.99.0 and wasm32-unknown-unknown installed:

```sh
rustc --edition=2024 --crate-type=cdylib --target=wasm32-unknown-unknown -C opt-level=3 -C panic=abort -C strip=symbols -C link-arg=--max-memory=33554432 -o src/gif-dither.wasm tools/gif-dither/lib.rs
```

Verify the SHA-256 in `tools/validate.cjs` and compare outputs to the JavaScript
path with `tools/gif-fps-browser.cjs`.
