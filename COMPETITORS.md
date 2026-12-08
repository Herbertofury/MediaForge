# Competing apps and reference workflows
Source review: **2026-11-12**.

This extends the existing [Challenger/reference scan](README.md#challengerreference-scan), which already names Imageye, Fatkun and Download All Images. It does not replace that earlier comparison or assert those apps have been freshly benchmarked.

| Reference | Relevant scope | Next fair comparison |
| --- | --- | --- |
| [Download All Images / save-images](https://github.com/belaviyo/save-images) | Browser image collection, including nested frames | Same page corpus: actual media found, false positives, selection/filtering and valid archive output. |
| [Picviewer CE+ / UserScripts](https://github.com/hoothin/UserScripts) | Image-viewer and userscript workflow; existing integration reference | Interaction coexistence, original image selection, zoom and keyboard usability with both tools enabled. |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | Command-line audio/video extraction rather than an in-page selector | On authorized, supported public media compare rendition choice, metadata and failure explanations; do not assume browser/CLI capability parity. |

## Differentiation hypotheses and tests
- Useful visible-page results first, with complete deeper results arriving afterward, should beat an all-or-nothing loading screen without dropping media.
- [ ] Benchmark cold first-use and large-page scan completion separately, including long-task/input latency and peak memory.
- [ ] Verify iframe/Shadow DOM/lazy content, missing metadata and original-resolution selection against a manually counted corpus.
- [ ] Decode produced GIFs and validate ZIP entries/checksums; a download event is not proof of valid content.
- [ ] Test cancellation, interrupted jobs and unavailable/adaptive streams with explicit partial/unsupported status.
- [ ] Recheck Imageye and Fatkun through their official listings on the next review before claiming feature changes.

No access-control bypass, DRM removal or private media publication belongs in this comparison. Preserve original quality, completeness and existing privacy boundaries.

## Evidence and refresh rules
Review official release notes, documentation and issue trackers daily when the scheduled review runs. Record the source URL, check date, version/commit, relevant change, user impact and next experiment; retain last-good information and mark inaccessible sources. No change is a valid result. A scheduled review is not continuous monitoring.

This is a source-backed research shortlist, **not a head-to-head benchmark or a claim of feature/performance superiority**. Before recommending adoption, compare the current application and candidate on the same real workloads, machine, versions and correctness requirements. Retain raw timings, p50/p95 latency, CPU/memory, failures and rollback evidence. Check licensing and privacy before reuse; an open repository does not grant unrestricted reuse. New features remain proposals until approved, implemented and accepted.


## Foundations to build on and interoperability
Added **2026-11-12**; proposals require target-workload comparison.

| Candidate / mode | Reuse or learn | Gate and improvement objective |
| --- | --- | --- |
| [gifenc](https://github.com/mattdesl/gifenc), existing vendored foundation | GIF encoder rather than a second custom codec; inspect current vendor version first | Exact license/notices and encoder regression corpus; improve scheduling/memory without losing timing, frames or valid output |
| [save-images](https://github.com/belaviyo/save-images), reference/possible compatible modules | Nested-frame discovery and browser download workflow | Audit code-level license before reuse; compare discovery precision/recall, not only counts |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp), optional external adapter/oracle | Format metadata and extraction diagnostics | Explicit authorized source, pinned binary/provenance and dependency licenses; CLI support does not imply extension support |
| Existing MediaForge classifier, identity merge and archive validators | Reuse internal modules first | Preserve original-quality selection, cancellation, accurate unknown states and complete result sets |

**Own-project sharing to evaluate:** [UltraDeck](https://github.com/Herbertofury/UltraDeck) could share versioned media identity and capability descriptions while retaining its own strict mounted-card contract; [Hover](https://github.com/Herbertofury/Hover-App) could reuse exported metadata/thumbnail manifests; [Ferrum](https://github.com/Herbertofury/Ferrum-Browser) could supply exact-extension-build QA. Share pure parsers or schemas, not account sessions, tokens, DOM ownership or autoplay policy.

- [ ] Inventory duplicates and establish one owner per schema/parser.
- [ ] Test cross-origin and missing metadata, adapter version skew, malformed media and canceled exports.
- [ ] Retain current permissions and privacy boundaries; no new grant or remote helper is implied.
- [ ] Measure end-to-end first-use latency, complete scan time and memory before accepting shared-code overhead.

## Focused refresh: 2026-11-13

Official [yt-dlp 2026.10.26 release notes](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.10.26) were checked. This remains the latest stable release displayed; it predates the November 12 review, so it is **not a newly shipped release since that review**. The following previously unrecorded constraints matter before any external-adapter experiment:

- Source execution now requires Python 3.11 or later, and official Windows binaries require Windows 10 or later.
- Upstream reports bundled brotli/certifi vulnerability fixes through its updated bundled dependencies. This does not establish that MediaForge is affected; its extension has no npm runtime dependencies and this pass did not install a helper.
- Release packaging has separate license obligations: the Unix executable/tarball include ISC/MIT code, while bundled executables carry additional licenses in THIRD_PARTY_LICENSES.txt. Do not treat a project-level license as a complete binary redistribution review.
- Before a helper is admitted, record exact release/checksum, inspect its bundled notices and run only an authorized public-media corpus. Compare format choice, metadata completeness, explicit unsupported states, failure recovery and cold startup against MediaForge's existing route. Keep account sessions/tokens out of shared schemas.

The official [save-images repository](https://github.com/belaviyo/save-images) was also revisited. This pass did not establish a versioned release delta or verify a reusable module's license; the code-reuse gate remains closed pending that audit. No superiority, new dependency, adapter implementation or native acceptance is claimed.

## Source selection comparison: 2026-12-08

These are upstream-documented strategies, not measured leaderboard results. An in-page browser extension, an archive crawler, and an adaptive-stream recorder do not see the same input.

| Reference | How it finds or shapes the best available result | MediaForge decision |
| --- | --- | --- |
| [yt-dlp 2026.12.06](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.06) and its [format sorting contract](https://github.com/yt-dlp/yt-dlp#sorting-formats) | Extractors return a set of formats; ordering weighs resolution, frame rate, HDR, and codecs, independently of the browser's playback choice. Compatible separate audio/video can be combined. | Treat it as an independent quality oracle, not a default process or source of credentials. In tests compare equivalent, authorized inputs and check the resulting tracks and frame cadence. |
| [gallery-dl](https://pypi.org/project/gallery-dl/) and its [extractor configuration](https://gdl-org.github.io/docs/configuration.html) | Gallery-specific extraction, original-file metadata where provided, configurable selection, and a download archive. Optional video extraction uses an external downloader. | Design archive progress around stable post/attachment identity and resumable verified files, not URL hashes or the media visible in the first scroll. |
| [Image Max URL](https://github.com/qsniyg/maxurl) | Site-specific URL transformations and explicit original/invalid-result hints. A plausible URL alone is not proof it returns the right asset. | Add narrow, tested rules only when identity is established. Do not enumerate guessed endpoints or globally rewrite CDN URLs. |
| [Picviewer CE+](https://github.com/hoothin/UserScripts/blob/master/Picviewer%20CE%2B/README.md) | Supports custom site rules, including locating the lazy-loaded original URL on an image. | Prefer real original metadata, then browser-selected responsive groups. Do not equate a generic lazy fallback with a proven original. |
| [Twitter/X Media Downloader userscript](https://greasyfork.org/en/scripts/529453-twitter-x-media-downloader) | Per-post one-click photo/video downloads and ZIP convenience. | Match the short path, but distinguish the same post's attachments and preserve the original bytes. The listing alone does not establish whole-account archival coverage. |
| [Imageye](https://chromewebstore.google.com/detail/image-downloader-imageye/agionbommeaifngbhincahgmoflcikhm) and [Fiktu/Fatkun](https://chromewebstore.google.com/detail/image-downloader-fiktu-ai/mojcdcedhidldcgaokbelcmffoaengkj) | Emphasize visual filtering/inspection and batch selection, respectively. Their listings do not prove that the initial candidate always wins on the same corpus. | A direct "best" action is the default, with the variant picker and dimensions available for inspection rather than a mandatory step. |
| [Video DownloadHelper](https://dev.downloadhelper.net/privacy) and its [stream documentation](https://help.downloadhelper.net/article/29-non-premium-restrictions) | Detects progressive media plus HLS/DASH; reconstructing a segmented stream is distinct from saving a direct file. | Test authorized clear manifests separately. Keep the browser-only direct route fast and byte-preserving, without installing a companion by default. |
| [JDownloader](https://support.jdownloader.org/en/knowledgebase/article/audioimagevideo-quality-settings-and-behavior) | Quality defaults vary by host plugin: some add the best quality, others surface all variants. | Make one consistent promise across supported providers: best evidenced accessible file, explain uncertainty, and no unnoticed fallback. |
| [Cobalt](https://github.com/imputnet/cobalt/blob/main/docs/api.md) | Simple flow with a picker when needed; its API offers `max` but defaults to 1080p. | Borrow the interaction, not the service or its default resolution. Keep signed URLs and session information local. |
| Rust: [m3u8-rs](https://docs.rs/m3u8-rs/latest/m3u8_rs/) and [dash-mpd-rs](https://github.com/emarsden/dash-mpd-rs) | Typed HLS and DASH manifest parsing. Parsing does not discover private URLs, choose the correct post attachment, or prove an output is complete. | Benchmark a portable helper on authorized clear streams, including initialization, audio pairing, throughput, RAM, and equivalent tracks/timecodes, before bundling. Neither parser is a runtime dependency of the responsive images fix. |

### Prevent quality drift

- [x] Tie an image's responsive candidates to the active picture source. Cover separate desktop/mobile crops, comma-bearing URLs, actual original metadata, and a full browser download with byte-for-byte readback (`node tools/responsive-quality-browser.cjs`).
- [ ] Build a versioned, authorized fixture corpus for static assets, direct video, and separate clear adaptive tracks. Include alternate crops, high-quality variants across codecs, variable frame rates, missing audio, stale links, rate limits, and explicit fallback. Check the selected identity and rendition, dimensions, frame cadence, tracks and bytes; a download count or file extension alone cannot pass the test.
- [ ] Compare browser tools and CLI references within their actual capability overlap. Report correctness first, then click count, cold/warm latency, resource cost and failure visibility. Keep engine and reference versions pinned; refresh reviewed rules from fixture failures, not an unreviewed remote feed.

On the loopback fixture, the published 0.5.16 returned the lazy placeholder on desktop. The candidate selected the 1800w desktop and 3500w mobile versions of their respective crops. The desktop hover action saved the selected response byte for byte. This test is not a live-provider or rival performance result.

### Native HLS planner experiment

The optional [local Rust planner](tools/hls-plan/README.md) selects the same 1280×720, 120 fps rendition as pinned yt-dlp on the clear two-variant corpus. FFmpeg remux readback matched all 240 decoded frames and timestamps and the full decoded audio. The offline executable also checks complete, clear child playlist declarations and assembles reviewed local MPEG-TS segments byte for byte, with networking disabled by default. The opt-in HTTP path acquires the selected clear rendition from the explicitly supplied origin, rejects partial or denied transfers, and matches the loopback reference without claiming extension, DASH, protected-content, or live-provider acceptance. Streaming adoption still requires a consented acquisition path, separate-track output tests, and equivalent whole-job benchmarks.
