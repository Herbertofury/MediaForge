# Firefox Workshop smoke check (internal only)

The public package matrix has not changed. This test derives a temporary, unsigned Firefox XPI from an exact held Chromium Workshop candidate, preserving runtime code byte-for-byte. The test adds one fixture script tag to the sidebar HTML; it is not packaged for distribution. It substitutes Firefox's background-script list and sidebar manifest entries, removes the Chromium-only sidebar permission, and adds a fixed test add-on ID and an isolated self-test page. It does not add native userscript permission.

For a reproducible unsigned preview with **no smoke-test hooks**, run the
exact-source packager while the Workshop is held:

    python -B tools/package.py NEW_OUTPUT EXACT_GIT_SHA --firefox-workshop

Alongside the unchanged default artifacts it writes a held
`*-WorkshopTest-Firefox.xpi` and includes it in the SHA-256 manifest. This
build uses Firefox's [background scripts](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background)
and [sidebar manifest entry](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/sidebar_action).
The public packager cannot emit this Firefox preview. No store signing,
browser-store release, or added userscript permission is implied. The
same smoke command below also accepts the held Firefox XPI; it installs
that exact file temporarily before using a separate instrumented copy.

Use a [Mozilla geckodriver release](https://github.com/mozilla/geckodriver/releases) and a supported Firefox binary. Run:

```text
python -B tools/workshop_firefox_smoke.py <held-Chromium.zip-or-Firefox.xpi> <new-test-output> <geckodriver> <firefox>
```

Geckodriver uses the [temporary add-on workflow](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/) and a fresh fixture-owned headless profile. The harness stays within the add-on's own documents, reports only a synthetic receipt to loopback, and does not ask WebDriver for browser-level privileges. No existing browser profile or security settings are used or modified.

Verified on Windows with Firefox **162.0** and geckodriver **0.37.1**. The test exercises actual background settings through the sidebar document, the seven-entry catalog, and a local worker preview of three synthetic SearchJumper entries without echoing a fixture header or adding link/icon elements. It does not qualify Firefox's toolbar or sidebar chrome, live userscripts, installation from a store, all media workflows, or a public Firefox release.

The temporary Firefox profile also uses a dedicated download folder. A top-level sidebar requested a PNG from a loopback fixture, waited for the browser's completion state, and produced exactly one byte-for-byte original file. A non-downloadable URL and a request from the wrong extension document were refused. This proves the direct-image path only, not streams, GIF exports or store distribution.

Passing `--verify-upgrade` builds a second temporary XPI with the same add-on ID and increments only the test manifest version. Firefox must report a real `onInstalled` update with the expected previous version. The test checks the original browser storage marker and the actual custom download-folder setting are preserved, and writes one byte-exact image per candidate to that folder. On Windows Firefox 162.0 this verified temporary 0.5.71 → 0.5.72. It is not a public v0.5.72 release, store-upgrade test, or proof of native userscript restoration; the current fixture has no userscript permission.

The Windows Firefox backup fixture also selected a corrupt local JSON and
confirmed it could not restore, then restored a valid CRLF/UTF-8 script
as an inactive draft. Neither preview wrote any library entry. After a real
same-ID temporary package update the original draft still existed, its exact
bytes were recoverable, and restoring the same backup skipped a duplicate.
This is Firefox IndexedDB and the actual Workshop restore form, not a test
that the script ran or that a browser store can install the candidate.

When run against the off-thread backup export candidate, the Firefox fixture
also clicks **Download library backup** for each package and verifies a real
JSON file on disk. It compares the expected original-byte SHA-256 and base64
against the file contents, without observing or controlling a personal
profile. This was verified on Windows Firefox 162.0 before and after a real
temporary same-ID update.

The current Windows Firefox fixture also validates the reviewed next-page
flow against a local server. Firefox opens the source page, the Workshop
preview leaves that tab in place, and a separate open action sends it to
the exact same-origin destination. Both the initial test package and a
real same-ID temporary update passed. This fixture expects a candidate
that includes reviewed next-page navigation.

Pass `--verify-greasemonkey` to build a separate synthetic Greasemonkey 4
ZIP into the temporary test harness. On Firefox 162.0 the real Workshop form
previewed without saving, restored two byte-exact inactive originals, ignored
a script-named dependency, and preserved the unrelated existing draft. With
`--verify-upgrade`, both temporary package versions passed. The test
fixture does not install Greasemonkey or test its current export UI.


When the held package includes Saved listings, the same disposable fixture
also displays one canonical saved repository link and provider without
requesting it. It verifies that the link remains intact across a real
same-ID temporary update, then removes it using the actual shelf control.
This verifies local shelf persistence and removal, not Firefox store
distribution, network catalog search, or native script execution.

On Firefox 162.0 the temporary install and its same-ID update also kept the
exact saved link when filtering hid and showed it. Previewing a portable
saved-listings file produced text, not a live link; discarding the preview
left storage unchanged. This does not verify Firefox's final save or merge
buttons for this format.

On that same install and update, a repeated chapter read retained the edited
title and exact pending text. Discarding the preview added no chapter; an
explicit re-read then used the normal chapter export path.

The smoke candidate must also reflow at 200% enlarged text at 320 and 1120
CSS pixels with the catalog view profile, library, Studio and performance
panes open. This reads the computed search text size and verifies that the
Studio file picker stays in the viewport without horizontal page scrolling.
It does not test forced colors in Firefox, a screen reader, or store builds.

For a candidate with EPUB export, the real temporary Firefox workflow saves
a book on install and a second book after a same-ID temporary update. The
fixture verifies the actual archive MIME, exact reviewed text, order, and
inert markup. Both books from the 2026-12-09 Windows Firefox 162 test passed
W3C EPUBCheck 5.4.0 with no warnings or errors. Neither temporary package
is a signed distribution or a production Firefox release.

Firefox can also review a manually selected visible same-origin next link
and preview its article after confirmation. The disposable Firefox 162
fixture exercised the path both before and after a real temporary package
update without adding any chapter automatically.

When the candidate includes portable chapter projects, the same disposable
Firefox fixture saves the actual JSON file and reviews and adds a local
project on both the initial package and the real same-ID temporary update.
Existing drafts are not changed until explicit confirmation, and the saved
file retains the reviewed text and the source host.
If selective restore is present, `--verify-greasemonkey` also reopens the
synthetic ZIP after the full-archive check and unchecks one original using
the Workshop form. Firefox must still validate the count of the entire ZIP,
save exactly the selected original bytes, and preserve the earlier draft.
This passed on Firefox 162.0 on both a temporary install and same-ID update
of the held candidate derived from `b5670d6`. It does not qualify a current
Greasemonkey export UI, native userscript execution, or a signed Firefox
package.

Pass `--verify-full-library` against a candidate with version 2 native
backup support. The disposable Firefox profile fills the entire 120-copy
inactive library, exports a local backup larger than 4 MiB, and refuses a
corrupt final fingerprint without writing any drafts. A valid preview is
also read-only until confirmation. Restore must add 119 copies, retain the
earlier draft, and reproduce all 120 SHA-256 fingerprints. This mode tests
the version 2 export function and the real restore form, not browser store
signing, active script execution, or the 256 KiB per-entry size limit.
