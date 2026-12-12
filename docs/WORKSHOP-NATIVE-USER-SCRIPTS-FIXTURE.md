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
third-party scripts or a complete userscript API in any browser.

## Microsoft Edge test

On Windows, set `CHROMIUM` to the installed `msedge.exe` and
`MFGX_EDGE_UI=1`, then run the same fixture with a disposable
`MFGX_TEMP_ROOT`. The workflow also runs this fixture as an independent
Windows job. It clicks the fixture's visible Details control, checks the
extension ID, refreshes the Details page before each consent transition,
and verifies the actual Edge switch changes. It does not edit browser
preferences, set policy, or grant a host permission through DevTools.

Locally, Edge 158.0.4370.61 verified default-off, isolated registration,
pause with the browser permission withdrawn, explicit resume, rollback,
and emergency removal. The optional loopback request remained pending
and did not register anything. This is a disposable native companion
test, not a production installation or full Edge/userscript API parity.

The fixture now uses Workshop's small registration component, verifies that
changed bytes cannot reuse a prior approval digest, and exercises a declared
exclusion through the real browser. The component supports one exact HTTPS
host (or the loopback fixture), a bounded UTF-8 source, explicit grants,
and the native isolated world. It refuses other matching semantics
and unsupported directives rather than approximating them. The trusted caller
must collect separate explicit user consent and request the site grant.
Neither that caller nor this component is included in a MediaForge installable
package yet.

The fixture also opens the separate loopback-only rehearsal page. Selecting a
file discloses its accepted paths and hash; it does not run the script.
Registering is a separate button and is disabled until the browser's switch
is on. The page reads back registered scopes and has explicit removal.
Playwright exercises the actual buttons, browser registration, excluded path,
narrow layout, reload and verified removal. One profile has the loopback host permission required by its fixture
manifest. A second profile starts without it and tests a separate browser
request after reviewing a file. A pending or declined request never
registers code. Even if the browser grants the request, the user must still
press Register. The headless Windows run observed a pending request, not an
accepted optional permission. This does not qualify real-site grants or
production Workshop integration.

Reference: [Chromium User Scripts API](https://developer.chrome.com/docs/extensions/reference/api/userScripts).

The runner requires a separate USER_SCRIPT world for each registration and
checks that the browser actually retained it. A replacement keeps the original
slot's world. The loopback browser test registers two distinct scripts on the
same page and verifies both the page and the second script cannot read the
first script's global. This isolates JavaScript globals, not the shared DOM
or main-thread CPU. No extension messaging or site permission was added.

The companion reads back the browser's world configuration as well as its
identifier. If the reviewed world has a custom content security policy,
unexpected messaging, or cannot be verified, the companion does not approve
new registration or label the slot as reviewed. It does not rewrite world
settings. An opaque slot can still be removed or stopped; the read-only
receipt check does not mutate it. A disposable browser fixture temporarily
applies a restrictive test configuration and confirms that registration is
refused before any code runs. This does not change the user's browser settings.
The separate lost-reply fixture verifies an already accepted test slot can be
removed when registration fails to return a reply. Duplicate admission
leaves issued slots unchanged; it does not borrow or remove an existing slot.

The companion accepts either `@grant none` or the explicitly declared
`GM_addStyle` (immediate style element) and `GM.addStyle` (Promise) at document
end or idle. The separately declared `GM_info` and `GM.info` expose a
read-only subset of the script's own checked metadata (including the header
and exact matching scope) at its requested timing. They do not expose
profile data, platform identifiers, or persistent values, and do not imply
the full manager API. No other manager APIs are enabled. Styles use a standard style element in the approved browser userscript
world. The companion never changes response headers, site policy, or
the page world's permissions. Browsers can treat extension-added styles
differently from the page's own styles.
The compatibility target is the two spellings in the
[Violentmonkey API reference](https://violentmonkey.github.io/api/gm/), not the
manager's entire API. The companion rechecks the exact bundled helper and
approved source in browser readback; an export contains the original only.
Changes to declared APIs need a fresh approval rather than a version update.

A legacy registration using a shared default world is not treated as a
verified dedicated-world registration. Remove it explicitly in the developer
companion, then review the local file to register again. The companion's
one-active-script UI rule remains unchanged.

## Reviewed replacement and rollback

Workshop's local compatibility panel shows the full SHA-256 of the checked
draft. Copy it to **Expected SHA-256 (optional)** before selecting a local file
in the companion to require an exact match to the checked bytes. A mismatch
blocks review and registration; changing the expected fingerprint clears any
prior review. A correct fingerprint verifies file identity only: you still
review the exact scope, grant browser access if necessary, and choose to
register. It is not an approval, signature, or script safety verdict.

The isolated Chromium rehearsal can replace the registered script using its browser-native update operation. The user selects and reviews a local file, sees both the new and current SHA-256, then deliberately applies it. A missing grant, stale baseline, changed routes, changed timing or unreadable registration is refused. The browser keeps one registration, reads back the updated bytes, and runs the replacement only on future matching loads. Before an actual replacement, the companion stores a local previous copy bound to the active SHA-256; an unavailable local save stops the update before registration changes. **Review previous version** checks the stored and active copies independently. **Restore reviewed version** is a separate action and keeps the same site, timing and API restrictions. A corrupted or withdrawn copy cannot be restored, and reload never reactivates it. Removing the registration clears the recovery record. Replacements and restores apply only to new matching page loads. No production extension permission is changed. [Chrome userScripts API](https://developer.chrome.com/docs/extensions/reference/api/userScripts).

## Registration state is read from the browser

A saved approval does not prove that a browser registration is still present. The read-only probe distinguishes drafts, revocations, needs review, unavailable browser state, missing site permission, and a missing registration. It reports registered only when current exact bytes and scope agree. Nothing is automatically restored. The Chromium test removes the registration first, confirms no injection, and explicitly reactivates only the exact reviewed bytes.

[Chrome](https://developer.chrome.com/docs/extensions/reference/api/userScripts#extension-updates) and [Firefox](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/userScripts#extension_updates) document clearing registrations during extension upgrades. An unpacked Chromium restart here reported a new install, not a true version upgrade, so the real upgrade acceptance remains unverified. The controlled removal test is not reported as an upgrade or as a production release.

## Local developer companion for one HTTPS origin

The loopback UI also has a source-only builder for an independent companion.
It does not modify MediaForge, inherit its media permissions, publish an
artifact, or install anything into a browser profile.

    python -B tools/package_workshop_companion.py NEW-LOCAL-FOLDER https://docs.example.com

Use an exact HTTPS origin, without trailing slash, port or wildcard. The
developer build targets Chromium 138+ with the browser's per-extension
Allow User Scripts switch. Review a local file before you request the
optional host grant. A grant alone does not register anything. Only
the same-site declarations and explicit grants described above are accepted.
Chromium's [host permission and match patterns](https://developer.chrome.com/docs/extensions/develop/concepts/match-patterns)
are distinct here: permission covers the named host; each newly reviewed
HTTPS registration additionally pins its allowed and excluded paths to
port 443. Old registrations without that port do not qualify for reuse.
If one is listed as unverified, remove it before loading the site and then
review the original file again. No automatic restoration occurs.
In a disposable Chromium profile with a test-only host grant, a local
route fixture runs on the authorized HTTPS path at 443 and stays inactive
at 8443 on the same host, on the excluded path, and on unmatched paths.
The fixture intercepts every request to its test origin and never contacts it.
The browser runs the approved script in its isolated userscripts world,
without MediaForge messaging, remote dependencies, or fallback injection.

Removing or pausing a registration doesn't undo changes already made to an
open page. **Pause script** keeps one exact reviewed copy in this companion's
local storage and verifies that the native registration was removed. It does
not withdraw site access. Reloading the companion or the site does not resume
the script. Review the saved fingerprint and paths, then explicitly resume;
a changed copy cannot run. You can discard the saved copy even when the
browser's userscript API is off. Revoking the site removes registrations,
verifies that site access is gone, and discards the saved copy. If you cannot
verify revocation, remove the companion in the browser.

The Windows loopback fixture in Chromium and Opera GX 140.0.6074.73 exercises
real native pause and resume, retains the original UTF-8 and line endings,
rejects a changed copy, and keeps the existing excluded path inactive.
Both runs used the browser's visible Allow User Scripts control in disposable
profiles. This is not Firefox or live HTTPS acceptance of the pause flow.

Windows Chromium verified the companion package had no required host
grant and started a real optional request without enabling registration.
The prompt remained pending in the isolated headless browser. Accepted
optional permission and HTTPS-site execution have not been qualified;
the positive execution and rollback tests above still use the separate
loopback fixture with a test-only manifest grant.

A separate Chromium fixture with a required test grant verified partial
failure honestly: the native registration was removed and stopped running
on new loads even though Chromium refused to release the required grant.
The companion does not report full site revocation when that happens.

### Firefox developer companion

    python -B tools/package_workshop_companion.py NEW-LOCAL-FOLDER https://docs.example.com --browser firefox

Firefox 136 and later use the MV3 native userscripts API with a separate
optional script permission. This build starts with neither that permission
nor the chosen HTTPS site's permission. Review first, request both through
Firefox deliberately, then explicitly register. A different site produces a
different Firefox add-on identity. See [Mozilla's permission requirements](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/userScripts#permissions).
Firefox does not accept a port in [match patterns](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Match_patterns#host). This build discloses
that its named host and reviewed paths can match any HTTPS port. It does
not emulate an exact port with inclusion globs, which Firefox treats as
alternatives to the normal match patterns in its
[userscript registration implementation](https://github.com/mozilla-firefox/firefox/blob/main/toolkit/components/extensions/ExtensionUserScripts.sys.mjs).

On Windows Firefox 162.0, the temporary test XPI exposed the intended site,
showed an inert review, and kept registration disabled when both scopes
were absent. The test does not accept the real browser's permission prompt,
contact the selected HTTPS site, or certify Firefox userscript execution.

A verified registration in the companion shows its current SHA-256.
**Download registered original** rereads the browser's exact site,
settings, and bytes against that display. If they changed, refresh the
review rather than exporting a different version. The download never
changes permissions or registration. In a disposable Chromium fixture,
the on-disk file matched the reviewed CRLF/UTF-8 source byte for byte,
and the same single browser registration remained active.

### Emergency stop and safe mode

The separate companion now offers **Stop Workshop scripts**. It records a
local safe-mode latch, removes registrations with the companion's Workshop
prefix (including unreadable ones), and reads back the native registration
list. This does not stop JavaScript already running in a loaded page, touch
any other extension, or revoke the configured site grant. If the browser
will not verify the stop, the companion says so and directs the owner to
turn it off in the browser instead.

If there is exactly one readable reviewed registration and no saved paused
copy, the companion attempts to preserve the exact source and fingerprint.
A failure to preserve a copy does not prevent removing the registration.
Existing paused and previous-version records are not erased. Safe mode
blocks activation and replacement across companion tabs. Leaving safe mode
does not register anything; even a saved copy needs a fresh review and an
explicit resume. This is a scoped developer companion, not a claim of
production userscript or renderer-wide emergency-stop support.

The companion also supports explicitly declared legacy
[GM_log(message)](https://www.tampermonkey.net/documentation.php?q=GM_log).
It writes a message to the normal local browser console in the scoped
userscript world. Workshop does not capture, persist, or upload console
messages; the grant does not add a browser permission or page-world
global. This does not implement a broader GM logging API or a network or
storage bridge. Exact original source export is unchanged.


Before the separate companion offers registration, replacement, or restore,
a bounded local worker parses the selected classic JavaScript. A syntax error
reports its location without displaying source, and browser state is unchanged.
Selecting a corrected file starts a new review; it does not run the file.
This is a syntax gate, not proof of intent, permissions, runtime behavior, or
support for ES modules. Acorn is bundled with its existing license.
