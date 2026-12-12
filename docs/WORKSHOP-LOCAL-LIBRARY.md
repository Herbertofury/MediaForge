# Workshop inactive script library

Open **My inactive scripts** and select a local userscript. MediaForge reads the
selected UTF-8 file and previews its declared name, version and size. Nothing is
saved until you choose **Save inactive copy**. The library retains the exact bytes,
including the original encoding marker and line endings, in this browser profile.
It does not sync, execute, install, fetch resources, or register a script.

The library holds up to 120 copies of up to 256 KiB each, showing 12 at a time.
Filter by script name, version, or the first six or more SHA-256 fingerprint characters, and sort by
recency, name, or size. The view only uses local metadata, and filter terms
are not saved. Changing the view does not change the library or your backup
selection, including selected copies that are temporarily hidden.
Identical SHA-256
copies are deduplicated even if you rename the source file. Different versions
are not overwritten. Download a copy before clearing browser extension data if
you need to keep it. Removing a library copy does not affect its source file.
Review its name, version and fingerprint before confirming. **Undo last removal**
can restore one verified inactive copy in this tab, including its original bytes
and metadata. It is cleared by closing or reloading the tab, another successful
removal, or **Discard Undo**. Undo never replaces a newer copy or an occupied
original slot, and checks capacity before writing. You can retry after resolving
a conflict. Missing or damaged originals cannot be recovered by Undo; keep a
verified backup.

To review a proposed update, choose **Use as current header** on a saved copy.
The version comparison opens with the declared header only, leaving the proposed
side intact. Paste the proposed header or choose a local UTF-8 userscript
file (up to 256 KiB), then compare. The file picker loads declarations only;
neither file is installed, changed, saved, or executed by comparing it.
When both sides came from exact files, the review shows whether their byte
counts and SHA-256 fingerprints match, even when the declarations did not
change. Fingerprints describe the complete files; they do not say which code
changed, whether a difference is meaningful, or whether the script is safe.
Editing a header clears its file association rather than comparing stale bytes.
Choosing another file also clears the old file association, even if the new
file cannot be read. The previous header remains as editable text; choose a
valid file again before reviewing fingerprints or saving a proposed copy.
For a changed file with the same declared identity, **Keep proposed copy
inactive** adds a separate exact copy without overwriting the saved baseline or
activating an update. Both versions remain independently downloadable. If the
baseline was removed or its stored bytes no longer match the reviewed
fingerprint, the comparison refuses the paired save without changing either
copy. Check saved originals and recover or re-select a verified baseline before
reviewing again. Ordinary standalone library save remains available.

The declared metadata is not a safety review. Original userscript runtime,
updates, compatibility APIs, and full Workshop release acceptance are separate.

## Portable inactive-library backup

From **My inactive scripts**, open **Back up or restore inactive copies**.
The JSON backup contains original bytes and SHA-256 for each copy, not
manager settings, permissions, approvals, or installation state. Backups
are unencrypted local files. Treat them as private if scripts contain private
data. Fingerprints detect damage; they do not prove who wrote a script.
**Download library backup** includes all saved originals, up to the full
120-copy library limit. Backups with more than 12 originals use native
version 2; smaller backups remain version 1, readable by the earlier
Workshop. Supported external manager exports can also contain up to 120
originals if the input fits the 4 MiB cap. ZIP review retains its 6 MiB
expanded total, 256 KiB per-entry ceiling and 512-entry limit.

**Download original scripts ZIP** exports standalone files for extraction.
The same backup selection applies. Each flat filename includes the original's
full SHA-256 so that versions with the same name do not overwrite each
other. All files retain their exact bytes. This ZIP is not a manager
configuration or Workshop restore file; keep the JSON backup for restoring
the library. Extract a file and review it in the destination manager before
installing it. MediaForge does not grant or transfer approvals.

For the controlled reverse-migration check, set `MFGX_KEEP_SOURCE_ZIP=1` when
running `tools/workshop-complete-backup-browser.cjs`. Pass the reported
synthetic archive to `node tools/workshop-manager-live-export.cjs violentmonkey
--source-zip ARCHIVE` with the same Chromium, artifacts directory and unpacked
Workshop test package, and set `MFGX_MANAGER_ZIP` to the pinned Violentmonkey
2.50.0 archive. The test accepts only the known 120 comment-only fixtures,
keeps native userscripts off in a fresh browser, and independently hashes
the official dashboard's re-export. This verifies original files, not
values, settings, approvals, or enable states.
To back up just a few, tick **Include in backup** on up to 12 copies
across pages and click **Download selected backup**. If another tab removes
a selected original, the backup is refused rather than omitting it.

A restore previews names and versions parsed from the actual file bytes. It
requires a separate action, skips exact copies, and adds every new copy in one
transaction or none if the library is full. Nothing runs on restore. This is
limited to supported manager archive formats and does not migrate settings,
stored values, permissions or active registrations.

An explicit restore can repair a copy whose library entry still exists but
whose original bytes are missing. Workshop checks the backup source first;
it restores just the missing bytes without changing the existing library
entry or replacing any existing source. If the selected restore does not
fit, neither new entries nor missing originals are written.

Use **Check saved originals** in the backup panel for a read-only integrity
check of the current library. A local worker checks stored sizes and SHA-256
fingerprints and reports missing or mismatched originals by name and short
fingerprint. It never contacts a site, rewrites the library or decides
whether a script is safe to run. This tab runs one integrity check, backup
preparation, or backup review at a time. Cancel the current task to switch.
The picker can still replace a backup already being reviewed, and unrelated
Workshop tools remain available.

Windows packaged Chromium and Opera GX verified exact-byte recovery, no
requests or script execution, rejection of damaged or approval-bearing
backups, deduplication, and no partial restore when capacity is insufficient.

### FireMonkey Settings export

For FireMonkey 3.12, choose the Settings-export JSON from the
[official Firefox add-on](https://addons.mozilla.org/en-US/firefox/addon/firemonkey/).
Workshop reads original JavaScript text as UTF-8, previews the script
count, and restores the exact encoded text only as inactive copies.
It does not restore settings, script values, enable flags or active
registrations. Userstyles are excluded with a visible count; only count
the userscripts when confirming a restore. A style-only export, mixed
script/style record, invalid Unicode or duplicate script identity is
refused. This format is based on the publisher's 3.12 source and a
controlled Workshop fixture, not a claim of complete FireMonkey migration.

The CLI uses the same parser and can require the full expected script
count before it writes a new file:

    python -B tools/workshop_vm_backup.py FireMonkey-settings.json --manager firemonkey-json --expected-count 12 --inactive-backup workshop-backup.json

Set the count to the number of userscripts in the export, not including
userstyles. The conversion does not modify the original JSON.

For an independent inventory, open **Verify exact originals (optional)** in
the restore form. Paste the SHA-256 fingerprints you recorded from known-good
originals, one per line without filenames. The entire reviewed backup has to
match those bytes even if you restore only a selection. A same-count
substitution is refused before changing the library. You can correct the
inventory without reading or choosing the file again. Pasted fingerprints
stay in this view and are not saved or sent; no code runs. An inventory made
from the backup itself cannot prove which originals should have been there.

For a disposable vendor test with known fixture bytes, set
MFGX_VENDOR_EXPECTED_INVENTORY to the pre-export list when running
tools/workshop-complete-backup-browser.cjs with the vendor archive and its
converter output. This tests the wrong and corrected inventories through the
actual restore controls, including the complete 120-copy case.

Backup **review** uses a temporary worker. Cancel finishes the old review
without restoring anything; selecting a different file also ends the old
worker. Review still returns every verified original to one explicit, atomic
restore. No worker exists before you select a file. Backup export uses the same worker lifecycle and can be canceled before
its download starts.

Controlled Windows Chromium benchmark, seven interleaved runs per method
after one warmup, same 12 × 256 KiB originals and SHA-256 results. Median
largest gap in a 4 ms UI timer dropped from 13.3 to 5.5 ms; median review
completion moved from 114.1 to 123.1 ms. This is responsiveness under this
test, not browser INP or a universal speed gain. Use
`MFGX_BACKUP_BENCH=1` with the packaged Workshop browser test to repeat it.

For preparing that same 12-file backup for download, another seven
interleaved Windows Chromium runs reduced the median largest UI timer gap
from 58.8 to 5.1 ms. Median preparation took 58.7 ms before and 66.2 ms
after. Both produced identical JSON bytes. Cancelling before preparation
completed produced no file, and retry saved all 12 unchanged originals.


## Draft callback diagnostics

The Script Studio parser flags potentially repeated page-wide queries, layout
reads, and literal requests inside inline mutation observer callbacks and
frequently fired document or window handlers (including scroll, pointer
movement and resize). It also pinpoints a new inline event handler defined
inside repeated code. Findings are source hints, not measured overhead or
proof that a callback runs; named and dynamic callbacks are not inferred.
The checker never executes the draft or reports its request destinations.


## Portable catalog view

Open **Portable view settings** under Discover to save a lightweight JSON
file covering catalog layout, compact spacing, and the search shortcut.
A file preview lists those three settings before an explicit apply action.
It never activates or imports scripts, bookmarks, accounts, or grants.
Older local view preferences are read when there is no new profile record;
an import replaces the three settings together or leaves the view unchanged
if the browser cannot save them.


The Windows Chromium candidate had no automated axe-core 4.14.1 violations
among 27 applicable tagged WCAG 2.0/2.1 A/AA checks at both 320 and 1120 px,
with the view profile and public catalog panes open. This isolated check
complements the real keyboard, storage-failure, and file-save fixtures; it
does not establish page-wide accessibility conformance or screen-reader
coverage. The audit library is not distributed with MediaForge.

### Accent color

Open **Workshop appearance** under Discover. Choose a suggested color or
enter a custom six-digit hex color, then use **Apply accent**. The background
stays black. The form rejects colors that cannot keep the primary label
and selected accent text readable against their known surfaces. **Restore
original accent** restores coral; a failed save keeps the previous setting.
This is one browser-local preference, not part of the portable layout file.
System high-contrast focus colors take priority where applicable.
