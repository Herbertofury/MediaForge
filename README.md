# MediaForge GX

A local-first Opera GX / Chromium media toolkit for **deep current-page media discovery**, **high-speed bulk selection/filtering**, **best-quality X.com downloads**, **real GIF export**, **ZIP packaging**, and **Picviewer CE+ integration**.

Open **Settings** from the top of the sidebar to change download, GIF and
appearance behavior without scrolling past the media list. Preferences save
locally; use **Escape** or **Close settings** to return to the same list.

## Script Workshop evaluation

On the current development branch, **Script Workshop** opens a local,
read-only catalog and userscript metadata inspector. It does not install
or run scripts. The [acceptance matrix](docs/WORKSHOP-ACCEPTANCE.md)
explains the preview, existing media behavior, and the next-release hold.

## Save a stream at source quality

Choose **Save stream MP4** for supported clear same-origin HLS, or **Save as…**
to choose the filename and destination just for that download. MediaForge
retains the encoded video and audio without re-encoding. Separate H.264/AAC
fragmented MP4 tracks are supported when the matching audio is unambiguous.
The in-band path can also preserve supported AV1 and HEVC variants, and verifies the
actual track descriptions when the playlist does not declare codecs. Supported
clear in-band PQ and HLG are copied as-is after verifying MP4 color metadata.
A uniquely highest-resolution stream can be saved without a declared frame rate;
MediaForge reports that the frame rate is unknown and does not guess at an
equal-resolution tie. The disk-backed split path accepts up to 128 MiB of input where browser
temporary storage is available; the memory-only fallback remains 15 MiB.
In-band HLS keeps its separate 512 MiB limit and can also save a complete MP4
served as contiguous byte ranges in a single file. The origin may return
one complete response of exactly the declared length, or exact partial
responses with a consistent strong ETag. No re-encoding,
extra host permission, preview fallback, or split byte-range tracks. For larger
compatible clear streams,
the separately published [native Windows tool](https://github.com/Herbertofury/MediaForge/releases/tag/v0.5.28)
is available. The browser can also save supported clear same-origin DASH
(static single-period H.264/AAC with explicit segment timelines and numbered
or timestamp-addressed segment files). Unsupported,
access-restricted, and incomplete streams do not
silently save a preview or a partial file.

## Direct-download recovery in the held Workshop candidate

If you cancel a direct file download, **Retry download** in the sidebar
tries the same original again. It is available only while the original
source document and media are still current. Reloading or leaving the page
clears the shortcut. MediaForge does not automatically retry, renew a
restricted link, or offer the shortcut for access denials, expired media,
or saves with an uncertain outcome.

Reopen the sidebar on the same tab in the same browser session to check the
latest direct HTTP download started there. MediaForge asks the browser
for that existing download ID; it does not start a replacement. The receipt
keeps no addresses or names, and **Dismiss file status** forgets it.

If a media URL returns an HTML page, JSON document, or a
[RFC 9457 problem response](https://www.rfc-editor.org/rfc/rfc9457.html)
with a success status, the sidebar does not count it as saved media.
An individual file the browser already saved is left untouched; a ZIP
containing such a response is not downloaded. This checks the server's
declared response type, not file contents, and does not reject ordinary
generic binary media, SVG, or WebVTT.

## 0.5.3 release candidate

On X use **GIF** on the post or the individual video. The control uses the post’s latest observed media, even if the playable file arrives after the post renders. If an already observed file is stale or incomplete, it can use another direct rendition of the same attachment. The source tab reports saved or explains why the file could not be read. Protected players, page URLs with no playable rendition, and unsupported codecs are not turned into partial GIFs.

## 0.5.1 release candidate

If a converter tab closes before saving begins, **Retry last GIF** in the
sidebar reopens the same original source with its previous quality, frame
rate and size settings. This is an explicit retry for the last closed job
within the current browser session (up to 15 minutes). Clip exports restore
the start and end you chose, then ask you to confirm them again. If saving had already started and its outcome
is uncertain, check Downloads rather than creating a duplicate. The
sidebar does not retry access-denied or rate-limited sources on your behalf.

Use **Clip GIF** on a direct MP4 or WebM in the gallery. Preview it, set start/end by playhead or seconds, then choose **Export GIF**. For the untouched quick full-video path, use **GIF**. The clip editor is local and does not change gallery settings or upload the source. The input determines quality; protected/player-only streams stay unsupported.

## 0.5.0 release candidate

**Local ZIP/ZIP64 streaming:** Selected bytes stream into a temporary browser-private file, in selection order and without uploading the archive. Up to four approved media fetches can be in flight. For compatibility, unavailable private storage falls back to the original ZIP32 writer.

## 0.4.1 highlights — instant real content, deep scan later


MediaForge GX 0.4.1 keeps the complete 0.4 feature set but changes **when** work happens so the user sees useful media first instead of waiting for every stylesheet, iframe, resource-timing entry, and page-chrome asset. The side panel now has two lanes:

1. **Instant content lane** — top-frame semantic/visible media, X tweet articles, already-captured X API media, and provider-page records. This paints first.
2. **Lossless deep lane** — the existing all-frame DOM + Shadow DOM + stylesheet + metadata + resource cache scan runs afterward at cooperative/background priority and merges into the same result set.

No media source was removed. **All** still exposes the complete deep result set. On X, Best Content now explicitly recognizes post media (`pbs.twimg.com/media`, `video.twimg.com`) and demotes profile images, sports/product chrome, sidebar/navigation assets, trackers, and promoted/site UI.

The existing performance/reliability architecture remains:

- on-demand cooperative deep snapshots with `scheduler.yield()` when available and safe fallbacks elsewhere;
- dirty-article X updates instead of full-article rescans on every mutation;
- one union-selector DOM collection pass per root for the core media sources;
- cooperative, cached open-Shadow-DOM discovery;
- cached stylesheet extraction and `PerformanceObserver` resource capture;
- 72-card side-panel virtualization plus near-viewport thumbnail activation;
- animation-frame-coalesced UI rerenders and debounced search;
- metadata request single-flight + TTL caching;
- a checked-in workload performance contract (`npm run perf:model`);
- a time-to-first-useful-media contract (`npm run perf:first`);
- pre-indexed search/sort fields and one filter-state snapshot per render (`npm run perf:ui`).
- **Best content** quick filtering that hides probable ads/promos, trackers, icons, emoji, avatars, loading art, and stream fragments without deleting them; **All** always restores the complete scan.
- YouTube / Spotify / SoundCloud / Bandcamp provider-aware semantic records, plus direct MP3/M4A/AAC/OGG/Opus/WAV/FLAC discovery.
- long-video GIF capture synchronized with decoded compositor frames, exact cumulative centisecond timing, 256-color local palettes, ordered dithering, duplicate-frame folding, and chunked output storage.

The full documentation lives in the [GitHub Wiki](https://github.com/Herbertofury/MediaForge/wiki), with a source mirror under `wiki/`.

## 0.2 bulk-media feature set retained

The side panel is built around the strongest workflows used by modern bulk image downloaders, while keeping MediaForge GX's video/X/GIF features:

- **Instant search** across filename, URL, title, type, extension, source, host, and MIME. Enter `/pattern/i` for regex matching.
- **Sort by actual file size**, page position, megapixels, width, height, type, filename, or URL.
- **File-size filters** from tiny assets through 20 MB+, plus custom min/max MB.
- **Dimension filters** for 512/1024/2048 px, 4 MP+, portrait, landscape, square-ish, and custom width/height bounds.
- **Type filters** for photos, GIF/animation, video, audio, SVG, or all images.
- **Same-host and unknown-metadata filters** for cleanup-heavy pages.
- **Select visible / invert / clear / master select** with selected count and known aggregate byte size.
- **Bulk direct download**, **Save As per item**, **ZIP selected**, **Copy selected original URLs**, and **JSON manifest export**.
- **List / compact layout toggle** and position-preserving selection while searching, sorting, and filtering.
- **Per-item metadata chips** for byte size, resolution/megapixels, file type, source, and original-resolution status.
- **Reverse image lookup** through Google Lens for HTTP(S) image records.
- **Automatic size probing** using HEAD first, then a one-byte Range fallback; results are short-lived cached so re-sorting does not repeatedly hit the same media URL.


### Batch download outcomes

**Download selected** leaves a receipt for the most recent batch while the
browser is open. A file is counted as saved only after Chrome confirms it
completed. The sidebar keeps counts for in-progress, failed, unconfirmed and
skipped items, including duplicate sources. Page-local blob downloads are
marked unverified rather than counted as saved. If the browser or extension
stops while queueing, check browser Downloads before starting again. Batches
can include up to 1,000 files.

## Deep media discovery

Opening the side panel now runs a deliberately broad current-page scan. MediaForge GX combines results across accessible page frames and de-duplicates them without throwing away richer metadata.

Detected sources include:

- rendered `<img>` resources and natural dimensions;
- current/best `srcset` and `<picture><source>` candidates;
- common lazy/original attributes such as `data-original`, `data-full-src`, `data-zoom-image`, `data-hires`, and `data-src`;
- direct image/video/audio links;
- `<video>` / `<audio>` sources and video posters;
- inline and linked SVG image resources;
- inline CSS `url(...)` assets;
- accessible stylesheet image URLs, including pseudo-element/background rules without forcing expensive `getComputedStyle()` across every page node;
- Resource Timing entries for loaded image/video/audio assets, including extensionless CDN URLs when the browser identifies their initiator type;
- Open Graph / Twitter image, video, and audio metadata;
- open Shadow DOM trees;
- cross-origin iframes through MV3 `scripting` execution in every accessible frame;
- X/Twitter media records captured from the page's own API responses.

Generic pages do **no eager deep scan and run no full-page MutationObserver**. Deep discovery starts when the side panel requests a snapshot; X retains only its targeted dirty-article observer for inline controls.

## X / Twitter quality path

- **Video:** watches media metadata X already fetches, keeps direct MP4 renditions, and selects by **resolution first, then bitrate**.
- **Animated GIFs:** X normally serves them as MP4; save the best MP4 or convert it locally into a real `.gif`.
- **Photos:** upgrades `pbs.twimg.com` resources to `name=orig`.
- **Inline action buttons:** best/original download plus contextual GIF export in X post action rows.

Direct downloads and ZIPs keep the best **observed** provider rendition's bytes.
They do not upscale or transcode an original. GIF conversion tries the best
observed source and reports if it cannot use it. An alternate is optional and
may be lower quality; MediaForge never selects it silently. The provider may
not expose the creator's original upload to the browser.

X commonly renders playback through `blob:` URLs, so MediaForge GX uses a split MV3 architecture:

```text
X MAIN world
  x-interceptor.js -> x-media.js
       -> same-origin postMessage
ISOLATED content.js
       -> post buttons / hover tools / viewer
       -> frame snapshot for the side panel
background.js
       -> scan aggregation / metadata probes / downloads / jobs
```

No X API key, bearer token, scraping service, or remote conversion server is required.

## Picviewer CE+ integration

The supplied Picviewer CE+ userscript already owns a strong image hover/view workflow. MediaForge GX detects its `#pv-float-bar-container` and appends only the missing `GX↓` and contextual `GIF` controls when the bridge is enabled. Picviewer's own controls are left intact.

Without Picviewer, MediaForge GX supplies its own hover toolbar and fullscreen viewer with gallery navigation, wheel zoom, fit/1:1, rotate, flip, video controls, download, copy URL, and GIF export. The viewer opens the selected item first and discovers the rest of the page gallery cooperatively, without resetting the open media.

## ZIP packaging

`ZIP selected` is local. The extension fetches the selected direct media URLs in a hidden extension tab, writes a standards-compatible stored ZIP, starts the browser download, and closes the worker tab. Nothing is uploaded.

The disk-backed path writes classic ZIP when sizes and offsets fit and uses ZIP64 when needed (including unknown-length bodies). Keep enough local free space for the temporary archive and the saved download. The worker removes its temporary file after the download finishes or fails, and reclaims unlocked files left by interrupted jobs next time. When browser-private storage is unavailable, the compatibility path retains the classic ZIP32 limits. The worker will not present a partial selection as success.

Page-scoped `blob:` resources can be downloaded from the owning frame, but they cannot be reliably refetched by the ZIP worker after leaving that renderer context, so those records are excluded from ZIP jobs.

## Install in Opera GX

1. Extract the **OperaGX** ZIP to a permanent folder.
2. Open `opera://extensions`.
3. Enable **Developer mode**.
4. Choose **Load unpacked** and select the extracted folder containing `manifest.json`.
5. Reload already-open pages so the all-frame content script is present.
6. Pin **MediaForge GX** in Opera's extensions/sidebar UI if desired.

For Chrome, Edge, Brave, or other Chromium browsers, use the **Chromium** ZIP and that browser's extensions page.

## Permissions

- `downloads` — direct files, GIFs, ZIPs, and JSON manifests.
- `storage` — preferences and short-lived conversion/archive jobs.
- `tabs` — active-tab communication and local worker tabs.
- `sidePanel` — Chromium MV3 side-panel support.
- `scripting` — one user-requested deep scan across accessible frames so iframe media is not silently missed.
- `<all_urls>` host access — generic page media discovery, metadata probing, thumbnails, and user-requested local fetch/conversion.

There is no analytics SDK and no remote JavaScript.

## Performance design

0.4 preserves complete discovery while cutting work on the browser-critical paths. Deep snapshots are cooperative and async; Chromium waits for the returned Promise when `chrome.scripting.executeScript()` runs the snapshot. X mutations target only dirty/new articles. Open Shadow DOM discovery is cooperative, cached, and deferred until a deep snapshot needs it. Resource Timing is accumulated through `PerformanceObserver` instead of re-enumerated on every scan, and stylesheet media is cached until style nodes change.

The side panel keeps the complete logical result set but materializes cards in 72-item viewport batches. Thumbnail requests are activated only near the viewport. Cards combine `content-visibility:auto`, CSS containment, and intrinsic-size hints. Search/filter rerenders are coalesced, and metadata requests are TTL cached and single-flight protected.

`npm run perf:model` records deterministic structural workload reductions, while `npm run perf:ui` parity-checks a 20,000-record search/filter/sort workload. On the current release environment the optimized UI path measured 16.14x faster (948.642 ms → 58.769 ms median, 93.80% less CPU) with identical result count/checksum. See `docs/PERFORMANCE.md` or the wiki for details.

## Development / QA

The shipped extension has no npm runtime dependencies. Node.js is used only for tests/validation. After edits to the shared X parser, run `cp src/x-media.js src/x-media-page.js`; the identical file at a distinct path prevents Chromium from loading the parser only once when both content-script worlds need it.

```bash
npm test
npm run check
npm run qa
```

The test suite covers X media selection, original photo upgrading, filename safety, data-URL sizing, duplicate metadata merging, GIF output, CRC32, and ZIP structure. The validator checks manifests, cross-frame requirements, file references, syntax, permission allowlisting, and blocks `eval`, `new Function`, and remote script tags.

## Project layout

```text
manifest.json
manifest.opera-gx.json
manifest.chromium.json
src/
  background.js       downloads, all-frame scan aggregation, metadata probes, jobs
  content.js          deep frame snapshot, hover UI, viewer, X/Picviewer integration
  content.css         injected page UI
  x-interceptor.js    MAIN-world X response observer
  x-media-page.js     Generated identical parser at a distinct MAIN-world script path
  x-media.js          X parser and best-rendition selection
  quantize.mjs        local GIF palette quantizer + stable ordered dithering
  gif-utils.mjs       exact GIF timing / quality helpers
  media-classifier.js smart content-vs-junk scoring
  zip-core.js         local ZIP32 fallback + CRC32
  zip-stream.js       private temporary storage and verified ZIP64 streaming
sidepanel.html/.css/.js
converter.html/.js    local MP4 -> GIF worker
zipper.html/.js       local selected-media -> ZIP worker
vendor/gifenc/
vendor/zipjs/
icons/
tests/
tools/
```

## Challenger/reference scan

Before this pass, the workflow was compared against the documented feature sets of common bulk image downloaders, especially Imageye, Fatkun, and Download All Images, plus the public `belaviyo/save-images` implementation. The features brought into MediaForge GX include size/dimension/URL filtering, selective bulk actions, position sorting, ZIP export, deep CSS/lazy/iframe extraction, original-resource recovery, and metadata inspection. MediaForge GX then keeps its broader scope: video/audio, X-specific quality recovery, real GIF conversion, Picviewer coexistence, cross-frame aggregation, Shadow DOM, JSON export, and Opera GX side-panel workflow.

Public code/reference projects inspected:

- `https://github.com/amitkma/x-media-downloader`
- `https://github.com/Sato-Isolated/x-video-download`
- `https://github.com/belaviyo/save-images`
- `https://github.com/hoothin/UserScripts`
- `https://github.com/mattdesl/gifenc`

See `THIRD_PARTY_NOTICES.md` for licensing notes.

## Limitations worth knowing

- Metadata probing depends on what the origin allows. If HEAD and byte-range metadata are unavailable, the record remains visible with `Size ?` rather than being silently dropped.
- Browser-internal pages such as `chrome://` / `opera://` do not allow normal extension page injection.
- X can change its GraphQL/media shapes or DOM. Parser and UI failures are isolated so they do not break the site.
- Generic adaptive-streaming `blob:` video cannot always be reconstructed into a single source file. X is handled separately through its response metadata.
- Local GIF conversion is compute-heavy for long 4K sources. 0.4 removes the old 5,000-frame cap, folds exact duplicate frames, uses chunked output, and fails explicitly before the browser-safe 3.75 GiB output boundary rather than knowingly saving a partial/corrupt GIF.

## License

MediaForge GX is MIT-licensed. Third-party portions retain their original notices.


## Competing apps and differentiation

[Source-linked comparison and evaluation backlog](COMPETITORS.md) records comparable tools, opportunities to test, evidence requirements and dated review status. Planned differentiation is not a claim of measured superiority.

### Save a clear HLS stream

When a page exposes an explicit playlist on its own origin, **Save stream MP4**
appears in the sidebar. The first supported shape is on-demand fragmented MP4
with H.264 and in-band AAC. With browser-private disk staging the bound is
512 MiB, subject to browser storage and the transfer limits (16 MiB per fragment,
30 seconds per response, five minutes total). Without that capability the
memory-only bound is 64 MiB. Keep the sidebar open until the browser
confirms the save; cancel before saving to stop the transfer. No media is
re-encoded, cookies are not forwarded, and the extension does not retry with a
lower rendition. When equivalent resolution, cadence, declared codecs and
audio groups tie, complete valid average bitrates take precedence over
short-lived peak bitrate. This is a selection signal, not a guarantee of
perceptual quality. This path requires consecutive MP4 movie-fragment sequence
numbers, even across different URLs; a repeated, skipped, or unverified fragment
stops the save. Protected, live, redirected, and incomplete
inputs are not interchangeable with this path. For the supported playlist
structure, see [HTTP Live Streaming (RFC 8216)](https://www.rfc-editor.org/rfc/rfc8216.html).

### The Met Open Access

On a supported Met collection-object page, choose **Download Met original** in the sidebar. MediaForge checks the exact work in the [official Met Collection API](https://metmuseum.github.io/) without using your session. It starts a browser download only when the catalog supplies a verified public-domain primary JPEG. Preview-only, restricted or unknown works produce a clear refusal instead of a fallback. Catalog access denials and rate limits are shown in the sidebar without an automatic retry. This is not an entire collection or additional-image download.
