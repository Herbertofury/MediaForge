# Reproduce a live userscript manager migration

Violentmonkey uses the real Dashboard → Settings | Backup → Export to zip path in [Violentmonkey v2.50.0](https://github.com/violentmonkey/violentmonkey/releases/tag/v2.50.0). It does not install anything into an existing profile, browse a catalog, or turn on script execution. The only entries are two synthetic scripts edited in the dashboard.

ScriptCat uses **Tools → Local Backup → Export File** and, in a headless browser, the official manual download link that appears. It uses [ScriptCat v1.5.2](https://github.com/scriptscat/scriptcat/releases/tag/v1.5.2) with cloud backup and external access left untouched.

1. For Violentmonkey, download the upstream `Violentmonkey-mv3-v2.50.0.zip`; the smoke requires release SHA-256 `72f1de5a2edc4bc3cd3b3ca06c2b3631cdde4f06f8ed9e8b2b565bf77258b36c`.
   For ScriptCat, download `scriptcat-v1.5.2-chrome.zip`, SHA-256 `72615ddc91aae40d9e4d36b44cf3ae27c69e94a3db81e44857eaa2f168748390`.
2. Point `MFGX_MANAGER_ZIP` at that file, `MFGX_TEMP_ROOT` at an existing disposable artifact directory, and `MFGX_EXTENSION_DIR` at the unpacked Chromium Workshop test build. If needed, set `CHROMIUM` and `MFGX_PYTHON` to the local executables.
3. Run `node tools/workshop-manager-live-export.cjs violentmonkey` or `node tools/workshop-manager-live-export.cjs scriptcat` in a checkout with Playwright installed. The runner leaves the generated ZIP, converted JSON, and closed test profile in a fresh child directory for audit.

The test requires the converter's decoded outputs to match both original UTF-8 sources, and the packaged Workshop to restore and re-download those same bytes as inactive copies. It does not qualify settings, values, dependencies, permissions, activation, a return migration into Violentmonkey, or other manager versions. It is a manual integration check, not a separate public-release approval.

### Full-capacity Violentmonkey round trip

Run `node tools/workshop-manager-live-export.cjs violentmonkey --count 120` with the same environment. The harness first imports a synthetic ZIP through Violentmonkey's visible **Import from zip** control, with network requests blocked and no permitted matching page. It requires the vendor's report of 120 imports, then downloads a **separate** ZIP from its official export control. The converter and packaged Workshop compare all 120 exact UTF-8 SHA-256 fingerprints and check that an incorrect count leaves the library unchanged. No vendor setting, storage value, permission, or active registration is brought over.

The December 9 Windows run used the official v2.50.0 manager ZIP above and a Workshop test build from `618d97b9334f05c6ab0e675a1ba22ff270066050`. The official UI export SHA-256 was `c1e84763ccdeaf94dcff3c133019a4624adb8057b3eac3a737461b20959a6cbd`. Direct ZIP and converter restore passed in Chromium, Edge, and Opera GX. Disposable Firefox 162 separately verified the direct ZIP and wrong-count refusal. This is local Windows evidence for 120 originals, not hosted CI running the upstream manager or a signed Firefox release. The small manually edited dashboard smoke remains separate.

To reproduce the missing-file case in ScriptCat 1.5.2, run `node tools/workshop-manager-live-export.cjs scriptcat --same-title`. Two distinct installed scripts share a title; the upstream ZIP contains only one. The check must refuse conversion and leave no output.

## Refuse a backup with the right count but wrong bytes

For any supported manager, add `--expected-sha256 ORIGINALS.sha256` to the converter command with `--inactive-backup NEW_JSON`. Put one 64-character SHA-256 fingerprint per line, without names, from known-good local originals **before** export. The file is read-only, accepts up to 120 fingerprints, and is order-independent. A same-count substitution reports how many are missing or unexpected, writes no output, and logs no fingerprints. A manifest derived from the backup itself cannot establish that the backup has the intended originals. This is optional and does not migrate settings, values, approvals or active registrations.

The CLI stages complete bytes beside the requested output and publishes without replacing an existing name. A failed stage does not leave a partial file under the requested name. On POSIX, choose a local output filesystem that supports hard links; if creation is unsupported, use another folder. The converter does not fall back to a potentially partial write.

## Firefox package smoke

To verify a synthetic archive in Firefox, run the disposable XPI harness with its Chromium WorkshopTest ZIP, a new output directory, geckodriver and Firefox binary, plus one or both **manager backup** arguments:

```text
python -B tools/workshop_firefox_editor_smoke.py WORKSHOP_ZIP NEW_OUTPUT GECKODRIVER FIREFOX --manager-backup ScriptCat UI_EXPORT_ZIP CONVERTED_JSON
```

Use only synthetic archives created for testing. The converted JSON supplies expected SHA-256 fingerprints, not data for the restore. The harness checks the preview mismatch and then verifies the bytes saved by the real browser UI. It uses a disposable Firefox profile and does not establish signed/public Firefox packaging.
