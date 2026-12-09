# Third-party notices

## gifenc encoder core

MediaForge GX includes an adapted subset of the GIF bitstream encoder from:

- Project: `gifenc`
- Author: Matt DesLauriers
- Source: https://github.com/mattdesl/gifenc
- License: MIT

Original license notice:

> The MIT License (MIT)  
> Copyright (c) 2017 Matt DesLauriers

Permission is granted, free of charge, to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the software, subject to inclusion of the copyright and permission notice. The software is provided without warranty.

The MediaForge GX palette quantizer in `src/quantize.mjs` is project code and is not copied from gifenc's PNN quantizer.

## Picviewer CE+

Picviewer CE+ is an interoperability target. MediaForge GX does **not** bundle the supplied Picviewer CE+ userscript. The bridge recognizes Picviewer's public DOM toolbar and augments it with separate MediaForge GX controls when Picviewer is present.

Upstream: https://github.com/hoothin/UserScripts

The user-supplied Picviewer CE+ source also embeds third-party components such as FileSaver.js and JSZip; those components are not copied into this extension.

## X downloader references

The following MIT-licensed projects were inspected as reference implementations while designing the independent MediaForge GX X-media pipeline. Their repositories are not bundled as dependencies:

- https://github.com/amitkma/x-media-downloader — MIT, Copyright (c) 2026 Amit Kumar.
- https://github.com/Sato-Isolated/x-video-download — MIT.

## Bulk image downloader reference scan

`belaviyo/save-images` (Download All Images) was inspected as a public reference for the kinds of metadata/filter/deep-scan capabilities users expect from a mature bulk image downloader.

- Source: https://github.com/belaviyo/save-images
- License: Mozilla Public License 2.0

MediaForge GX's 0.2 scanner/filter UI is independent project code; the upstream extension is not bundled and no MPL source file is copied into this project.

## zip.js core

- Project: [zip.js](https://github.com/gildas-lormeau/zip.js), version **2.25.1**, BSD-3-Clause.
- The unmodified upstream `dist/zip-core.min.js` is bundled locally in `vendor/zipjs/` next to the original license. It is used for stored ZIP/ZIP64, without remote workers or runtime assets.
- [Published npm tarball](https://registry.npmjs.org/@zip.js/zip.js/-/zip.js-2.25.1.tgz) SHA-512 (npm): `sha512-/ZRBU5LNmnmj/4SGnvSmYe5UMavqeOg4MvfoMhAr0CRQGpRITwOJ8QD+9ppCIEkuzXJVDz0pIc8ZHCXoKCio1Q==`.
- Bundled JS SHA-256: `d9166832dfb9309e478ed980921fd3c5f1b4a3a2ca302b654406ad2454ed80c9`.

## Standalone stream helper (source only)

The optional Rust helper in the source archive uses declared Cargo dependencies, including [roxmltree 0.21.2](https://docs.rs/roxmltree/0.21.2/roxmltree/) (MIT or Apache-2.0). The standalone helper, its native libraries, and FFmpeg are not bundled into the browser extension ZIPs.

## Browser stream copy (WebAssembly)

The browser mux uses [hls-transmux 0.10.0](https://github.com/Logosww/hls-engine/tree/v0.10.0) (MIT) and wasm-bindgen 0.2.100, compiled into a local extension asset. Only complete, unencrypted same-origin source tracks accepted by the extension preflight are sent to it. It is not a network downloader. The package includes the resolved crate notices in [vendor/hls-mux/DEPENDENCY-LICENSES.txt](vendor/hls-mux/DEPENDENCY-LICENSES.txt). Build and verification steps are in [tools/hls-browser-mux/README.md](tools/hls-browser-mux/README.md).

The disk-backed browser build applies a small MediaForge portability patch
on top of the verified MIT-licensed hls-transmux 0.10.0 source archive; the
original license remains included. See [prepare_disk.py](tools/hls-browser-mux/prepare_disk.py)
for the exact pinned source archive digest and changes.

### Acorn 8.19.0 (MIT)

Workshop's explicitly activated JavaScript syntax worker includes the
unmodified Acorn ES-module distribution from the pinned 8.19.0 npm package.
See [Acorn upstream](https://github.com/acornjs/acorn) and
[license](vendor/acorn/LICENSE). The editor does not execute parsed code.
