# Disk-backed ZIP qualification

Baseline: PR #29 head `0fb5a3470e3d701b4da37fb966d9c7d94cfc0388` (pre-stream ZIP32), atop public `9087872d432b300d3dc7de01505758f33cc0306c`. Local writer: upstream zip.js 2.25.1 core build, stored mode and workers disabled. No permission or content-discovery changes.

- `npm run qa`: baseline suite plus exact-order stream, known/unknown sizes, partial/overlong/short body, encoding, and abort coverage.
- `node tools/zip-opfs-browser.mjs`: real Chromium private-file writes and download through a loopback fixture; independent unzip CRC and original bytes; active locks retain files and orphaned files clear. This is not an extension-host run.
- `node tools/zip-worker-browser.mjs`: full Chromium extension workflow expected in CI, including GIF. Local full Chromium could not launch in this environment because its process-singleton socket was forbidden. No Opera GX native, Windows, or live provider sessions are claimed.
- `bash tools/package.sh <new-directory> HEAD`: exact Git input, version matched, explicit runtime allowlist, portable SHA-256 manifest. Source ZIP packages the committed snapshot, not the working directory.

## Equivalent-byte workload

Node 24.22.3, 16 stored entries of 8 MiB each (128 MiB payload), three fresh processes per path, same byte patterns, order and sink. `node tools/zip-stream-benchmark.cjs legacy <new-output.zip>` and `node tools/zip-stream-benchmark.cjs disk <new-output.zip>`. Both paths passed independent unzip CRC checks and entry-by-entry SHA-256 and order comparison. Peak process RSS medians: legacy 371,872 KiB, stream 121,272 KiB. Median durations: 663 ms and 328 ms. This is a local Node workload, not browser or competitor performance evidence. ZIP container bytes differ because streaming uses data descriptors. The preserved result is names/order and original contents.

## Promotion

Standard/high-risk intersection: new storage and transport path. Install packages are release candidates until required native/CI and owner pre-release gates pass. The user-visible rollback is the previous extension build; configurations lacking private file support retain the old ZIP32 path automatically. No Rust/FFI or migration boundary was introduced; Rust Anything, migrate-to-rust and ohmyrust are not applicable for this change. The repository benchmark and archive inventory cover the hotspot locally; the separately required Shrink Anything/Fast Anything assessments are not represented as complete.
