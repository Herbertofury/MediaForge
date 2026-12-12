# MediaForge Rust GIF palette mapper

The packaged modules accelerate nearest-color mapping without changing the
palette, indices, frame timing, or GIF writer. Each RGB cell excludes a palette
entry only if its minimum weighted squared distance exceeds the best known
maximum distance in that cell. Equality is retained, and original palette order
breaks ties.

- Maximum keeps the exact, previously shipped ordered-dither module, built from
  this path at released commit 7083a655aa5660e80b524a124371e6cf1f89dc8e.
- Clean and Fast use the local clean module with the original 2:3:1 metric,
  without ordered dithering. This does not change either mode's palette size.

Both artifacts are local, have no WASM imports, and are capped at 32 MiB. JavaScript
remains the fallback for an unavailable module or a frame outside 32,768 through
2,073,600 pixels.

From the repository root with pinned Rust 1.99.0 and wasm32-unknown-unknown:

```sh
rustc --edition=2024 --crate-type=cdylib --target=wasm32-unknown-unknown -C opt-level=3 -C panic=abort -C strip=symbols -C link-arg=--max-memory=33554432 -o src/gif-clean-palette.wasm tools/gif-dither/lib.rs
```

The maximum module can be rebuilt with the original source at the pinned commit
above and the same flags. The release validator checks both binary digests;
the packaged browser suite compares each mode against its JavaScript fallback.
