# Performance Architecture

MediaForge's performance rule is simple: **find everything, but never make “find everything” synonymous with “block the browser.”**

### Parallel packaged release checks

The candidate build creates one immutable same-attempt input artifact.
Streams, Workshop, and provider lanes each check the checkout and the
manifest digest before inspecting the same package. Windows checkout
and native Edge consent still run separately. The final `zip-export`
job depends on all lanes and rechecks the package before sealing it.
Publication requires success for every named job on the exact same
source, workflow run and attempt, rather than accepting an overall
status alone.

If an attempt fails, rerun **all jobs**. A later partial attempt cannot
reuse a prior attempt's browser results or package for publication.
Intermediate artifacts are unsealed test inputs, not downloads for users.

## Workshop page responsiveness baseline (development)

`MFGX_EXTENSION_DIR=/path/to/extracted-candidate node tools/workshop-page-performance-browser.cjs`
compares three disposable Chromium profiles against the same loopback page:
no extension, MediaForge running its forced deep scan, and the same scan
alongside a 980-rule Workshop file review. It runs all six orders after
warm-up, samples real key dispatch, browser command round trips and the
page's long tasks, and also times discovery and review.

The packaged Workshop CI also repeats the same workload with
`MFGX_WORKSHOP_PAGE_CPU_RATE=4`. The source page's renderer receives the
same DevTools slowdown factor in all three lanes. This is not emulated
low-end hardware: it does not throttle the computer, Workshop's worker,
memory, or the network. The JSON records the factor and scope next to the
measurements. Use the 1x run on the same browser as the unthrottled reference;
do not compare absolute timings across different machines as a speed claim.

The check fails if real key input is lost, Workshop review attempts an HTTP
request, or the two discovery paths disagree on the complete media set. A
working worker review must classify every input rule, not finish early.
Latency figures are diagnostic, not hard CI budgets: this deliberately
bounded baseline is not field INP, an equivalent upstream userscript
comparison, or proof of site/browser-wide responsiveness.

### X timeline mutation coalescing (development)

With the same package and disposable profile setup, run
`node tools/x-mutation-batch-browser.cjs` before and after the proposed
change. It serves a controlled X-shaped document without using a live
account and verifies 72 ordered media posts, exactly one original action
and one MediaForge action per post, and real keyboard input. The fixture
alternates ordinary nested insertion and a burst above 2,048 elements,
which exercises the full-rescan fallback. An optional `--bare` run leaves
the same source controls and post order untouched.

In an eight-run Windows smoke comparison (four observations per burst
type after warm-up), median observer-turn elapsed fell from 1.90 to
1.25 ms in Playwright Chromium and from 1.70 to 1.05 ms in Opera GX for
nested inserts. For larger bursts it fell from 4.60 to 3.25 ms and
4.55 to 3.05 ms respectively. The sampler times the turn after DOM insertion,
not site load, per-script CPU or field responsiveness. No timing threshold
is enforced in CI; exact controls, keyboard input and post order are.

### Native versus original-manager runtime pilot

Use the official [Violentmonkey 2.50.0 MV3 ZIP](https://github.com/violentmonkey/violentmonkey/releases/tag/v2.50.0)
as `MFGX_MANAGER_ZIP`, an exact unpacked test package as
`MFGX_MEDIA_EXTENSION`, and a disposable artifact parent as `MFGX_TEMP_ROOT`.
Optionally set `CHROMIUM` to the desired executable. Run
`node tools/workshop-native-runtime-bench.cjs`.
The harness checks the vendor ZIP digest, uses the browser's visible consent
control in fresh profiles, and runs the same inert `@grant none` source in
the manager, in the native development fixture, and with the original
manager and exact MediaForge package installed side by side. These profiles
must mark the same 600 rows exactly once, without changing their text or
running outside the approved route. Bare and MediaForge-only profiles leave
the same rows untouched. Both MediaForge profiles verify the real backend
and content script without opening Workshop. Every timed visit verifies
trusted keyboard input and the same single page request. Ten warm visits
per lane use balanced, reversed interleaving. Navigation is the
DOMContentLoaded timestamp; the separately reported initial visit is not
a measurement of browser process startup.

Windows pilot, milliseconds from navigation start to exact result:

| Browser | Violentmonkey p50 / p95 | Native fixture p50 / p95 |
| --- | ---: | ---: |
| Playwright Chromium | 31.0 / 45.8 | 24.7 / 33.8 |
| Playwright Chromium repeat | 31.6 / 34.8 | 21.0 / 31.1 |
| Opera GX 140.0.6074.73 | 36.3 / 38.5 | 28.5 / 33.2 |

The native fixture reached the result sooner in this pilot. It did not
make the DOM loop itself faster: measured median work was 0.9 ms native
versus 0.5–0.6 ms in the manager. Input is measured only after the script
finishes. This is not field INP, a statistical speed guarantee, proof for
arbitrary userscripts or GM APIs, or a public-release gate pass.

The four-lane Windows check additionally measured the packaged extension with
Workshop unopened. The exact candidate runtime tree fingerprint was
`51ecbdccf491df837187256859cd971601319e5096256677f9d4a8925fed1d68`
(source `78568cec1475d9a354346dbb6e4799da83ea32c5`). Warm page
DOMContentLoaded p50 / p95 in milliseconds:

| Browser | Bare | Packaged MediaForge, no Workshop |
| --- | ---: | ---: |
| Playwright Chromium | 5.7 / 17.7 | 21.2 / 23.6 |
| Opera GX 140.0.6074.73 | 25.2 / 27.5 | 20.2 / 28.4 |

Both lanes preserved the same test page and keyboard input. The direction
of the median difference varied by browser; these observations do not show
no overhead or prove a general speedup. On both, the native fixture still
reached the same scripted result earlier than the manager, without making
its DOM work faster.

#### Five-lane Windows coexistence check

The held package at `d6d581bec13e0ed67d88c18b02c6a90731b57a11` added a
side-by-side comparison, with the original 2.50.0 manager as the only script
executor in that lane. Chromium's runtime tree SHA-256 was
`288443ba95d0c6aef3206880448261194e4c1db89eec4652a666c6cf8c0bf111`;
Opera GX's was `69db4356713127f8417e5ff3269c8dfe2ee15748f2408c176b42bd44a1b8a6f1`.
All three script-executing lanes used the same local, inert input
(`2576b4288b78b5514a7c73ff61ac87b7416fb6d5a57cadfb6bf7995c395bd87e`).

Warm milliseconds, p50 / p95:

| Browser | Bare DCL | MediaForge-only DCL | Manager result | Native result | Side-by-side result |
| --- | ---: | ---: | ---: | ---: | ---: |
| Playwright Chromium | 6.3 / 18.0 | 22.8 / 24.5 | 31.5 / 41.5 | 24.8 / 29.9 | 34.6 / 38.7 |
| Opera GX 140.0.6074.73 | 23.1 / 26.5 | 27.6 / 30.1 | 36.5 / 38.8 | 30.4 / 33.0 | 37.4 / 39.4 |

The side-by-side lane preserved one execution per visit but had a higher
median time to the result than the manager alone in both runs. MediaForge
alone also had a higher median page DCL than the bare browser. These are
bounded loopback observations, not field latency, general slowdown, or
evidence that production hybrid switching and settings preservation work.

### Generic page with the panel closed

With `MFGX_EXTENSION_DIR` pointing to an extracted Workshop test package
and `MFGX_TEMP_ROOT` to a disposable artifact parent, run
`node tools/workshop-closed-panel-bench.cjs`. Optionally set `CHROMIUM`
to the browser executable. The test verifies actual isolated-world
injection, then uses 10 interleaved runs per lane on the same local page.
It checks exact order through 720 dynamic DOM additions, trusted typing,
and the same single page request, with no Workshop tab or installed
userscript. CI enforces equivalent behavior and valid measurement;
timing is recorded but does not yet enforce a numerical budget.

Windows results from the held `6298beab0e0b` artifacts, renderer
`TaskDuration` milliseconds, p50 / p95:

| Browser | Quiet, bare | Quiet, MediaForge | DOM updates, bare | DOM updates, MediaForge |
| --- | ---: | ---: | ---: | ---: |
| Playwright Chromium 151 | 0.425 / 0.637 | 0.383 / 0.422 | 6.774 / 7.363 | 6.607 / 6.827 |
| Opera GX 140 | 0.456 / 0.544 | 0.496 / 0.797 | 6.436 / 7.464 | 6.498 / 7.949 |

These short, post-load loopback results differ by browser. They include
the entire page renderer, not just extension work, and don't measure
browser-process CPU, navigation overhead, long-session behavior,
provider-specific behavior, or a web acceleration speedup.

#### Compare an unchanged public release with a held candidate

Set `MFGX_BASELINE_EXTENSION` to a separately extracted baseline ZIP in
addition to the candidate and disposable test directory. Verify the
official archive digest and every unpacked runtime file before measuring.
The optional third lane runs all six orderings twice: bare browser,
public extension and held candidate, with a warm-up per lane. The default
CI invocation remains the two-lane functional check.

On Windows, the [published v0.5.71](https://github.com/Herbertofury/MediaForge/releases/tag/v0.5.71)
Chromium and Opera GX archives matched both published SHA-256 digests and
all 46 unpacked runtime files per target. With held source
`ddee9f0e81e019f7e5429d477a1f53973415b6f9`, all three lanes retained the
same ordered 720 results, trusted keyboard input and single page request.
Renderer `TaskDuration` milliseconds, p50 / p95:

| Browser | Quiet, public | Quiet, candidate | DOM updates, public | DOM updates, candidate |
| --- | ---: | ---: | ---: | ---: |
| Playwright Chromium 151 | 0.372 / 0.546 | 0.400 / 0.551 | 6.711 / 6.978 | 6.712 / 7.339 |
| Opera GX 140 | 0.357 / 0.557 | 0.395 / 0.649 | 6.473 / 6.649 | 6.577 / 7.263 |

The candidate's quiet medians were about 0.03–0.04 ms higher and
mutation tails also rose on this fixture. These small observations do not
establish a material regression or a startup, field or general speed
claim. Retain the figures as a comparison baseline, not a timing gate.

Both exact packages also passed `tools/browser-scale.cjs` against the same
2,400-node discovery page and 20,000-item gallery fixture on both browsers:
five expected discoveries, persistent selection and no more than 72 mounted
cards. Set `MFGX_RETAINED_HEAP=1` for a separate, local diagnostic run that
reports sidebar JS heap after CDP garbage collection outside the measured
filtering loop. On the recorded runs:

| Browser | Public retained heap | Candidate retained heap |
| --- | ---: | ---: |
| Playwright Chromium 151 | 15,797,460 bytes | 15,823,928 bytes |
| Opera GX 140 | 16,031,008 bytes | 15,946,684 bytes |

The initial Opera GX run without controlled garbage collection had a much
larger heap difference. The collected figures differ by less than 1% in
these particular runs. Raw snapshots depend on allocation timing; the
collected values are not whole-process memory or long-session leak tests.
The diagnostic flag is off in the default CI invocation.

#### Repeat with a constrained page renderer

Set `MFGX_BENCH_RENDERER_CPU_RATE=4` to apply [CDP CPU
throttling](https://chromedevtools.github.io/devtools-protocol/tot/Emulation/#method-setCPUThrottlingRate)
before navigation for **every** measured page in all lanes. Omit the
variable for the normal CI check. This constrains the target renderer,
not the operating system, worker processes, memory, or network. It
does not stand in for a physical lower-end device.

On Windows, the exact public v0.5.71 and held `b5670d6` packages
passed 12 rounds per lane in Chromium 151 and Opera GX 140. All ZIP
digests matched the recorded checksums and every extracted runtime
file matched its ZIP. Each lane preserved the same ordered 720
results, trusted keyboard input and one original page request. The
Workshop was never opened and no userscript was active.

Renderer `TaskDuration` milliseconds (p50 / p95) at 4×:

| Browser | Phase | No extension | Public | Held |
| --- | --- | ---: | ---: | ---: |
| Chromium | Quiet | 1.602 / 3.281 | 1.609 / 2.437 | 1.316 / 2.470 |
| Chromium | DOM updates | 29.078 / 32.242 | 29.493 / 32.009 | 29.512 / 34.316 |
| Opera GX | Quiet | 1.523 / 1.974 | 1.838 / 3.435 | 1.508 / 2.134 |
| Opera GX | DOM updates | 29.349 / 32.231 | 28.383 / 31.129 | 29.435 / 32.227 |

Unthrottled control runs used the same exact archives and retained all
functional assertions. Mutation task p50 / p95 at 1× were
6.680 / 7.316 (bare), 6.723 / 7.329 (public) and 6.695 / 7.285 (held)
in Chromium, and 6.511 / 7.119, 6.508 / 7.237 and 6.539 / 7.552 in Opera
GX. These isolated batches are not a stable threshold calibration.

The 600 ms requested timer's actual p50 was 1,517–1,575 ms in
Chromium and 782–1,166 ms in Opera GX under emulation. Interpret
these figures as observed work and timer behavior, not as equal
wall-clock observation windows or per-second overhead. Candidate
mutation tails were higher than public on both browsers in this run;
neither a general speedup nor a product regression is established
by this one controlled workload.

### On-demand source-tab sample

With Workshop opened from a web page, its performance panel can ask the
browser for a single three-second sample of long tasks. It shows the number
observed, the longest duration, and the portion of each observed task beyond
50 ms within that three-second window. It reports unavailable browsers,
cancellation and navigation. At 128 recorded tasks it reports a lower bound.
This local sum is not the standard lab Total Blocking Time metric.
There is no observer until you choose to measure; it disconnects when the
sample finishes or is canceled. Results are not stored automatically or
transmitted to a website. After two comparable observations, **Save
comparison as JSON** explicitly saves only the duration and the bounded
numeric metrics present in both observations. It excludes URLs, site names,
events, identifiers, timestamps and script attribution. The browser must
confirm the save; a refusal leaves the current comparison available to retry.

This is page-level activity, not per-script attribution, CPU use, an INP
measurement, or a universal performance score. A zero result means no long
task was observed during the sample, not that the page or a script is fast.
A hidden or busy page may time out; Workshop does not silently retry.

## Zero idle tax on generic pages

Generic pages do not run an eager deep scan and do not keep a full-document mutation observer alive. The live DOM is scanned cooperatively when the panel requests media. X/Twitter keeps only a targeted dirty-article observer because inline download buttons must follow its recycled post DOM.

### Time-budgeted end of a deep scan

The deep scan merges completed stylesheet and network sources in small
groups. It preserves the complete source order and returns one completed
snapshot, rather than publishing partial results. The network inputs are
fixed at the start of the merge so continuously loading pages cannot
keep extending this scan. New resources can appear on the next scan.
A yield may add time to the complete snapshot; the goal is giving input
and rendering regular opportunities while preserving all sources.

The packaged Chromium fixture captures 360 fetched-only assets and
verifies them on two real deep passes, including typing while a pass
is in flight. This is not a per-page task-time guarantee.

## Cooperative deep scanning

The deep frame snapshot is asynchronous. Work is broken into chunks and yields to Chromium between chunks.

```mermaid
flowchart TD
    A[Snapshot requested] --> B[Discover open Shadow DOM]
    B --> C[Union-selector DOM pass]
    C --> D{Chunk boundary?}
    D -->|yes| E[scheduler.yield / idle fallback]
    E --> C
    D -->|no| F[Metadata]
    F --> G[Cached stylesheet media]
    G --> H[PerformanceObserver resource cache]
    H --> I[X API media cache]
    I --> J[Deduplicate + return]
```

When supported, MediaForge uses the Prioritized Task Scheduling API's `scheduler.yield()` / `scheduler.postTask()` behavior. Fallback paths use idle callbacks or a zero-delay task so the extension remains compatible with Chromium environments that do not expose the newer scheduler API.

On explicit scans, known open shadow roots are traversed again so they can
reveal new nested media. Detached roots leave the working list and are
eligible again if reattached. This adds no observer to generic pages.
Run tools/shadow-refresh-browser.cjs with a packaged candidate to check
nested media, detachment, reattachment and zero linked-media requests.
The optional paired Windows Chromium fixture measured 19.65 ms baseline /
19.85 ms candidate median across 24 unchanged-output scans per build, on
18,000 ordinary elements plus an existing shadow link. This is a
correctness fix, not a measured speedup. A trial reducing page yield
frequency was dropped; the original yield cadence stays in place.

## Dirty-region X updates

X is a constantly mutating SPA. Earlier behavior could rescan all articles after every mutation. 0.3 tracks the article containing an added subtree and only reprocesses that dirty article, with one full initial sweep.

## Virtualized side panel

The panel keeps the full logical result list but initially creates only 72 card DOM trees. An `IntersectionObserver` materializes the next batch before the sentinel reaches the viewport.

This preserves:

- complete sort/filter counts;
- complete selection semantics;
- complete bulk download/ZIP/copy behavior;
- much smaller initial DOM/layout/paint work.

## Lazy thumbnail activation

Cards can exist without immediately assigning a thumbnail `src`. A second `IntersectionObserver` activates thumbnails roughly 600 px ahead of the viewport.

## CSS rendering containment

Cards use:

```css
content-visibility: auto;
contain: layout paint style;
contain-intrinsic-size: auto 92px;
```

This lets Chromium skip layout/paint work for offscreen card contents.

## Metadata single-flight

The service worker stores both a TTL metadata cache and an in-flight promise map. Concurrent requests for the same URL share one HEAD/Range operation instead of launching duplicate network requests.

## Workload model

Run:

```bash
npm run perf:model
```

The 0.3 reference workload currently models 99.58% fewer repeated X article inspections, 96.40% fewer initial card DOM constructions for a 2,000-item result set, and 85.71% fewer core media selector passes per root.

These values are deterministic workload reductions, not universal browser FPS promises.

## 0.3.1 side-panel CPU fast path

The panel now prepares immutable-ish derived fields once per media record (`_file`, `_host`, `_pixels`, `_search`, `_searchLower`), snapshots filter controls once per render, reuses one `Intl.Collator`, and resolves selections through the O(1) record map. This removes repeated URL parsing, string joins/lowercasing, DOM-control reads, and locale-collator construction from the per-record/per-comparator hot path.

`npm run perf:ui` runs a parity-checked 20,000-record search/filter/name-sort workload. On the release environment, the median fell from **951.204 ms** to **66.130 ms** (**14.38x faster; 93.05% less CPU time**) with the same **17,557 records** and checksum **878587171**. The benchmark verifies result parity before it reports timing.

Automatic metadata enrichment is scheduled at background priority after the initial list paints unless the current sort depends on metadata immediately. Navigation-driven reloads are coalesced. Deep frame snapshots themselves are now started inside `scheduler.postTask(..., {priority: "background"})` when available, so their internal `scheduler.yield()` calls inherit background priority and let page input/rendering win scheduling conflicts.


## 0.4 smart-filter fast path

Media classification is computed once per prepared media record and cached. Quick-filter passes reuse that cached result instead of rescoring dimensions, URL/name hints, source semantics, and provider metadata on every search/filter interaction.

For AVIF still images, the optional remote dimension probe follows the
primary image's property association rather than trusting the first spatial
extent in the file. This prevents a thumbnail, alpha layer or tile from
standing in for the main image. It uses the existing 32 KiB Range limit and
does not make a second or full-file request. Incomplete, ambiguous, animated
or transformed layouts keep unknown dimensions. See the [AVIF format specification](https://aomediacodec.github.io/av1-avif/v1.2.0.html).

`npm run perf:smart` parity-checks the cached classifier against recomputing the identical classifier across 30,000 records. On the release environment, median time fell from **55.362 ms** to **0.246 ms** (**225.2x faster; 99.56% less CPU time**) with the same **26,063 result records**.


## 0.4.1 instant-content lane

The 0.4.1 panel no longer waits for the complete deep scan before showing useful cards. It first requests a **top-frame priority snapshot** containing semantic/visible media and, on X, currently mounted tweet-article media plus any X API media already intercepted. The panel paints that result and only then starts the lossless all-frame deep scan.

This moves the expensive work *after* first useful content without removing it:

```mermaid
flowchart LR
    A[Open side panel] --> B[Top-frame priority snapshot]
    B --> C[Paint real content]
    C --> D[Background all-frame deep scan]
    D --> E[Merge complete result set]
    E --> F[Background metadata enrichment]
```

`npm run perf:first` models the time-to-first-useful-X-media boundary. The release workload uses 24,000 generic page-media nodes, 18,000 stylesheet rules, 32,000 resource entries, and 72 semantic article-media candidates. On this release environment, median pre-first-content time measured **3.304 ms -> 0.006 ms** (**548.06x faster; 99.82% less work time**) while returning the same first post-media URL. It is a deterministic microbenchmark of the staged architecture, not a promise that every real page opens 548x faster.

The deep scan also fixes a duplicated open-Shadow-DOM root registration and service-worker deep scans are single-flight per tab, eliminating two avoidable sources of duplicate work.


## Exact GIF palette lookup

Maximum-quality GIF export uses the same weighted color distance and Bayer
pattern as before. For larger frames and palettes, a balanced color index
skips branches only when their minimum error exceeds the best candidate.
Equal errors keep the earliest original palette index, including duplicate
palette entries. Small frames and low-color palettes retain the original
linear path. Timing, palette construction and encoding are unchanged.

Run `node tools/perf-dither.mjs v0.5.7` from a Git checkout with that release
available locally. This times the color mapping stage using generated flat,
gradient and noisy frames, compares every output byte, and prints interleaved
medians. It does not claim the same speedup for video decoding, GIF encoding,
download, or Discord playback. An independent scalar regression checks a
complete animated GIF against the same palette and frame delays.

### Paired disk-backed split stream acquisition

An isolated Windows Chromium loopback test added 55 ms of latency to each
authored fragment response. On an unchanged 78,687,952-byte output, one-click
elapsed times were 8,034 and 7,032 ms for serial acquisition and 7,046 and
6,035 ms with paired requests. Both paths made the same 75 media requests and
saved the identical SHA-256. Peak concurrent media requests rose from one
to two. Each track stays ordered; at most one bounded fragment per track is
outstanding, and the job switches to serial near its byte budget. These are
two trials per mode under controlled latency, not a general throughput promise.

## Source comparison under foreground input

Add MFGX_WORKSHOP_BENCHMARK=source-diff to the same packaged Chromium
command. The browser compares two 980-line synthetic versions while
delivering real key events to a loopback media page. It proves the complete
change counts with a capped 80-line display, the exact same three media
discoveries, and no additional remote request. The test runs six measured
rounds with each of the three lane orders balanced, 144 key events per lane.

Example Windows Chromium result for runtime 35759f52ec90e1f147f822c7e013ae223eca09d1:
source comparison p50 39.38 ms, maximum 44.26 ms; measured key start-delay
p95 1.5 / 0.7 / 0.5 ms for bare / media-only / active Workshop. No observed
foreground long tasks. The active Workshop measured media discovery p50
39.2 ms versus 30.8 ms in the media-only lane. These are same-machine fixture
measurements, not proof of improvement over a script manager, field INP,
or a hardware-independent performance threshold.

## Gallery thumbnail request budget

The near-viewport thumbnail queue starts at most six previews at once.
Filtering retires queued previews of removed cards; an in-flight card
retires its image request when it leaves the gallery. A stalled preview
releases its slot after 12 seconds. No new request is sent until a card
enters the existing near-viewport region. Browser-native lazy loading
remains a fallback. The original file access, actions, selection and
download bytes are unchanged.

In six interleaved Windows Chromium pairs, the previous build issued
12 to 24 initial held preview requests; the candidate issued 6 every time.
All 24 previews could still load, and filtering did not start retired
queued previews. The same gallery regression verified preserved keyboard focus and exact file
bytes. Reproduce with tools/gallery-thumbnail-queue-browser.cjs and a
packaged extension. This measures extension-gallery pressure, not website
transfer speed or a network benchmark across all providers.

## Settings do not rescan the page

Saving export quality, download options or other ordinary settings does
not trigger full media discovery. Content code reacts only where a
setting actually changes a page UI control. Changing the X toolbar toggle
updates the mounted posts' controls without a separate full media scan.
Turning off automatic metadata probing stops sending more batches and
discards outstanding results; already-issued browser requests may finish.
An explicit deep rescan remains available.


## Stable gallery sorting

The gallery sorts its own filtered array directly. Equal keys keep their
original order and unknown numeric values remain at the end. This avoids a
wrapper object per record and a second result array on every render.

Three interleaved Windows before/after runs per browser each checked nine
timed sorts per mode on 20,000 deterministic records. All 11 order hashes
matched, selection was preserved, and at most 72 cards mounted. For page
position, median sort time changed from 7.8 to 2.1 ms in Chromium and
7.4 to 3.9 ms in Opera GX. Filename sort changed from 17.3 to 11.0 ms and
12.2 to 11.3 ms respectively. Opera GX width sort was 5.7 versus 6.0 ms.
These are controlled sidebar-sort timings, not page-load speed. Repeat with
`MFGX_SORT_BENCH=1` and the exact packaged runtimes in tools/browser-scale.cjs.

## Share a Workshop timing report

In **Script Workshop > Workshop performance**, choose **Save timings as
JSON** after running one or more tools. The report keeps at most eight recent
first-party results in this tab. Each has an outcome, total elapsed time in
milliseconds and worker processing time when available. Worker time is part
of elapsed time, not an additional delay. A canceled or refused operation
is identified as such instead of disappearing.

The download is explicit and confirmed by the browser. You can retry a
failed save; **Clear timings** clears the displayed log, not existing
downloaded reports. The JSON includes no source-page sample, site or file
names, scripts, account data, timestamps, profile identity or hardware data.
It is not browser-wide telemetry or a claim about third-party script speed.

## Review a possible repeated layout flush before running a script

Script Studio distinguishes a generic repeated layout read from a
direct layout-affecting style write immediately followed by a layout
read on the same document element in a recognized repeated block.
The review jumps to the exact read and suggests checking whether the
operations can be grouped while preserving behavior. It does not execute,
change, or request anything from the draft, and it cannot prove that the
browser actually ran layout or that reordering is safe.

## Source comparison under concurrent page work

A packaged Windows Chromium/Opera GX comparison used candidate
8c1edfb1758cae78100a39e92d98ffb7e9f3ff56, six interleaved rounds per lane,
and 144 trusted key events per lane. The lanes were no extension,
extension media discovery, and concurrent discovery plus an off-thread
980-line source comparison. Both extension lanes preserved the same
three file identities; the comparison had the expected exact change
counts. All 144 input events were dispatched while the two Workshop
operations were pending and no page long task was observed.

Key-start p95 across the three lanes was 1.4 / 0.8 / 0.4 ms in
Chromium and 0.3 / 1.9 / 0.5 ms in Opera GX. The concurrent lane's
source comparison median was 42.48 and 43.96 ms, respectively. The
concurrent Opera GX discovery tail was slower on this small sample
(90.4 ms versus 41.1 ms in the discovery-only lane), so these numbers
are not a no-regression or website-speed claim. Reproduce with
MFGX_WORKSHOP_BENCHMARK=source-diff and tools/workshop-page-performance-browser.cjs.


### Compare unexpected movement on a source page

Workshop's on-demand source-tab sample counts browser-reported layout shifts
that occur during the three-second window without qualifying recent input.
This is a count, not [Cumulative Layout Shift (CLS)](https://web.dev/articles/cls),
and it cannot tell which script caused movement. A browser without the entry
type reports unavailable rather than zero. A sample that exceeds the first
128 qualifying entries reports a lower bound and leaves that measure out of
the comparison. The local JSON report includes only comparable counts; the
observer never collects the elements, geometry, page address, or timestamps.


### Measure input and video during a deep scan

For an opt-in Windows Chromium/Opera GX loopback comparison, set
`MFGX_TEMP_ROOT` to an owned test directory, `MFGX_EXTENSION_DIR` to the
unpacked held package, and optionally `CHROMIUM` to the target executable.
Run `node tools/workshop-playback-contention.cjs` with FFmpeg available.
This checks actual typed characters and button output, ordered discovery of
1,800 assets, playback dimensions and frame counters. Compare bare page,
installed idle, and installed active scan separately; only active lanes
can be compared for scan duration. Use `MFGX_ALTERNATE_EXTENSION` for a second
exact package. Choose six rounds for three lanes or eight for four, with
`MFGX_BENCH_RENDERER_CPU_RATE=4` as an optional renderer-only diagnostic.

The playback asset is the same generated 720p120 MP4 assembled by the clear
HLS export check. This benchmark does not itself export or claim field INP:
click-to-next-frame is a local callback timing and input queued during the
scan round trip is not attribution. Run the separate clear HLS browser
test for exact original saved bytes and frame/audio validation. Do not set
hard timing thresholds from a single test machine.


A December 9 Windows experiment on eight interleaved rounds per lane
(4x renderer emulation) compared the held build with a local variant that
yielded when a deep DOM slice reached four milliseconds at a 24-node
checkpoint. Each active run returned the same 1,800 ordered assets; both
versions completed all real clicks and key presses while the 720p120 video
played. The variant is **not** a runtime change in this branch.

| Browser | Click to next frame callback, p95 held → trial | Key handler delay, p50 held → trial | Scan elapsed, p50 held → trial |
| --- | ---: | ---: | ---: |
| Chromium | 16.8 → 13.3 ms | 0.4 → 5.3 ms | 248.71 → 352.03 ms |
| Opera GX | 16.7 → 10.6 ms | 0.5 → 4.9 ms | 261.01 → 326.18 ms |

The lower click tail traded off against slower typing and slower discovery;
the tested scheduler change was held. Chromium reported no dropped frames in
these windows. Opera GX reported one dropped frame across its bare runs and
one across its held active runs, with none in its idle or trial runs; that
single event is not evidence of a consistent frame-drop difference.
These timed samples do not establish real-device budgets or acceleration.


A follow-up renderer profile pointed to repeated candidate URL parsing across
provider and adaptive checks. Sharing one parse preserved metadata and
downloadability in the same eight-round controlled comparison:

| Browser | Median active scan, baseline → shared parse | Click to next frame callback, p95 | Key handler delay, p50 |
| --- | ---: | ---: | ---: |
| Chromium | 315.18 → 286.36 ms | 16.8 → 14.1 ms | 0.3 → 0.3 ms |
| Opera GX | 323.01 → 307.37 ms | 18.3 → 14.6 ms | 0.3 → 0.4 ms |

The runs used one Windows test computer with 4x renderer emulation; the
baseline workload varies across separate runs. Every active run discovered
the same 1,800 links in order, with matching media metadata and no observed
frame drops during the sampled playback windows. This removes duplicate
classification work, but is not a universal site-speed or latency claim.
