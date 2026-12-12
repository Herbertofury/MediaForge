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
## December 8 follow-up: current references and acceptance gaps

Verified release markers from the upstream project pages. Treat scripts' coverage
claims as hypotheses until recreated with authorized, owned fixtures. The
extension does not install, execute, or import settings from competing scripts.

| Reference | Useful bar for MediaForge | Test or decision |
| --- | --- | --- |
| [Streamlink 8.6.3](https://github.com/streamlink/streamlink/releases/tag/8.6.3) | `best` chooses an adaptive stream at the player/recorder layer; a preview should not be fetched just to outrank it. | Run on the same clear loopback fixture and compare selected segment paths, decoded frames and audio. Never copy authentication or enable fallback to file/other origins. |
| [N_m3u8DL-RE v0.6.0-beta](https://github.com/nilaoda/N_m3u8DL-RE/releases/tag/v0.6.0-beta) | Separate video/audio/subtitle acquisition and stream-copy muxing rather than re-encoding playback. | Implement one atomic MP4 for the default separate MPEG-TS audio, with timestamp and decoded-audio proof. Fragmented MP4, subtitles and arbitrary language selection need their own tested paths. |
| [HLS.js 1.7.4](https://github.com/video-dev/hls.js/releases/tag/v1.7.4) and [Shaka Player 5.3.7](https://github.com/shaka-project/shaka-player/releases/tag/v5.3.7) | Use as playback/manifest references for alternate audio, initialization segments and multi-period precedence, not as proof that the chosen stream is downloadable. | Next corpus: clear AAC/video fMP4 initialization, discontinuous timelines, DASH multi-period, and subtitle preservation; no new runtime player dependency. |
| [IG Clean Downloader](https://greasyfork.org/en/scripts/607739-ig-clean-downloader-hq-media-thumbnails-avatars-picker) and [Instaloader v4.16.1](https://github.com/instaloader/instaloader/releases/tag/v4.16.1) | Convenient per-post and carousel actions, plus an archive workflow. | Test original-size per attachment and batch resume on authorized fixtures. Scope stays on the selected post or creator; no private-message collection, cookie export or blanket host grant. |
| [Download Original Picture](https://greasyfork.org/en/scripts/396746-download-original-picture) and [Pixiv Batch Downloader](https://github.com/ATabor89/pixiv-batch-downloader) | Original images from supported pages and one action for multi-image artwork; timed animation is a separate media type. | Add explicit original provenance and an ordered multi-image/variable-duration animation fixture. No script installation or wholesale code import. |

A complete original should preserve dimensions, frame cadence, audio language,
and every expected segment. Coverage is a matrix, not a catch-all claim:
responsive pictures and observed direct files are already in the extension;
the new standalone HLS prototype has clear in-band MPEG-TS or simple fragmented MP4, and one verified
separate-audio MPEG-TS-to-MP4 path. Live streams, general DASH, ambiguous languages,
denied URLs and encrypted media are not silently labeled complete.

On the two-second clear loopback fixture, MediaForge, yt-dlp 2026.12.06 and Streamlink 8.6.3 chose the same 1280x720, 120 fps source without fetching the preview. Streamlink matched all 240 decoded video frame hashes, but its transport bytes and decoded audio hash differed in this one run. The native MediaForge download matched the supplied transport bytes exactly; the independent MP4 readback matched the yt-dlp fixture's frame timestamps and decoded audio. This is one fixture, not a cross-site superiority or speed claim. The separate-audio test also preserved the matching default audio and all 240 video frames without re-encoding, and rejected an unaligned variant before fetching its segments.

A separate clear fragmented-MP4 test preserved 5,817,618 source bytes, 240 decoded video frames, and decoded audio. Its single initialization file was requested exactly once. A protection marker in the initialization prevented any media-segment requests. This is deliberately narrower than general HLS fMP4 or DASH compatibility.

Malformed fragmented responses are now rejected before requesting the next segment, even if the server's HTTP byte count is accurate. The accepted path appends each response once to a single unpublished file and validates that byte range in place before continuing. The result still matches every supplied byte on the loopback fixture.

### Clear DASH acceptance: preserve both track timelines

The owned Windows loopback sample compares a 1280x720 120 fps rendition with a
more heavily advertised 320x180 preview. [yt-dlp 2026.12.06](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.06)
selected the 720p stream and retained all 240 decoded picture hashes, but its
saved timeline differed from the original-manifest playback and the decoded audio
was 192,000 bytes instead of 194,048. Naive per-track concatenation and remux
gave the same byte count. The draft Rust route matched all 240 frame hashes and
timestamps and all 194,048 decoded audio bytes. It did not fetch the preview.
These are one authored case and one tool version, not a cross-site ranking.
The supported subset intentionally excludes live, multi-period, and protected DASH.


### Separate-track comparison and quality evidence

- [X/Twitter Video Downloader 5.2.0](https://github.com/saintordevil/twitter-video-downloader) documents separate clear fMP4 video/audio and matches the selected HLS audio group. Its own tests cover a generated output's structure; its documented in-tab input cap is 1 GiB and peak memory can be higher. [X/Twitter Original Image & Video Downloader](https://github.com/zimza1abim/X-Twitter-Media-Downloader-Userscript) detects HLS but does not join split tracks. [X Media Downloader](https://github.com/wangsen2020/x-media-downloader) offers progressive MP4 selection. These are upstream scope comparisons, not measurements of their quality or performance.
- [Mediabunny 1.66.5](https://mediabunny.dev/guide/packets-and-samples) was tested separately on three locally authored 720p120 DASH fixtures. Simply copying packets lost 1,024 decoded PCM samples in the 48 kHz fixture. Using a shared timeline, not shifting each track independently, matched the reference FFmpeg output's 240 decoded video frame hashes and timestamps and all PCM bytes in the original, B-frame and delayed 44.1 kHz tests. MediaForge does not bundle this candidate or enable browser split-track saves yet. Nontrivial edits, discontinuities, additional track offsets and true browser memory/disk use remain release gates.
- Width and bitrate must describe the selected rendition URL, not the post or its preview. Duplicate observations can provide complementary evidence only for the same exact URL. Keep unmeasured bitrate unknown; reject invalid dimensions. Owned feed fixtures exercise progressive quality selection when a higher-bitrate preview and two same-size originals arrive separately.

### December 8 follow-up: original X photo versus hosted UI art

- [gallery-dl-rs, pinned source](https://github.com/aagedal/gallery-dl-rs/tree/e6f00b9590ef57a1b7ecfb3133dc622ce237c6b8) documents an ordered original-to-smaller chain, keeps media/post archive identity stable, and explicitly separates posters from video. Its authors have not verified signed-in live X extraction. The GPL-2.0 implementation is a behavior reference, not a bundled dependency.
- [Twitter/X Media Downloader](https://greasyfork.org/en/scripts/560318-twitter-x-media-downloader) offers per-image and visible-batch controls and advertises choosing progressive MP4 by bitrate. Compare single-click behavior and archive usability on equivalent selections, and test a fixture where preview bitrate and video resolution disagree. Do not treat a composite image or a selected poster as the original attachment.
- [tw-dl](https://greasyfork.org/en/scripts/594566-tw-dl) advertises multiple attachments and support for quoted/reposted media. MediaForge should keep those visible for discovery where allowed, without counting them toward an owner-only creator download.

MediaForge's original-photo rule applies to a single photo path on the first-party X image CDN. A selected avatar or video poster retains its actual URL. The regression test exercises the request passed to the download service, not just URL formatting. It does not prove provider availability. For a future opt-in fallback, verify asset identity, actual decoded dimensions, transfer completeness and source provenance; a fallback must be labeled as such, never reported as the original. A provider refusal must remain visible.
### Split fMP4 in Chromium: preserve the source, not merely produce an MP4

- [yt-dlp's format selector](https://github.com/yt-dlp/yt-dlp#format-selection) is the reference for ranking independently encoded formats. [Cobalt's API](https://github.com/imputnet/cobalt/blob/main/docs/api.md) distinguishes maximum selection from local remuxing; these are separate choices. [X Media Pro](https://greasyfork.org/en/scripts/592581-x-media-pro) documents one-click original images and quoted media, which should not change which post owns an attachment. These are feature references, not equivalent timing benchmarks.
- Using the extension's acquisition code and a private Rust/WebAssembly mux candidate in real Chromium, four clear H.264/AAC HLS fixtures matched the [FFmpeg](https://github.com/FFmpeg/FFmpeg) reference for encoded packet hashes, presentation/decode times, durations, decoded pictures, and every decoded audio byte. The test never fetched a lower-resolution preview even though it advertised higher bitrate. Cases covered 720p120, B-frames, delayed 44.1 kHz audio, and variable cadence. Truncation refused the file without a download. The browser mux is not yet part of the public extension.
- Publication still needs packaged sidebar acceptance, realistic input limits, cancellation, and visible failures. Keeping an encoded stream intact is separate from GIF conversion. No one should read this fixture proof as a promise for every site or for protected, denied, or unavailable originals.

### Byte-range HLS comparison

[RFC 8216](https://www.rfc-editor.org/rfc/rfc8216.html#section-4.3.2.2) defines explicit offsets and implicit offsets after a preceding range of the same resource. [Sniffls](https://github.com/nuoyax/sniff-hls) documents a browser-side CMAF path and a separate-track remux path. MediaForge intentionally admits a narrower byte-range path: one complete, contiguous clear in-band file with exact partial responses and a stable strong ETag, without remuxing it. The browser fixture checks byte-for-byte output and rejects a changed representation mid-download. Split byte-range playlists and protected streams are not part of this comparison.

HTTP range behavior: [RFC 9110 §14.2](https://www.rfc-editor.org/rfc/rfc9110.html#section-14.2) allows an origin to ignore a range request. The compatible single-file path now accepts that first complete response only when its length and every declared MP4 slice verify. The packaged test preserves original bytes and rejects a malformed final slice of the exact same length. This does not address multi-file, split byte-range, encrypted, or access-restricted media.

The browser DASH planner reuses the native Rust parser and packages a local Wasm decoder for the manifest only. [MPEG DASH schema](https://github.com/MPEGGroup/DASHSchema) supplies the format reference; the allowed subset is intentionally much narrower. The owned test retains the same 1280x720, 120 fps decoded frames and original audio as the independent FFmpeg reference, even with a smaller higher-bitrate decoy. No connection or credential sharing is required beyond the open source origin.

### X progressive MP4: size evidence belongs to the exact file

[yt-dlp's X extractor](https://github.com/yt-dlp/yt-dlp/blob/2026.12.06/yt_dlp/extractor/twitter.py) reads progressive rendition dimensions from the media URL. MediaForge prefers the dimension pair from the exact X CDN rendition path over conflicting generic metadata, without inferring it for a legacy path that has no pair. The Chromium creator fixture marks a 640×360 file 3840×2160 and gives it a higher bitrate; the same attachment's 1920×1080 rendition is still the one requested. A different attachment's 4K file is excluded. This is a controlled selection test, not a claim about a live X account.

### Measure the shipped extension, not just a model

Run `node tools/browser-scale.cjs` with Playwright Chromium available and optionally set `MFGX_EXTENSION_DIR` to an extracted release. The loopback page contains 2,400 extra DOM blocks and four real media sources (article image, iframe image, CSS background, open Shadow DOM). The installed extension must find all four in its real sidebar. A separate, seeded 20,000-record sidebar run checks sorted results, retention of selection across filtering, and bounded initial card mounting. The fixture reports first-query and warm discovery latency, actual filter/render timings, and sidebar JavaScript heap. It does not measure full browser startup, process-wide memory, protected or cross-origin frames, or activity on real accounts. No machine-independent timing threshold is used.

### X photo hover: original quality is per attachment

[X Enhanced Gallery](https://github.com/PiesP/xcom-enhanced-gallery) offers an
original-quality gallery in a userscript and browser extension.
[Twitter Click'n'Save](https://github.com/AlttiRi/twitter-click-and-save)
provides individual original-image actions and describes image renditions that
may be unavailable. Their single-item experience sets the comparison: the
selected photo, not the first photo in the post, is the unit of downloading.

The isolated Chromium test now covers a matching second photo, an avatar with
the same filename as that photo, and an attachment missing from structured
metadata. MediaForge requests the selected photo's original rendition; the
avatar stays its own URL. A thumbnail's decoded dimensions are not used for
another file. This verifies the real hover action's requested URLs, not live
X downloads, upstream success or comparative speed. No upstream code is bundled.

### Open Graph discovery: URLs only

[Open Graph structured properties](https://ogp.me/#structured) distinguish
media URLs and alternate URLs from numeric dimensions, text labels and MIME
types. MediaForge keeps URL-bearing properties without creating fake downloads
from their sibling fields. The packaged Chromium fixture preserves five
declared image/video URLs while excluding six non-URL values in two viewport
sizes. Card assets are still metadata discoveries, not certified originals.

### Responsive sources that share a thumbnail

The [HTML image-selection rules](https://html.spec.whatwg.org/multipage/images.html#selecting-an-image-source)
allow alternative art direction in one picture. When the same displayed URL
is listed in two eligible groups, the displayed URL alone cannot prove
which set of larger files belongs to it. The Chromium fixture verifies that
MediaForge keeps that image rather than downloading a linked alternate crop
as an original. Unambiguous desktop and mobile crops still save their largest
declared files byte-for-byte. This is a regression test, not a speed comparison.

### JSON-LD fields are not all interchangeable

Schema.org documents [contentUrl](https://schema.org/contentUrl) as the actual
media URL and allows [image](https://schema.org/image) to be an ImageObject
or URL. The browser fixture rejects non-URL placeholder values and local node
references, resolves relative media at the document base, and keeps distinct
declared files including a lossless audio alternate. A structured link is a
candidate, not proof it can be downloaded or is the master.

### Opaque media URLs with declared formats

[Schema.org's encodingFormat](https://schema.org/encodingFormat) identifies the
MIME type of a media representation. When a URL has no file extension, use a
single supported declaration as a hint without overruling an explicit suffix
or guessing among conflicting declarations. The Chromium fixture saves an
opaque FLAC endpoint with the proper name and byte-identical audio, and refuses
to save an opaque HLS playlist as a complete direct file. These are synthetic
acceptance cases, not proof of uploader originals or live provider results.

### TikTok: distinguish a permitted file from a playback rendition (2026-12-08)

Compared [yt-dlp 2026.12.06](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.06)
for independently ranked video formats, [gallery-dl 1.32.22](https://github.com/mikf/gallery-dl/releases/tag/v1.32.22)
and [gallery-dl-rs](https://github.com/aagedal/gallery-dl-rs) for ordered post
items, and [Cobalt](https://github.com/imputnet/cobalt/blob/main/docs/api.md)
plus its [userscript pattern](https://greasyfork.org/en/scripts/585478-cobalt-downloader-for-youtube-tiktok)
for one-click and picker ergonomics. These are source comparisons, not measured
TikTok fidelity rankings. No cookies, URLs or credentials are sent to a proxy.
[TikTok's download guidance](https://support.tiktok.com/en/using-tiktok/exploring-videos/video-downloads)
distinguishes creator-enabled saves from playback. Its
[portability API](https://developers.tiktok.com/products/data-portability-api/)
covers authorized first-party exports for eligible EEA/UK users, not arbitrary
creators or all users. The documented example post played in Chrome but did
not expose a Save action in the checked desktop controls. Do not treat that
as a site-wide finding or bypass it.

The isolated Chromium test preserves explicit, visible supported download
links tied to the matching permalink. It excludes previews, hidden controls,
lookalike hosts and other posts, keeps photo order, and leaves unsupported posts
as page links. A declared download is not proof of source-master quality.
No live TikTok download, credentials, content rights transfer or full-site
coverage was established.
