# Reproduce the Violentmonkey migration smoke

This uses the real Dashboard → Settings | Backup → Export to zip path in [Violentmonkey v2.50.0](https://github.com/violentmonkey/violentmonkey/releases/tag/v2.50.0). It does not install anything into an existing profile, browse a catalog, or turn on script execution. The only entries are two synthetic scripts edited in the dashboard.

1. Download the upstream `Violentmonkey-mv3-v2.50.0.zip`; the smoke requires release SHA-256 `72f1de5a2edc4bc3cd3b3ca06c2b3631cdde4f06f8ed9e8b2b565bf77258b36c`.
2. Point `MFGX_VM_ZIP` at that file, `MFGX_TEMP_ROOT` at an existing disposable artifact directory, and `MFGX_EXTENSION_DIR` at the unpacked Chromium Workshop test build. If needed, set `CHROMIUM` and `MFGX_PYTHON` to the local executables.
3. Run `node tools/workshop-violentmonkey-live-export.cjs` in a checkout with Playwright installed. The runner leaves the generated ZIP, converted JSON, and closed test profile in a fresh child directory for audit.

The test requires the converter's decoded outputs to match both original UTF-8 sources, and the packaged Workshop to restore and re-download those same bytes as inactive copies. It does not qualify settings, values, dependencies, permissions, activation, a return migration into Violentmonkey, or other manager versions. It is a manual integration check, not a separate public-release approval.
