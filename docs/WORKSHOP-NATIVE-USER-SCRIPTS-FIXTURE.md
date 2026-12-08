# Native browser consent fixture

This developer test uses a new Chromium profile, a synthetic extension and an
inert loopback server. It never uses a personal browser profile or adds the
userscripts permission to any MediaForge distribution.

Run after installing the repository's Playwright Chromium dependency. Point
`MFGX_TEMP_ROOT` at a disposable test-artifacts directory, then run:

```text
node tools/workshop-native-userscripts-browser.mjs
```

The test checks that a fresh profile rejects registration, enables only the
fixture through Chromium's visible Allow User Scripts switch, registers a
harmless DOM marker in the isolated userscripts world, and checks permitted
and out-of-scope pages. Unregistering the script and turning off the browser
switch both stop fresh injection. A successful run qualifies the browser
mechanism only. It does not qualify a MediaForge execution engine, storage,
third-party scripts, GM APIs, or another browser.

Reference: [Chromium User Scripts API](https://developer.chrome.com/docs/extensions/reference/api/userScripts).
