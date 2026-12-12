# MediaForge Workshop: acceptance and architecture

**Next public release: held.** [Milestone and acceptance tracker](https://github.com/Herbertofury/MediaForge/issues/98).
The last published version remains [0.5.71](https://github.com/Herbertofury/MediaForge/releases/tag/v0.5.71).
A WorkshopTest ZIP is an evaluation build, not a versioned public release. Passing catalog or metadata fixtures does not establish userscript execution, parity, or page acceleration.

## First user path

Open **Script Workshop** in the existing sidebar. The local preview supports searching and filtering seven curated listings with exact pinned sources, declared versions and license labels, plus separate MediaForge support status and checking the declared metadata in a pasted userscript without executing, downloading, or persisting that script. The linked upstream documentation is separate from in-extension execution. Existing media discovery, GIF, source selection, and ZIP remain on their current path. No manifest grant, injected userscript, background catalog request, or remote code is introduced by this preview.

The **Review a Pagetual rule collection** section accepts a local UTF-8 JSON
file up to 512 KiB and 1,000 rows. Its short-lived worker separates data shapes,
declared script hooks, other fields requiring review, and invalid shapes.
Only names and field identifiers are shown, in pages of 24. No external file
or selector is loaded, interpreted, or tested against a website. A data
shape is not evidence that the original rule still works: the reviewed
WordPress developer-reference rule pointed at an element that was absent
on the current [Functions listing](https://developer.wordpress.org/reference/functions/).

**Compare script versions** compares two complete local metadata headers before an update. It puts differences in site scope, grants, execution settings, dependencies, update sources and unrecognized fields first, including removals and changes in directive order. It makes no claims about changes to the executable body or whether a broader-looking pattern really grants more access. The form does not fetch, save, approve or install either version.

The optional **local scope preview** compares both headers against one
HTTP(S) page URL without opening it. It recognizes a narrow subset of
[documented match patterns](https://developer.chrome.com/docs/extensions/develop/concepts/match-patterns)
with exact or wildcard hosts, literal paths and one trailing path wildcard
plus matching exclusions. Ports, credentials, queries, fragments and
patterns that need manager-specific interpretation are not assessed.
Neither a match nor an overlap is a safety, permission, runtime or
conflict verdict. The pasted URL is not displayed in the report, stored,
or sent anywhere.

When comparing different script identities, Workshop also calls out exact
absolute dependency addresses whose declared fragments differ. It lists
declaration positions rather than adding URLs or pins to the diagnostic.
No dependency is fetched; a difference is a reason to review, not proof
of a duplicate request, incompatible code or failed integrity.

For [documented Tampermonkey checksum fragments](https://www.tampermonkey.net/documentation.php?ext=iikm&q=sri),
a single SHA-256 declaration in hex or canonical padded Base64 can be
compared as bytes for the same exact dependency address. This distinguishes
equal checksums written differently, distinct checksums, and a counterpart
with no fragment. Multiple fragments, malformed strings, other algorithms
and manager-specific enforcement are not evaluated. The evidence list shows
only declaration positions and the relationship, never the addresses or
the checksum values. It does not verify or acquire the dependency bytes.

## Verified source inventory, not a feature-completion verdict

The [Hoothin source snapshot](https://github.com/hoothin/UserScripts/tree/e12c9192996c81451c88a85d47950e38104f9b1d) is the initial reference. User-directed access to a source page is not runtime support, and a repository-level license is not assumed to cover every distributed file.

| Source | Reference and reuse boundary | Native / Original / Hybrid acceptance |
| --- | --- | --- |
| Picviewer CE+ | [Exact readme](https://github.com/hoothin/UserScripts/blob/e12c9192996c81451c88a85d47950e38104f9b1d/Picviewer%20CE%2B/README.md), [rule types](https://pv.hoothin.com/rules/overview.html); confirm individual redistribution rights before copying. | Existing media viewer and narrow optional bridge are not full upstream parity. Original listing only. Hybrid visible toolbar coexistence is not original execution inside Workshop. |
| Pagetual | [Exact readme](https://github.com/hoothin/UserScripts/blob/e12c9192996c81451c88a85d47950e38104f9b1d/Pagetual/README.md), MPL-2.0 script; [pinned rule blob](https://api.github.com/repos/hoothin/UserScripts/git/blobs/61939f1ee46669847ddb1176237530fb026373f4). | No new runtime. 181 of 682 rows have nonempty string in at least one of eight named script-hook fields. Data-only rules must use an allowlisted schema; never silently drop executable hooks or treat remaining rows as proven compatible. |
| SearchJumper | [Separate source](https://github.com/hoothin/SearchJumper/tree/1d58de1ccd563c54f9fa72a7d38515af65aac34b); top-level GPL-3.0 and script MPL-2.0 boundary needs license review. | Compare context actions and configuration migration; all three modes pending. |
| DownloadAllContent | [Exact readme](https://github.com/hoothin/UserScripts/blob/e12c9192996c81451c88a85d47950e38104f9b1d/DownloadAllContent/README.md); main MIT header, separately assess add-ons. | Chapter extraction, ordered batch, format parity and mode acceptance pending. |
| X-Downloader | [Exact source](https://github.com/hoothin/UserScripts/blob/e12c9192996c81451c88a85d47950e38104f9b1d/X-Downloader/X-Downloader.user.js), MIT header. | Existing MediaForge X source selection is separately tested; no parity claim across media types, signed-in routes or upstream mode. |
| Easy Offline and True URL downloads | [Easy Offline](https://github.com/hoothin/UserScripts/blob/e12c9192996c81451c88a85d47950e38104f9b1d/Easy%20offline/Easy%20offline.user.js), [True URL](https://github.com/hoothin/UserScripts/blob/e12c9192996c81451c88a85d47950e38104f9b1d/True%20URL%20downloads/True%20URL%20downloads.user.js), main MIT headers; do not assume add-on terms. | Authorized services and exact direct-file workflow need independent tests. Permission and source checks remain intact. |

Chinese language conversion, Select All Checkboxes, and mouse gestures are outside dedicated native parity. Generic compatibility is a separate future test, not a promise that these run today.

The [pinned upstream ledger](workshop-upstream-ledger.json) inventories all
35 userscript files across the two reviewed Hoothin trees. Twelve core and
companion files were checked against their Git blob identities, with SHA-256,
exact version and license declarations, and dependency/resource counts.
The other entries are inventory only; the three requested exclusions are
explicitly marked. No upstream script body or dependency ships in this
ledger. A missing license declaration blocks reuse unless separately cleared;
it is not proof that the author has never published a license elsewhere.
This matters for Picviewer CE+, its distribution and PDF companion, the
DownloadAllContent ZIP add-on, and the Easy Offline PikPak companion: unlike
some adjacent files, their reviewed headers do not declare a license.

The same ledger pins official license-file bytes for the named manager
foundations. Greasemonkey's reviewed source contains an MIT notice even though
the repository-level API reports no aggregate classification. The historical
Tampermonkey source notice is kept separate from the behavior of currently
distributed binaries. No production dependency or reuse approval is inferred.
Run `python3 -B tools/workshop_upstream_audit.py` for the offline CI check or
add `--verify-upstream` to compare the exact pins to the official GitHub
trees and raw blobs on demand. There are no automatic upstream requests.

For on-demand change review, run
`python3 -B tools/workshop_upstream_changes.py hoothin/UserScripts --default-head`.
The command resolves the official development head once, then compares its
exact Git tree against the reviewed snapshot. Use `--revision` for a separately
chosen official commit. Changed paths retain their baseline and candidate
blob identities. New files are unreviewed; excluded files remain excluded.
A finding is not a version approval, license decision, permission review, or
automatic update. The default comparison makes no request for any script body.

Use `--channel stable` or `--channel prerelease` instead of selecting
development HEAD to inspect the first 20 entries of the
[official GitHub release listing](https://docs.github.com/en/rest/releases/releases#list-releases).
The newest published match in that window must resolve through its exact
tag to a commit before comparing trees. An empty window is reported as such
and never falls back to development HEAD. This does not classify tags with
no associated release, or any publication on another service.

For an explicitly chosen modified core or companion path, add
`--review-header PATH`. This reads exactly two bounded pinned source files
in memory, verifies each Git blob and reports changed, added, removed or
reordered directives. Grant API names can be shown; scope patterns,
dependency and update URLs, and the executable body are not returned.
A changed header is not a permissions verdict, and identical headers do
not prove that the executable code is unchanged or safe. Files are not
retained, installed, or run.

## Foundation comparison

- [Violentmonkey v2.50.0](https://github.com/violentmonkey/violentmonkey/tree/f3f4e7f50e92f84e83076046171e042ecce6c4ff), MIT: first candidate for selective re-use. Its [metadata reference](https://github.com/violentmonkey/violentmonkey/blob/6244c05d8e7699ff0eb23f761cf3011cfeebe37f/src/common/userscript-meta.js) is useful for comparisons, not a scope authorization boundary.
- [ScriptCat v1.5.2](https://github.com/scriptscat/scriptcat/tree/45ab315afe43e9e4042b762829763cc4c6cb703e), GPL-3.0: compare its editor and Chromium MV3/Firefox MV2 behavior; no dependency or copyleft import chosen.
- [Greasemonkey 4.14](https://github.com/greasemonkey/greasemonkey/tree/6080f9161d8f87780a1fc652e8418f9fd4627974), and [FireMonkey v3.12](https://github.com/erosman/firemonkey/releases/tag/v3.12), Firefox behavioral references. [Current Tampermonkey changelog](https://www.tampermonkey.net/changelog.php) is separate from its old [public source](https://github.com/Tampermonkey/tampermonkey).
- Catalog discovery: [Greasy Fork JSON API](https://greasyfork.org/en/help/api) for read-only discovery, [OpenUserJS terms](https://openuserjs.org/about/Terms-of-Service) and [ScriptCat official discovery docs](https://docs.scriptcat.org/en/docs/use/use/) for separate provider contracts. Proof of a catalog listing is not proof of permission to redistribute or safe installation.
- [Chrome userScripts API](https://developer.chrome.com/docs/extensions/reference/api/userScripts) starts at Chrome 120, above baseline MediaForge's Chrome 114 floor. Keep media available; runtime is a separately permissioned feature where supported. [Firefox documentation](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/userScripts) is not evidence for Opera GX/Noxviola. Registrations and permission expansion need real update and rollback testing. No injection fallback is authorized by existing media permissions.

## Control boundaries and speed

- Discovery, approval, execution and updating are separate. Treat pasted content and catalog metadata as inert data; never silently expand site scope or load declared dependencies during inspection.
- Separate pinned input bytes/hash from mutable upstream URLs. Distinguish source identity from user trust. Keep user-initiated original installs and first-party native work separate.
- Worker or isolated work applies to compatible tasks; a JavaScript isolated world alone cannot preempt a noncooperative DOM task. Do not promise automatic prevention of every page freeze. Measure only work with credible attribution and provide safe rollback.
- Compare baseline with no extension, MediaForge with no Workshop opened, native equivalent and original equivalent on pinned browsers, same inputs and independently verified outputs. Keep cold/warm, memory and idle measurements separate. The current preview's no-page-injection evidence is not a performance benchmark.

An unshipped first-party scheduling primitive preserves complete results and yields only between work slices. Run the pinned synthetic Windows fixture with `node tools/workshop-budget-bench.mjs`. In 12 paired Node 26.13.1 runs over 18,000 equal-output records, median queued-timer delay changed from 49.37 ms to 9.03 ms and total completion from 49.32 ms to 52.37 ms. This is a responsiveness/throughput trade-off in a local fixture, not browser INP, a speed guarantee, or proof for a complete governor. The primitive is not in the extension startup path.

## Next release contract

The machine-readable [release rows](workshop-release-gate.json) track the full 20-section acceptance. A validated candidate may have local or CI proof but remains unverified until scope and receipt are reviewed. A fully verified row needs exact commit, hosted run, and a human-readable tested scope. Automated syntax checks cannot independently prove those external claims. Run `python3 -B tools/workshop_release_gate.py --report` to list open rows with scoped partial receipts. A partial receipt can show useful progress without satisfying the row.
Run `python3 -B tools/workshop_release_gate.py --matrix` to see all 20
rows, their owning GitHub issue, related acceptance tracks, current state
and scoped receipt counts. Use the owning issue for follow-up instead of
creating duplicate gates. The matrix is generated from the same data as
the public packager, so it cannot report a separate release verdict. The public package command supports an explicit preflight:

```sh
python3 -B tools/workshop_release_gate.py --public
bash tools/package.sh artifacts/release HEAD --public
```

A version bump cannot silently become a new test ZIP while the hold remains. Do not use direct release or tag tools to bypass the checkpoint. Browser runtime parity, meaningful performance budgets, data migration, and Noxviola acceptance remain open; keep media issue #1 independent. Work items and their exact accepted evidence stay in the tracker, not in release marketing.


### Final candidate provenance

The ordinary checkout gate and the exact package revision's committed policy
both apply. Historical held candidates remain test-only, and public packaging
requires a clean checkout of the exact target. The tag workflow additionally
checks that the tag name and source revision match the package. After real
packaged browser tests, the build seals the individual ZIP hashes and uploads the
receipt with its attempt-specific build artifact.

For a reviewed future release, retrieve the exact GitHub Actions artifact for a
successful push on the release commit. Before promoting those same files, run:

```sh
python3 -B tools/workshop_publication.py verify DIRECTORY COMMIT RUN ATTEMPT --tag vVERSION
```

The verifier independently downloads the official artifact, validates its GitHub
digest, checks the exact run/attempt and named packaged steps, and compares the
sealed individual ZIP hashes to the local candidate. It does not publish or
mark checklist rows verified. After an authorized publication, independently
check the published tag and asset digests against the sealed set. The existing
Chromium job is not browser-matrix or Opera GX execution evidence.

### Performance attribution

Use direct timing for first-party managed work only. Chrome's
[Long Animation Frames](https://developer.chrome.com/docs/web-platform/long-animation-frames#better_script_attribution)
can report a slow frame without identifying an isolated-world script that
contributed. Distinguish page-level/unattributed frames from measured job
cost. Verify measured managed work, uninstrumented isolation and page-only
work separately before surfacing per-script attribution.

### Picviewer coexistence

The candidate Chromium test `tools/picviewer-coexistence-browser.cjs` uses a
local float-bar contract patterned after the pinned upstream DOM. It checks
that the preferred bar does not duplicate MediaForge's overlay, opt-out
immediately removes only MediaForge's additions, moving away clears stale
actions, and the save matches the exact selected original bytes. It also
checks delayed bar placement and an unchanged upstream-owned control. This
fixture does not run the original userscript or certify original-mode parity,
all Picviewer rules, or real-site compatibility.

### Opera GX evaluation

The current read-only Workshop package was exercised in an isolated Windows
Opera GX 140.0.6074.73 profile, not the primary browser profile. Catalog and
keyboard browsing, local script storage and fingerprints, worker-backed rule
review, selected-media viewing, and the Picviewer contract fixture passed.
The page responsiveness fixture preserved all 144 key events in each lane
and the same three gallery assets in both discovery lanes.

Opera GX opened its own GX Corner startup page even in the no-extension
control. The browser harness blocks external requests everywhere and counts
requests from the test's own pages and unknown initiators; it does not treat
requests demonstrably from the already-open startup tab as Workshop traffic.
This is not evidence for signed-in sites, native userscript registration in
Opera GX, store distribution, or parity on the rest of the browser matrix.

### First-party selection search

The SearchJumper card links to a native preview that can read a small
explicitly selected passage from the sidebar's source tab with one click.
The text appears in an editable local field; it is neither searched nor
stored by reading it. Form fields and content editors are excluded. Clicking
one destination opens a new tab with only the reviewed query, using the
[DuckDuckGo URL contract](https://duckduckgo.com/duckduckgo-help-pages/settings/params)
or the [Wikipedia search page](https://en.wikipedia.org/wiki/Special:Search).
This does not run the original script or implement its full menu, shortcut,
engine configuration, or browser compatibility surface.

## Inspect changes in two local script files

Open **Compare two local script files** to select a current and proposed
UTF-8 file. The comparison is separate from metadata comparison. It runs in
a disposable worker, preserves line endings, labels BOM and direction/control
characters in the preview, and never saves, executes, installs, or uploads a
file. It shows exact changed lines and source line numbers. A result over
80 changed lines or a long line labels the shortened preview. Oversized
files and overly expensive comparisons are refused rather than presented as
partial success. Cancel stops the worker and leaves the input files available
for retry. It is not a JavaScript parser or a safety verdict.

Either side can use an existing inactive library copy instead of a file on
disk. Choose the saved revision by its name, version if present, and
fingerprint suffix; the full SHA-256 is rechecked in the worker before
comparing the original bytes. A removed or changed stored copy produces
no diff. Choosing a saved revision does not overwrite the already selected
file or modify the library. Switch back to the file option to reuse it.

## Make a local edit without touching the original

Open **Edit a local script copy**, choose a complete UTF-8 file up to 256
KiB, then modify the draft in the text area. Opening another file is
refused while the draft has unsaved edits. **Download edited copy** writes a new
file, and **Save inactive copy** first checks the userscript metadata and
saves a separate hash-addressed library copy. Neither runs code or installs
a script. After a save is confirmed, you can open another script without
discarding the saved revision first. If you type while a save is in progress,
the saved file contains the earlier snapshot and the newer edits stay open.

An untouched export with **Preserve original** keeps the exact input bytes.
Edited files with uniform line endings keep that existing format and any
UTF-8 BOM. Edited files with mixed line endings require an explicit format
choice. Drafts do not autosave, and this plain-text editor does not check
JavaScript syntax or prove compatibility.

Before saving an edit, choose **Review draft declarations** to compare the
draft header against the original. The same comparison rules as the
standalone header tool flag site scope, grants, dependencies, execution
settings and unknown directives for review. Another edit clears the result
rather than leaving a stale review on screen. This is not script execution,
installation, syntax validation, or a safety verdict.

For a disposable Firefox editor proof, run
`python -B tools/workshop_firefox_editor_smoke.py CANDIDATE_ZIP NEW_OUTPUT GECKODRIVER FIREFOX`.
The probe installs a temporary test XPI in a new profile, opens the real
editor, and verifies the downloaded UTF-8 BOM, CRLF and edited text bytes
on disk. It does not reuse a signed-in profile or publish an XPI.

From the inactive library, **Edit a copy** opens a saved revision directly
in the editor. The original bytes are checked against its fingerprint
before opening. Existing unsaved edits stay open until you discard them;
reopening after a discard restores the original saved source. Saving
creates a separate inactive copy, never replaces the baseline.

Choose **Check JavaScript syntax** to statically parse a Classic script or
ES module. The disposable worker uses pinned Acorn 8.19.0; no syntax work
runs until you ask. An error includes a line and column; changing the text
or mode clears the result. A budgeted refusal is not a syntax verdict. A
successful parse does not run code, validate browser compatibility, or
certify safety. TypeScript and JSX are not accepted by these JavaScript modes.

The parser is bundled only for Workshop builds with the editor. Its
published npm package integrity was checked before extracting only the
ES module and MIT license; both files are SHA-256 checked at packaging.
The exact Chromium test ZIP grew from 727,918 to 787,262 bytes (59,344
bytes) for the feature; the parser only starts on an explicit check.

The source-tab performance panel can also sample completed HTTP(S) resource
loads for the same three seconds. It shows the first 128 browser-reported
entries (if capped), how many exposed positive transfer sizes, and the sum
of those reported sizes. Zero or undisclosed values are not counted as cache
hits or as proof of zero network traffic. The browser's
[Resource Timing API](https://w3c.github.io/resource-timing/#dom-performanceresourcetiming-transfersize)
may conceal cross-origin sizes. This is neither complete traffic accounting
nor a single-script diagnosis. Workshop starts no resource requests, keeps
no observations outside the panel, and sends no resource URLs.

On browsers that expose [Long Animation Frames](https://developer.chrome.com/docs/web-platform/long-animation-frames),
the same sample reports long frames that actually reached rendering and
finished during the three-second window. The count and longest observed
duration are page-level observations, not a frame-rate estimate or script
attribution. The comparison includes only the count from complete samples.
Unsupported browsers say timing is unavailable. Frame entries, script
locations and URLs are never copied into Workshop or its numeric export.

GitHub search results offer **Check GitHub releases**. One explicit request
reads the first page of up to ten published releases from the exact,
previously listed public repository. The panel labels stable and prerelease
entries and links only to their corresponding GitHub release pages. Drafts,
assets and notes are not displayed or opened by Workshop. A bare Git tag
is not a [published release](https://docs.github.com/en/rest/releases/releases#list-releases).
No follow, install, background feed or asset download is started by this
action.

The page sampler displays the source host and binds the sample to that exact
origin (including port). If a source tab was reused for another origin,
open Workshop from that page instead. No URL path or query is stored or
shown by the sampler.

**Download offline EPUB** adds a reflowable ebook export to the reviewed
chapter draft. It preserves the current chapter order and reviewed text,
escapes source text rather than including scripts or images, and places
only internal chapter links in its contents. The ordinary media downloader,
text and offline HTML remain unchanged. Documents have no remote assets.
The format reuses the existing stored ZIP writer for the required first
uncompressed mimetype entry. See the [EPUB container specification](https://www.w3.org/TR/epub-33/#sec-zip-container-mime)
and [EPUBCheck](https://github.com/w3c/epubcheck/releases/tag/v5.4.0).
Unsupported XML characters are reported without dropping any text or
clearing the draft. No full upstream DownloadAllContent parity is inferred.

When a page has no declared next link, **Choose a link by ID or class**
accepts one simple anchor selector, for example a.next or #next. Only
one visible matching link on the current same-origin page is eligible.
Hidden, missing, complex or ambiguous candidates never navigate. Editing
the selector clears prior review; confirmation rechecks the current
source, the selector, and the exact target. No rule code, prefetch,
automatic page turning, or saved selector is introduced.

**Save or reopen a chapter project** preserves reviewed chapters as a
versioned local JSON file so the draft can be resumed without storing
page contents automatically. Import reads a bounded UTF-8 file off-thread.
It previews the title, host, and text without opening any source links.
Only a separate merge adds unique chapters to the current draft in order.
Exact duplicates leave existing entries intact; invalid files and any merge
that exceeds the chapter limit leave the whole draft unchanged.

Codeberg public repository discovery uses the documented
[Forgejo repository-search API](https://forgejo.org/docs/latest/user/api/usage/)
with one explicit, anonymous request per submitted search and a bounded first
page. Rows must bind to the returned exact public repository and canonical
Codeberg listing. Bookmarks may also be pasted directly without network.
No asset, settings page, raw installer, or authorization is requested.
The December 9 live anonymous Codeberg endpoint responded with HTTP 429;
the tested positive result is a controlled API fixture, not a live listing
acceptance claim. Rate limits are shown without retry or fallback.

The offline source diagnostics can identify a narrow pattern where a named
function passes its own name directly to a timeout of up to one second.
This is a source-shape hint, not proof that anything runs, repeats, consumes
a particular amount of time, or can safely be rewritten. Indirect and
ambiguous forms are deliberately not inferred. No timer is started during
review.

The local editor offers **Check scoped companion compatibility**. Choose
an exact HTTPS origin and it checks the draft's proposed output bytes
using the same declaration rules as the separately packaged companion.
It reports path counts, timing, grant names, and a draft fingerprint, not
the source paths or code. The check never opens a site, activates scripts
or changes permissions. A passing declaration check does not establish
browser support, runtime behavior, or script safety. It separates the current
MediaForge userscript API state from the external manager (not inspected) and
hybrid execution (not coordinated). These statuses do not describe native
MediaForge media tools or activity in another extension.
**Download local review receipt** saves the checked draft SHA-256, size, mode
statuses and declaration counts as a JSON note. It includes no code, site
address or matching patterns, is not an approval receipt, and never installs or
runs a script. Changing the draft, output endings, or checked origin clears the
current receipt. Review the new exact draft before exporting a new receipt.

Edited script exports now show the browser's completed or unconfirmed
save in the editor. A refused save leaves the draft and the original bytes
unchanged, and a retry downloads a separate file.

**Review this extension's browser permissions** shows a snapshot after
an explicit check. It separates permissions declared by the manifest
from grants returned by the browser, summarizes host coverage and the
native userscript permission, and says when current grants cannot be
read. It does not list individual origins, inspect other extensions,
request anything, or imply that any script is installed or running.
