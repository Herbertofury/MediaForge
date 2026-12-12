# Changelog

## 0.5.71

- Separate TikTok post links and playback previews from visible, explicitly downloadable files attached to the selected post. Preserve declared file URLs and slideshow order without labeling them as masters.

## 0.5.70

- Report when a single media download returned an HTML page instead of showing a false success. Valid saves, browser cancellations, and Save As behavior remain unchanged.

## 0.5.69

- Use an unambiguous declared media format for extensionless URLs. Lossless FLAC keeps its filename and bytes, and opaque adaptive playlists are not saved as complete direct files.

## 0.5.68

- Resolve structured media links against the page base and reject placeholder objects, numbers, and same-document references as files.

## 0.5.67

- Preserve the displayed image when responsive sources share a thumbnail but identify different crops. Known alternate renditions are never promoted to originals.

## 0.5.66

- Find actual social-card media without listing image descriptions, dimensions or MIME types as downloadable files.

## 0.5.65

- Save the exact X photo under the pointer. Avatars and photos missing from post metadata no longer download a neighboring attachment.

## 0.5.59

- Accelerate GIF color mapping in Clean and Fast modes with Rust WebAssembly. Keep their existing palettes and exact output, preserve the previously shipped Maximum mode, and fall back to JavaScript when needed.

## 0.5.57

- Download the verified public-domain primary JPEG of a Met collection work directly from the sidebar. The action uses the official Open Access catalog and never substitutes a preview.

## 0.5.56

- Accelerate maximum-quality GIF color mapping with bundled Rust WebAssembly. Keep the original palette, frame timing and exact GIF bytes, with the existing JavaScript path as a fallback.

## 0.5.55

- Include higher-quality renditions declared by an X player when they match the same attachment. Keep unrelated media out of the creator selection and preserve each file's own resolution and bitrate.

## 0.5.54

- Report a video resolution only for the rendition the browser actually measured. Other declared files remain available without inheriting the playing video's dimensions.

## 0.5.53

- Speed up the GIF color-mapping stage with exact cached dither arithmetic and closer bounds on palette searches. Palette indices, frame delays, and output bytes stay the same.

## 0.5.52

- Keep a linked responsive preview out of the default bulk selection when its larger image is available. All still shows the preview for manual selection, and an image used independently on the page is not hidden.

## 0.5.51

- Do not mistake a link to a known responsive preview for a full-size original. Save the largest declared version of the image crop the browser is showing, unless the page names a separate original.

## 0.5.50

- Keep explicit checkboxes and Clear choices during a rescan of the current document. Items found later do not undo a Clear.
- Keep separate tabs and reloads separate even at identical URLs. Bulk actions recheck the active source before starting.

## 0.5.49

- Read JPEG, PNG, GIF, and WebP dimensions from at most 32 KiB of encoded headers instead of loading the entire remote image to measure it. If a host ignores the range request, leave dimensions unknown rather than downloading it in the background.
- Preserve the preview already found on the page when a later scan finds another link to the same original.

## 0.5.48

- Save the original file exposed by a NASA Image and Video Library item without pulling original bytes just to show the gallery.
- Keep NASA's recognized preview copies visible in All without mistaking them for the original or including them in the default selection.

## 0.5.47

- Save the full uploaded file from English Wikipedia File pages that explicitly link to a shared Commons original. Local Wikipedia uploads and ordinary article pages are not treated as Commons originals.
- Older Commons revisions are labeled in All results and excluded from automatic selection in Best content.
- Save the uploaded MIDI file from Commons rather than the player's Ogg or MP3 rendering.

## 0.5.46

- Keep download buttons and keyboard focus in place while a gallery updates file sizes or dimensions. Preserve the already visible results instead of rebuilding the entire gallery on each update.
- Commons photos use available Wikimedia thumbnails and do not fetch the full upload just to populate file dimensions.

## 0.5.45

- Do not mistake Wikimedia Commons file-description pages and map links for original media. The actual uploaded file remains separately downloadable.

## 0.5.44

- Wikimedia Commons File pages show the uploaded original first, separately from player transcodes. Save the original file without converting it, with no added permissions or sign-in.

## 0.5.43

- Save supported clear DASH presentations whose tracks share a complete segment template. Existing per-track templates still work, and unclear overrides are refused without changing quality or saving a partial file.

## 0.5.42

- Retry one short-lived server failure on the same original HLS or DASH media segment without substituting a lower-quality version. Access denials, server back-off, interrupted bodies, and byte-range responses are not retried. A persistently broken stream still saves nothing.

## 0.5.41

- Keep Settings open and explain when saved preferences are still loading. Controls no longer accept an edit that startup could overwrite; failed reads offer Retry without writing defaults.

## 0.5.40

- Save supported clear DASH streams that name segments using their original timestamps, as well as streams that number them. Each track keeps its own clock; the existing protection and completeness checks are unchanged.

## 0.5.39

- Save supported clear same-origin DASH streams as MP4 without re-encoding the original H.264 video or AAC audio. This first browser route supports static single-period presentations with explicit segment timelines and one unambiguous audio track. Protected, external, dynamic, and incomplete presentations still refuse without saving.

## 0.5.38

- Preserve supported clear in-band PQ and HLG HDR without changing the video, audio or color metadata. MediaForge labels HDR only when the original MP4 agrees with the playlist, and does not guess between same-size, same-frame-rate variants with different ranges. Protected content and HDR split tracks remain unsupported.

## 0.5.37

- Preserve supported in-band H.265/HEVC MP4 streams at their original quality. Before saving, MediaForge verifies that the actual video track matches its declared format. Clear in-band streams only; no change to the separate-track muxer or extension permissions.

## 0.5.36

- Save supported clear in-band AV1 MP4s without re-encoding. For supported playlists without a codec declaration, MediaForge checks the actual video and audio track descriptions before saving. It refuses unsupported types, contradictory declarations and unresolved quality ties rather than downloading a lower rendition. The H.264/AAC split-track path is unchanged.

## 0.5.35

- Save a uniquely largest supported HLS rendition even when its playlist omits frame rate. The status reports that it is unknown instead of guessing. Equal-resolution choices with missing frame-rate information still stop rather than silently picking one.

## 0.5.34

- Use **Save as…** on a supported clear stream to choose the filename and destination for that save without changing global download preferences. The regular button still follows your existing defaults. Both paths verify the original MP4 before handing it to the browser.

## 0.5.33

- Save the exact original MP4 when a compatible byte-range stream server returns the entire file instead of individual ranges. MediaForge reads that response just once and validates every declared fragment before offering the download. Partial responses still require a consistent strong ETag.

## 0.5.32

- Save supported clear in-band HLS byte-range streams as the original MP4. A single contiguous source, verified range sizes and a stable strong ETag are required; a changed or incomplete source never produces a download.

## 0.5.31
- Read one video fragment and one audio fragment at a time in parallel for disk-backed split HLS. The next fragment in either track waits for verification and staging; the memory-only and in-band download paths are unchanged. A failed response cancels a still-pending sibling request and never publishes partial output.

## 0.5.30
- Save larger supported clear split HLS without keeping a full video in browser memory. The sidebar stages verified video and audio in temporary browser storage and writes a standard MP4 without re-encoding. The disk-backed split path supports up to 128 MiB of input, subject to browser storage limits. The 15 MiB memory-only fallback and existing in-band saves are unchanged.
- A canceled or incomplete save does not publish an MP4 or silently substitute a lower-quality rendition.

## 0.5.29
- Save supported clear HLS that delivers H.264 video and default AAC audio as separate fragmented MP4 tracks. MediaForge selects the best advertised picture quality, then combines the original encoded tracks without re-encoding or substituting a preview.
- Clear split streams are limited to 15 MiB of input in the browser. In-band HLS keeps the existing disk-backed path. Unsupported or incomplete streams remain visible; no partial MP4 is saved.

## 0.5.28
- Add a separately downloadable Windows x64 preview of the optional Rust media tool. It runs from the extracted ZIP without Cargo or the Visual C++ redistributable. The package includes notices, a build receipt and checksums. FFmpeg is not bundled or required for the direct download modes.
- Add immediate CLI help, version and machine-readable capabilities. No browser integration or permission change.

## 0.5.27
- The native clear HLS and DASH tool rejects repeated, skipped or out-of-order MP4 fragments before saving. Supported split DASH also validates the role of each audio and video initialization; valid streams keep their existing bytes and timing.

## 0.5.26
- Prevent ZIP exports from silently leaving selected media behind. If a selection mixes regular downloads with streams, page-only blobs or unavailable players, show how many cannot be archived and require an explicit revised selection.
- Stream MP4 and JSON manifest downloads now use the same Downloads-relative folder setting as direct files and ZIP archives. Save As for streams is unchanged.

## 0.5.25
- Request original-quality X post photos only on known photo paths; keep separately selected avatars and video posters on their real URLs. An unavailable original is not silently replaced with a preview.

## 0.5.24

- The optional native Rust helper adds a clear split HLS preview: it selects the default audio for the best evidenced video and preserves both original tracks through a local stream copy. Unequal segment counts are allowed; missing, repeated, mismatched, or cross-origin material is rejected. See the source archive for build and usage. Browser support is unchanged.

## 0.5.23

- Refuse a clear HLS download when movie fragments repeat, skip ahead, or arrive out of order, even if each URL returns a full HTTP response. No final file is saved on failure. Valid streams still keep their source bytes.

## 0.5.22

- Keep reported bitrate and dimensions attached to the exact X video file they describe. A high-bitrate preview can no longer inflate another rendition and cause the wrong original to be saved.
- Combine complementary quality evidence across discoveries of the same file and ignore invalid dimensions and bitrates. Direct downloads still preserve original bytes.

## 0.5.21

- Save larger supported HLS streams without keeping the full video in memory. Verified fragments move into temporary browser storage, with a 512 MiB cap when disk staging is available. The 64 MiB memory-only route is still available where the browser lacks disk staging.
- Stop safely on cancellation, incomplete media, a busy save in another panel, or a storage error. The current save stages only its own file and retains the original stream bytes.

## 0.5.20

- A browser-complete response explicitly identified as a web page is no longer counted as saved media. The receipt shows the issue and leaves the browser file untouched.
- ZIP export rejects a web page in place of selected media instead of silently archiving it. Real originals and generic-MIME media still keep their exact bytes.

## 0.5.19

- Save supported clear HLS directly from the sidebar as a complete MP4, without re-encoding or sending cookies. Ranked variants choose picture detail and frame rate before bitrate. Shows checked fragments and waits for a verified browser save.
- First browser support is intentionally bounded: same-origin on-demand H.264/AAC fragmented MP4 with in-band audio, up to 64 MiB. Protected, redirected, refused or incomplete transfers stop without fallback. The standalone helper remains separate.

## 0.5.18

- Keep HLS playlists, DASH manifests and individual fragmented MP4 segments out of direct downloads, ZIP exports and GIF conversion. Show that they are stream metadata or partial media instead of reporting a misleading saved file.
- Direct media still saves untouched. The separate Rust preview in the source archive can handle some clear HLS and DASH streams; it is not bundled into the browser extension.

## 0.5.17

- Download the largest comparable rendition of the image the page is actually showing, instead of a different crop or a lazy placeholder.
- Preserve responsive URLs as supplied, including comma-bearing filenames and signed query values; do not mark a large rendition as an original without source evidence.

## 0.5.16

- Use the best observed source for X video and GIF downloads and ZIPs, and request the original for recognized X photos. Don't recode originals.
- GIF conversion retries the best source first and never silently uses a lower-ranked rendition. If another verified same-attachment source exists, choose it explicitly. Access refusals never trigger fallback.

## 0.5.15

- A saved GIF receipt shows the primary or alternate source and the decoded video and exported GIF dimensions separately. The receipt survives a sidebar reload, without storing the source address.

## 0.5.14

- Stop a GIF before it starts saving. MediaForge cancels the pending download or frame read, reports that nothing was saved, and does not fall back to another rendition after you stop it.

## 0.5.13

- Prevent short clips from hitching on their final GIF frame in Chromium. Animated frame holds stay at least 20 ms while preserving duration to the nearest centisecond. Retain the opening and closing samples when both fit; an extremely short clip can contain only one compatible frame.

## 0.5.12

- If the highest-quality GIF source transfer ends before the promised length, retry that rendition once before checking another. Incomplete bytes never reach the encoder. If every source fails, the converter reports the error and offers Retry.

## 0.5.11

- On an X profile’s Media tab, filter loaded videos and GIFs to that creator before selecting a batch. Unattributed, copied and unobserved posts are excluded from this filter only. Other discovery modes stay unchanged.
- Creator-scoped actions recheck the active profile before export. A list of loaded matches is not an account-wide archive.

## 0.5.10

- X media keeps its source author when a higher-quality rendition arrives without author metadata. Explicit reposted attachments or conflicting source authors no longer inherit the enclosing post author.
- X post controls reject lookalike status links from other sites without changing rendition choices, selection or permissions.

## 0.5.9

- Recover acknowledged batch downloads if the extension worker stops while queueing. The sidebar distinguishes known downloads, one uncertain start, and files not attempted. No downloads are automatically started again.

## 0.5.8

- Faster maximum-quality GIF color mapping on larger, richly colored frames. Palette, tie-breaking, dithering and frame timing are unchanged.
- Added a complete animated GIF equivalence test and a repeatable synthetic benchmark.

## 0.5.7

- Keep a sidebar receipt for the latest batch, with browser-confirmed saves, pending downloads, interruptions, and skipped items.
- Preserve the receipt across sidebar reloads and distinguish page-local or unverified transfers from saved files.
- Read download settings once per batch instead of before each direct file.

## 0.5.6

- Show a persistent GIF error and actionable retry, instead of closing the converter after failure.
- Retry a transient source read once, retain clip settings on recoverable renditions, and retry known failed saves from the encoded result without converting again.
- Report closed worker tabs and uncertain saves in the sidebar; never claim an incomplete download was saved.


## 0.5.3 release candidate | 2026-12-07

- A late frame seek or decode failure can now restart a full X GIF on a direct rendition already recorded for the same attachment. Partial GIF state is discarded before retry; only one completed export is downloaded.
- Explicit access refusals, Clip cancellation, encoding or size-limit errors, and interrupted downloads do not start a second attempt.

## 0.5.2 release candidate | 2026-12-07

- X posts containing ordinary videos as well as X animations now get a GIF action. The action updates when playable renditions arrive after initial render, uses the selected post, and reports a completed save or specific failure in the source tab.
- Rejects fragments, playlist and error-page responses before encoding. If a rendition is stale, partial or undecodable, tries a complete direct rendition already observed for the same X attachment. Explicit access refusal is not retried.
- Quick GIF and Clip GIF use common browser-video eligibility rather than a hard-coded MP4-only suffix. Existing GIF timing, quality controls and ZIP behavior are unchanged.

## 0.5.1 release candidate | 2026-12-07

- Added **Clip GIF** for direct MP4/WebM in the media gallery. Preview, set in/out points from the playhead or type seconds, and export only the selected range.
- Quick **GIF** still exports the whole video with the same quality and settings. An invalid range or Cancel does not start a download.
- The extension’s gallery tab can start its own media jobs, and its GIF/ZIP worker tabs can retire their own completed jobs. Other extension pages and unrelated job IDs remain excluded.

## 0.5.0 release candidate | 2026-12-07

- Added local, disk-backed stored ZIP/ZIP64 streaming. The worker retains selection order and at most four ongoing fetches, without buffering the full archive in JavaScript.
- Rejects partial or unverifiable HTTP payloads; genuine full-range responses remain supported. Avoids case-insensitive extraction collisions and reports success only on a completed browser download.
- Preserves the previous in-memory ZIP32 writer on configurations where private temporary-file support is unavailable.
- Installs from version-matched Opera GX and Chromium packages built from committed Git objects; excludes checkout internals and untracked files, with portable SHA-256 checksums.

## 0.4.1 - 2026-10-01

- Added a two-phase **instant content lane -> lossless deep scan** pipeline. The side panel now asks the top frame for semantic/visible media first, paints it, then starts the all-frame/style/network/Shadow-DOM deep scan.
- X/Twitter instant discovery now scans currently mounted tweet articles and already-captured X API media directly, so post images/video appear before site chrome, sports widgets, avatars, or stylesheet assets.
- Added X-specific semantic hints for post media, avatars, sidebar/navigation chrome, promoted placements, viewport visibility, and content priority.
- Hardened Best Content classification for `pbs.twimg.com/media`, `video.twimg.com`, profile images, `ton.twimg.com` sports/product assets, and `abs.twimg.com` UI assets.
- Best Content + Page Position now prioritizes actual semantic content and nearby viewport media while preserving page order inside each priority tier.
- Fixed a duplicate open-Shadow-DOM registration bug that could make deep scans traverse the same shadow root twice.
- Added per-tab deep-scan single-flight so overlapping panel/navigation refreshes reuse the same all-frame scan instead of duplicating it.
- Restricted X original-photo URL rewriting to real `/media/` photo resources instead of rewriting unrelated `pbs.twimg.com` profile assets.
- Added a parity-checked time-to-first-useful-X-media benchmark. On the release environment the staged instant lane measured **548.06x faster / 99.82% less pre-first-content CPU time** than the synthetic old full-deep-before-render path, while returning the identical first post-media URL. This is a deterministic microbenchmark, not a universal browser-wall-clock claim.
- Existing 20,000-record side-panel parity benchmark remains **16.49x faster / 93.94% less CPU time** than its baseline; 30,000-record cached smart classification remains **274.25x faster / 99.64% less CPU time** in this release environment.
- Automated suite expanded to **23/23 passing** plus manifest/security/static validation.

## 0.4.0 - 2026-10-01

- Added cached smart media classification and quick Best/All/Photos/Video/Audio/Ads/UI filters with no record deletion.
- Added provider-aware YouTube, Spotify, SoundCloud, and Bandcamp semantic records plus JSON-LD/resource-hint media discovery.
- Expanded direct audio format support.
- Fixed long-video GIF corruption by waiting for compositor-delivered decoded frames after seeks.
- Added exact long-run GIF centisecond timing, exact duplicate-frame folding, chunked encoder output, and stable 256-color ordered dithering.
- Removed the old 5,000-frame conversion cap; fail-safe output boundary prevents partial/corrupt giant GIFs.
- Prioritized complete metadata probing so likely content resolves before page chrome.
- Added 30k-record smart-filter benchmark (173.5x faster cached repeated filtering in release environment) and long-GIF regression tests.
- Automated test count: 20.


## 0.3.1 - 2026-10-01

- Moved complete deep snapshots into Chromium Prioritized Task Scheduling background tasks so every `scheduler.yield()` continuation inherits background priority instead of competing with page input/rendering.
- Added precomputed per-record search text, lowercase search text, host, filename, and pixel-count fields so repeated search/filter/sort passes stop reparsing URLs and rebuilding strings.
- Snapshot filter controls once per render instead of querying panel DOM controls for every media record.
- Reused one `Intl.Collator` for filename sorting instead of constructing locale collation work inside every comparator call.
- Switched selected-record lookup to the existing O(1) record map rather than rescanning the full media array.
- Scheduled automatic metadata enrichment as background work after first paint unless the active sort needs metadata immediately.
- Coalesced tab update reloads to avoid duplicate scans during navigation bursts.
- Added a parity-checked 20,000-record CPU benchmark. On the release build environment, median search/filter/name-sort time fell from 951.204 ms to 66.130 ms: **14.38x faster / 93.05% less CPU time**, with identical result count and checksum.
- Added two regression tests for the new side-panel fast path; total automated tests increased from 14 to 16.

## 0.3.0 - 2026-10-01

- Reworked deep discovery into a cooperative async snapshot that yields to Chromium between chunks.
- Removed generic-page eager deep-scan warmup and full-page MutationObserver; generic deep discovery now runs only when the panel asks for it.
- Added feature-detected Prioritized Task Scheduling (`scheduler.yield` / `scheduler.postTask`) with idle/timer fallbacks.
- Replaced X's mutation-time whole-document article sweep with dirty/new-article targeting.
- Replaced seven core DOM media selector passes per root with one union-selector collection pass.
- Made open Shadow DOM discovery incremental/cooperative instead of repeatedly allocating full-page `querySelectorAll('*')` results.
- Added a buffered `PerformanceObserver` resource cache and stylesheet-media cache with targeted invalidation.
- Virtualized the side panel into 72-card batches while preserving full logical selection/filter/sort coverage.
- Added near-viewport thumbnail activation with `IntersectionObserver`.
- Added CSS layout/paint/style containment on media cards alongside `content-visibility:auto`.
- Coalesced UI renders into animation frames and debounced search input.
- Added metadata single-flight de-duplication and browser-cache-friendly HEAD/Range probes.
- Added an O(1) record-id lookup map for per-card actions.
- Added `npm run perf:model` plus a performance-contract test. Reference workload reductions: 99.58% fewer repeated X article inspections, 96.40% fewer initial card constructions for a 2,000-item gallery, and 85.71% fewer core selector passes per root.
- Added a full GitHub Wiki source set and repository documentation mirror.
- Expanded automated tests from 13 to 14.

## 0.2.0 - 2026-10-01

- Rebuilt the Opera GX side-panel media library around bulk-downloader workflows.
- Added instant text search and `/regex/flags` matching across media metadata.
- Added sorting by page position, real file size, megapixels, width, height, type, filename, and URL.
- Added preset and custom file-size / dimension filters, orientation filters, same-host filtering, and unknown-metadata filtering.
- Added persistent multi-selection, select-visible, invert, clear, selected byte totals, and compact/list layouts.
- Added local ZIP export, URL copying, JSON manifest export, and Google Lens reverse-image action.
- Added batched HEAD + byte-range metadata probing with short-lived caching for accurate file-size display/sorting.
- Added deep all-frame media discovery with MV3 scripting, open Shadow DOM traversal, lazy/original image attributes, srcset/picture candidates, linked media, CSS/stylesheet assets, page metadata, Resource Timing media, SVG images, video posters, audio, and iframe aggregation.
- Added page-scoped blob/data media handling and preserved X best-quality/original behavior.
- Added a local ZIP32 writer with CRC32 plus integrity tests.
- Performance pass: deep scan runs on demand; stylesheet/resource inspection replaces a full-page computed-style sweep; media cards use `content-visibility` and lazy thumbnail decoding.
- Expanded automated tests from 8 to 13 before final QA.

## 0.1.0 - 2026-10-01

- Initial MediaForge GX extension.
- Best-quality X MP4 rendition selection by resolution, then bitrate.
- Original X photo downloads.
- X animated-GIF detection with MP4 or real GIF export.
- Local GIF89a conversion with adaptive per-frame palette.
- X inline download/GIF buttons.
- Picviewer CE+ toolbar bridge.
- Generic hover media toolbar and fullscreen viewer.
- Opera GX / Chromium side panel with bulk downloads and settings.
- Automated parser, filename, GIF-core, syntax, permission, and manifest checks.
