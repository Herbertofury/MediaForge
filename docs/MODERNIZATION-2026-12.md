# MediaForge GX modernization candidates — December 7, 2026

Current baseline: 0.4.1, main 9087872d432b300d3dc7de01505758f33cc0306c. This is a staged evaluation backlog, not a release claim.

## Immediate reliability gate

- Reject HTTP 206 fragments, unverifiable ranges and truncated full-range responses before constructing an archive. Verify complete-range 206 is retained. Prevent case-insensitive filename collisions without dropping selected records. Unit and real extension fixture coverage included in this checkpoint.
- Keep original bytes, selection order, no partial archive on fetch failure, browser download completion, rollback/retry and existing permissions.

## Challenger integration sequence

| Candidate | Intended capability | Promotion gate |
| --- | --- | --- |
| [Mediabunny](https://github.com/Vanilagy/mediabunny) ([docs](https://mediabunny.dev/), [npm](https://www.npmjs.com/package/mediabunny)) | Local container probing, remux, trim, audio extraction, WebCodecs accelerated transcode | Pin/review dependency and MPL-2.0 notice; compare original bytes for stream copy, codec support and fidelity; preserve existing GIF path |
| [zip.js](https://github.com/gildas-lormeau/zip.js) | Streaming ZIP64, large archives, bounded memory | Compare complete archives with independent extraction/CRC checks, 65,535+ entries, >4 GiB fixtures, interrupted transfer and storage cleanup; retain stored mode for precompressed media |
| [Origin private file system](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system) | Disk-backed staging with explicit quota/error recovery | Test large complete selections, cancellation/restart and cleanup; use feature detection and retain compatible fallback |
| [WebCodecs](https://developer.mozilla.org/en-US/docs/Web/API/WebCodecs_API) | Capability-selected hardware media encoding/decoding | Measure equivalent quality, wall time, CPU, memory and output interoperability on Opera GX/Chromium; no silent quality downgrade |
| [Offscreen API](https://developer.chrome.com/docs/extensions/reference/api/offscreen) | Non-interruptive local processing where supported | Separate DOM/media worker from service-worker download APIs; permission review and Opera support check; retain compatible worker path |

Next: benchmark the complete selected-download and conversion pipelines, then adopt only pinned candidates with verified zero-loss gains. Expand live authorized X/provider fixtures, accessibility and keyboard QA, full logical result parity, and actual Opera GX install/launch acceptance. No external conversion service or runtime remote code. Do not claim the modernization is complete from fixture success alone.
