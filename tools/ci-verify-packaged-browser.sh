#!/usr/bin/env bash
# Browser lanes use a verified exact build from the same workflow attempt.
set -euo pipefail
lane="$1"
work_root=$(mktemp -d)
trap 'rm -rf -- "$work_root"' EXIT
runtime="$work_root/runtime"
mkdir "$runtime"
unzip -q artifacts/release/*-Chromium.zip -d "$runtime"

case "$lane" in
  streams)
node tools/zip-worker-browser.mjs
MFGX_GIF_RECOVERY_MODE=packaged MFGX_EXTENSION_DIR="$runtime" node tools/gif-recovery-browser.cjs
node tools/creator-selection-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/gif-tail-browser.cjs
MFGX_FPS_TEXTURED=1 MFGX_FPS_TARGETS=50 MFGX_EXTENSION_DIR="$runtime" node tools/gif-fps-browser.cjs
MFGX_SOURCE_FPS=120 MFGX_FPS_TARGETS=50 MFGX_ORIGINAL_FPS_PROOF=1 MFGX_EXTENSION_DIR="$runtime" node tools/gif-fps-browser.cjs
MFGX_GIF_VFR=1 MFGX_FPS_TARGETS=50 MFGX_EXTENSION_DIR="$runtime" node tools/gif-fps-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/gif-rust-browser.cjs
MFGX_GIF_QUALITY=clean MFGX_EXTENSION_DIR="$runtime" node tools/gif-rust-browser.cjs
MFGX_GIF_QUALITY=fast MFGX_EXTENSION_DIR="$runtime" node tools/gif-rust-browser.cjs
    ;;
  workshop)
MFGX_TEMP_ROOT="$work_root" node tools/workshop-native-userscripts-browser.mjs
vm_fixture="$work_root/manager-fixture"
mkdir "$vm_fixture"
python3 -B - "$vm_fixture/manager.zip" "$vm_fixture/scriptcat.zip" "$vm_fixture/greasemonkey.zip" "$vm_fixture/tampermonkey-export.json" "$vm_fixture/greasemonkey-full.zip" "$vm_fixture/greasemonkey-full.sha256" "$vm_fixture/greasemonkey-over-entries.zip" <<'PY'
import base64, json, sys, zipfile
from hashlib import sha256
scripts = {"Fixture one": "alpha", "Fixture two": "beta"}
manifest = {"scripts": {}, "values": {}, "settings": {"not": "transferred"}}
with zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_DEFLATED) as archive:
    for index, (name, namespace) in enumerate(scripts.items()):
        manifest["scripts"][name] = {"position": index, "config": {"enabled": index}}
        archive.writestr(name + ".user.js",
                         f"// ==UserScript==\n// @name {name}\n// @namespace {namespace}\n// ==/UserScript==\n")
    archive.writestr("violentmonkey", json.dumps(manifest))
with zipfile.ZipFile(sys.argv[2], "w", zipfile.ZIP_DEFLATED) as archive:
    archive.writestr("scriptcat-config.json", "{}")
    for name, namespace in scripts.items():
        archive.writestr(name + ".user.js",
                         f"// ==UserScript==\n// @name {name}\n// @namespace {namespace}\n// ==/UserScript==\n")
        archive.writestr(name + ".options.json", "{}")
        archive.writestr(name + ".storage.json", '{"ignore":"synthetic"}')
with zipfile.ZipFile(sys.argv[3], "w", zipfile.ZIP_DEFLATED) as archive:
    for i, (name, namespace) in enumerate(scripts.items()):
        script = name + ".user.js"
        url = "https://example.invalid/" + script.replace(" ", "%20") if i else None
        filename = script.replace(" ", "%20") if url else script
        archive.mkdir(name)
        archive.writestr(f"{name}/{filename}",
                         f"// ==UserScript==\r\n// @name {name}\r\n// @namespace {namespace}\r\n// ==/UserScript==\r\n")
        archive.writestr(f"{name}/.gm.json", json.dumps({"downloadUrl": url, "enabled": bool(i)}))
        archive.writestr(f"{name}/.stored.json", '{"ignore":"synthetic"}')
twin = []
for i, (_, namespace) in enumerate(scripts.items()):
    source = f"// ==UserScript==\r\n// @name Fixture Twin\r\n// @namespace {namespace}\r\n// ==/UserScript==\r\n// caf\u00e9\r\n".encode("utf-8")
    if not i:
        source = b"\xef\xbb\xbf"+source
    twin.append({"name": "Fixture Twin", "uuid": f"synthetic-{i}", "enabled": bool(i),
                 "source": base64.b64encode(source).decode("ascii"),
                 "requires": [{"source": "private fixture is not an original"}]})
with open(sys.argv[4], "x", encoding="utf-8") as export:
    json.dump({"version": "1", "scripts": twin, "settings": {"ignored": "fixture"}}, export)

# Authored Greasemonkey archive shape, not an official export.
def write_gm_fixture(path, mapped_groups):
    fingerprints = []
    with zipfile.ZipFile(path, "x", zipfile.ZIP_DEFLATED) as archive:
        for i in range(120):
            name = f"GM full {i:03}"
            filename = name + ".user.js"
            url = "https://example.invalid/" + filename.replace(" ", "%20") if i % 2 else None
            if url:
                filename = filename.replace(" ", "%20")
            body = (f"// ==UserScript==\r\n// @name {name}\r\n// @namespace gm-fixture-{i:03}\r\n"
                    f"// ==/UserScript==\r\n// caf\u00e9 {i}\r\n"
                    "globalThis.managerBackupExecuted=true;\r\n").encode("utf-8")
            if i % 3 == 0:
                body = b"\xef\xbb\xbf" + body
            fingerprints.append(sha256(body).hexdigest())
            archive.mkdir(name)
            archive.writestr(f"{name}/{filename}", body)
            archive.writestr(f"{name}/.gm.json", json.dumps({"downloadUrl": url, "enabled": bool(i % 2)}))
            archive.writestr(f"{name}/.stored.json", '{"notTransferred":"synthetic"}')
            if i < mapped_groups:
                resource = f"{name}/fixture-resource.txt"
                archive.writestr(resource, "Not a userscript or original")
                archive.writestr(f"{name}/.files.json",
                                 json.dumps({"https://example.invalid/fixture-resource.txt": resource}))
        assert len(archive.infolist()) == 480 + 2 * mapped_groups
    return fingerprints

fingerprints = write_gm_fixture(sys.argv[5], 16)  # 512 ZIP entries
assert fingerprints == write_gm_fixture(sys.argv[7], 17)  # 514 ZIP entries
with open(sys.argv[6], "x", encoding="ascii", newline="\n") as inventory:
    inventory.write("\n".join(fingerprints) + "\n")
PY
python3 -B tools/workshop_vm_backup.py "$vm_fixture/manager.zip" --inactive-backup "$vm_fixture/workshop.json"
python3 -B tools/workshop_vm_backup.py "$vm_fixture/scriptcat.zip" --manager scriptcat --inactive-backup "$vm_fixture/scriptcat.json"
python3 -B tools/workshop_vm_backup.py "$vm_fixture/greasemonkey.zip" --manager greasemonkey --inactive-backup "$vm_fixture/greasemonkey.json"
python3 -B tools/workshop_vm_backup.py "$vm_fixture/greasemonkey-full.zip" --manager greasemonkey --expected-count 120 --expected-sha256 "$vm_fixture/greasemonkey-full.sha256" --inactive-backup "$vm_fixture/greasemonkey-full.json"
gm_refused="$vm_fixture/greasemonkey-over-entries.json"
if python3 -B tools/workshop_vm_backup.py "$vm_fixture/greasemonkey-over-entries.zip" --manager greasemonkey --expected-count 120 --expected-sha256 "$vm_fixture/greasemonkey-full.sha256" --inactive-backup "$gm_refused" 2>"$vm_fixture/greasemonkey-over-entries.stderr"; then
  echo 'The local converter accepted a 514-entry Greasemonkey fixture.' >&2
  exit 1
fi
grep -Fxq 'Not reviewed: ZIP exceeds the 512-entry limit (folders and companion files count). Workshop has the same limit. Use a smaller backup if available. No output was written.' "$vm_fixture/greasemonkey-over-entries.stderr"
test ! -e "$gm_refused"
python3 -B tools/workshop_vm_backup.py "$vm_fixture/tampermonkey-export.json" --manager tampermonkey-json --inactive-backup "$vm_fixture/tampermonkey.json"
MFGX_VM_CONVERTED_BACKUP="$vm_fixture/workshop.json" MFGX_VM_DIRECT_BACKUP="$vm_fixture/manager.zip" MFGX_SC_CONVERTED_BACKUP="$vm_fixture/scriptcat.json" MFGX_SC_DIRECT_BACKUP="$vm_fixture/scriptcat.zip" MFGX_GM_DIRECT_BACKUP="$vm_fixture/greasemonkey.zip" MFGX_GM_CONVERTED_BACKUP="$vm_fixture/greasemonkey.json" MFGX_TM_CONVERTED_BACKUP="$vm_fixture/tampermonkey.json" MFGX_EXTENSION_DIR="$runtime" node tools/workshop-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/workshop-selection-search-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/workshop-playback-sample-browser.cjs
MFGX_VISIBILITY_FIXTURE=1 node tools/workshop-visibility-acceptance-browser.cjs "$runtime" "$work_root" candidate
MFGX_SYNTHETIC_GM_FIXTURE_DIR="$vm_fixture" MFGX_FULL_MANAGER=1 MFGX_EXTENSION_DIR="$runtime" node tools/workshop-complete-backup-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/workshop-permissions-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/workshop-page-performance-browser.cjs
MFGX_WORKSHOP_PAGE_CPU_RATE=4 MFGX_EXTENSION_DIR="$runtime" node tools/workshop-page-performance-browser.cjs
MFGX_TEMP_ROOT="$RUNNER_TEMP" MFGX_EXTENSION_DIR="$runtime" node tools/workshop-closed-panel-bench.cjs
MFGX_WORKSHOP_BENCHMARK=source-diff MFGX_EXTENSION_DIR="$runtime" node tools/workshop-page-performance-browser.cjs
    ;;
  providers)
MFGX_EXTENSION_DIR="$runtime" node tools/adaptive-download-browser.cjs
MFGX_TEST_LARGE=1 MFGX_TEST_SPLIT=1 MFGX_EXTENSION_DIR="$runtime" node tools/clear-hls-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/media-response-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/zip-selection-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/settings-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/shadow-refresh-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/css-source-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/viewer-instant-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/picviewer-coexistence-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/commons-original-browser.cjs
MFGX_COMMONS_MIDI=1 MFGX_EXTENSION_DIR="$runtime" node tools/commons-original-browser.cjs
MFGX_WIKIPEDIA_FILE=1 MFGX_EXTENSION_DIR="$runtime" node tools/commons-original-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/nasa-original-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/met-original-browser.cjs
MFGX_NASA_VIDEO=1 MFGX_EXTENSION_DIR="$runtime" node tools/nasa-original-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/image-header-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/video-dimension-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/x-attribution-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/x-mutation-batch-browser.cjs
MFGX_EXTENSION_DIR="$runtime" MFGX_CHECK_STORAGE_STARTUP=0 node tools/content-frame-settings-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/responsive-quality-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/download-receipt-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/tiktok-permission-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/document-selection-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/gallery-continuity-browser.cjs
MFGX_EXTENSION_DIR="$runtime" node tools/gallery-thumbnail-queue-browser.cjs
MFGX_FINISH_THUMBS=1 MFGX_EXTENSION_DIR="$runtime" node tools/gallery-thumbnail-queue-browser.cjs
MFGX_ROUTE_RACE=1 MFGX_RESOURCE_BURST=1 MFGX_EXTENSION_DIR="$runtime" node tools/browser-scale.cjs
MFGX_PANEL_FIXTURE=1 MFGX_EXTENSION_DIR="$runtime" node tools/settings-browser.cjs
    ;;
  *) echo 'Unknown browser acceptance lane' >&2; exit 2 ;;
esac
