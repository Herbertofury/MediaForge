# Violentmonkey backup dry run

From a MediaForge source checkout with Python 3 and Node installed:

```text
python -B tools/workshop_vm_backup.py backup.zip
```

This source-only tool reads a small Violentmonkey ZIP and prints a local
receipt. It does not extract its files, modify an extension, restore values,
or execute scripts. Do not post a real receipt publicly: script names and
namespaces may be private. The receipt does not disclose stored values.

Archive file names identify per-file records. The default declared name and
namespace identify storage, even when a localized file name differs. A backup
with storage omitted is different from a script with an explicitly empty
record. Source enabled intent is reported separately from the inactive review.

Verified with two actual archives exported by Violentmonkey 2.50.0's backup
UI in an isolated Chromium test profile. Only synthetic scripts and settings
were present; both had the same default name and different namespaces,
localized names and enabled states. The archive with data exported four
stored keys for the first script and an empty record for the second. The
archive without data omitted both; equal per-script hashes confirmed the
source bytes were unchanged.

Bounds: up to 4 MiB compressed, 512 archive entries, 256 KiB per item, and 6 MiB
total expanded. Archives that need subdirectories or exceed these bounds are
not reviewed. Global settings and extra entries are not restored or assessed.
A dry-run receipt is not a migration or script safety verification. Archive
import, typed-value restoration, resources, other managers, and rollback
remain separate acceptance work.

Source reference: [Violentmonkey 2.50.0](https://github.com/violentmonkey/violentmonkey/releases/tag/v2.50.0)
and [ScriptCat's pinned import regression](https://github.com/scriptscat/scriptcat/blob/7b9c3a42b041199d02ac09bf1b2a210e24b69e66/src/pkg/backup/import.test.ts#L109-L134).

## Move original files into Workshop as drafts

```text
python -B tools/workshop_vm_backup.py backup.zip --inactive-backup NEW-workshop-backup.json
```

Then choose the new JSON file in Workshop → My inactive scripts → Back up or
restore inactive copies. Inspect its contents, then choose Restore inactive
copies. The converter refuses an existing output path. It carries only the
original script bytes and SHA-256, at most 120 scripts. Outputs above 12
scripts use version 2; smaller outputs remain version 1 for compatibility. It never imports
stored values, custom matches/exclusions, dependencies, enabled states,
permissions, or settings. This is not a working-environment migration. Keep
the original archive for those settings. Neither file is encrypted.

The scripts-only conversion and Chromium restore were verified using an
actual Violentmonkey 2.50.0 ZIP exported with data in a disposable profile.

## ScriptCat local backups

```text
python -B tools/workshop_vm_backup.py scriptcat-backup.zip --manager scriptcat --expected-count 2 --inactive-backup NEW-workshop-backup.json
```

Set `--expected-count` to the number of scripts you intended to export (2 is only an example). If the count differs, nothing is written. This also works for the other supported managers. A matching count is not a substitute for checking script identities when the source manager may have substituted a script. In ScriptCat 1.5.2, an actual local export contained only one copy of two installed scripts with the same title and distinct namespaces. Keep the source installation intact until you can account for every original.

Use **Tools → Local Backup → Export File** in ScriptCat. The converter
recognizes the 1.5.2 local ZIP layout, requires the package marker and a
matching options/storage pair for each script, and reads only script
bodies. Restore the resulting JSON using the same Workshop flow. No
ScriptCat settings, values, subscriptions, resources or permissions import.

**Compare the script count before switching.** ScriptCat 1.5.2 names
backup entries from the script display metadata without including the
namespace. In the tested build, two differently namespaced scripts with
the same declared name appeared in the installed list, but only one
original appeared in the exported ZIP. Save any missing originals
individually before migrating; no importer can recover bytes absent
from the ZIP.

Two distinctly named scripts exported through the official 1.5.2 local
backup UI and restored in packaged Windows Chromium matched the exact
source bytes from that ZIP. See the [pinned ScriptCat exporter](https://github.com/scriptscat/scriptcat/blob/v1.5.2/src/pkg/backup/export.ts).


## Greasemonkey 4 local backups

For a bounded Greasemonkey 4 export, select the ZIP directly in Workshop.
The previous converter remains available for offline review. The direct path
requires the exact grouped export layout and never reads stored values or
copies dependencies. Use Greasemonkey's own export feature and keep the
original archive until you have reviewed the extracted copies.

To use the local converter instead:

```text
python -B tools/workshop_vm_backup.py backup.zip --manager greasemonkey --inactive-backup NEW-workshop-backup.json
```

Review and restore the resulting JSON as inactive copies. This supports the
[4.14 export layout](https://github.com/greasemonkey/greasemonkey/blob/6080f9161d8f87780a1fc652e8418f9fd4627974/src/bg/export-db.js),
with one usual userscript per folder and optional companion files. The
converter preserves the original bytes, discards active/disabled status,
never reads stored values, and does not transfer dependencies, resources,
icons or custom site settings. Keep the original ZIP for those details. It
refuses missing or ambiguous primary files, duplicate script identities and
unsafe paths rather than silently importing part of a backup. Archives are
subject to the same memory and 120-script limits as other conversions.

Compatibility verification replayed the pinned Greasemonkey exporter with
synthetic script records; this is not an attestation of the Firefox UI,
legacy Greasemonkey archives, or active runtime migration.


## Tampermonkey JSON export

In Tampermonkey, use Dashboard, Utilities, then **File → Export**. If
**TextArea → Export** is visible there, you can save its exported JSON text
as UTF-8 instead. This does not require Tampermonkey's optional instant
download permission. Open the JSON in Workshop's library backup review or
convert it into inactive Workshop copies:

```text
python -B tools/workshop_vm_backup.py backup.json --manager tampermonkey-json --inactive-backup NEW-workshop-backup.json
```

Only original script bytes from the documented
[version 1 JSON layout](https://www.tampermonkey.net/documentation.php?q=deploying)
are copied. ZIP uses a separate format and is not supported by this option.
Keep the original backup for settings, values, dependencies and resources;
none are imported, and nothing is activated.

A disposable Windows Chromium profile loaded the unmodified
[Tampermonkey 5.5.1 Store package](https://chromewebstore.google.com/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo)
as an unpacked test extension. Two synthetic editor originals matched the
real TextArea export byte-for-byte. The matching local browser test accepts
those files via `MFGX_TM_ACTUAL_JSON` and `MFGX_TM_EDITOR_ORIGINALS` (a JSON
array of separately recorded editor strings). Do not include real backups
or upstream extension files in this repository. The File/ZIP download
permission path and Firefox dashboard export were not verified.

### Verify a manager export above the old 12-copy limit

With the pinned official manager ZIP and a disposable Chromium test profile,
pass `--count 13` to the existing live dashboard fixture:

    node tools/workshop-manager-live-export.cjs scriptcat --count 13

The test creates synthetic, non-matching scripts using the real editor,
downloads the manager's ZIP, and compares the converter's result against
the exact submitted originals. The packaged browser then verifies both the
direct archive and the converted Workshop version 2 file. A mismatched count
must leave the library unchanged; a restore with the right count must match
every original SHA-256. On Windows the official ScriptCat 1.5.2 dashboard
exported both 13 and 120 independently recorded originals in Chromium.
The 120-original ZIP and converted version 2 backup each passed in
Chromium, Edge 158.0.4370.61 and Opera GX. A temporary Firefox 162.0
profile also restored all 120 from the real vendor ZIP after refusing a
count of 119. None of these tests qualifies other vendors' live dashboards
at that scale, settings, stored values, active scripts or store installation.
