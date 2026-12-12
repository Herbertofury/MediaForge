# Development & QA

## Commands

```bash
npm test
npm run check
npm run perf:model
npm run qa
```

With Playwright available, test the actual unpacked Chromium package with
`MFGX_EXTENSION_DIR=/path/to/unpacked-extension node tools/settings-browser.cjs`.
This covers the first-viewport entry, keyboard toggles, focus return and
settings that survive reopening the sidebar.

## Release line and Workshop admission

GitHub defaults to `main`. Review current candidate work on
`release/mediaforge-0.5.0`; verify the exact branch tip and revision before
using evidence for release decisions. Run from that reviewed checkout:

```bash
python -B tools/workshop_release_gate.py --matrix
python -B tools/workshop_release_gate.py --admission-json
```

`--matrix` lists requirements and can pass while the release is held. For
automation, use `--admission-json` on its own and require exit 0 plus JSON
`admitted: true`. Exit 1 means held (the report lists open requirements);
exit 2 means invalid or unreadable input, or invalid arguments. Reject missing
or unfamiliar reports and never infer admission from successful test packaging.

This is only the local Workshop ledger. It does not run the extension, obtain
browser/manager permissions, inspect a provider or qualify an installation.
A public package still needs the [full Workshop gate](https://github.com/Herbertofury/MediaForge/issues/98),
the exact tagged hosted run and the sealed-artifact verification in
`tools/workshop_publication.py`. Required browser checks and real Opera GX
acceptance stay separate. Ordinary CI does not upload release artifacts.

## Test coverage

The current suite covers:

- X rendition selection
- original X photo URL upgrading
- X payload media extraction
- trusted video-host rejection
- filename/path sanitization
- direct URL validation
- data-URL byte sizing
- duplicate record merge behavior
- GIF89a output
- ZIP CRC32 and envelope validity
- 0.3 performance-contract workload thresholds

## Static validation

`tools/validate.cjs` checks:

- MV3 manifest requirements
- Opera + Chromium panel references
- all-frame deep scanning configuration
- permission allowlist
- required files
- local-only script loading
- JavaScript syntax
- rejection of `eval` / `new Function`

## Performance model

`tools/perf-model.cjs` intentionally reports workload reductions rather than pretending a synthetic benchmark equals real browser latency. Use browser tracing/profile evidence when validating a specific website or machine.

## Performance checks

Run `npm run perf:model` for deterministic workload reductions and `npm run perf:ui` for the parity-checked 20,000-record panel CPU benchmark.
