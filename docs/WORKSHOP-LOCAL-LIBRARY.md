# Workshop inactive script library

Open **My inactive scripts** and select a local userscript. MediaForge reads the
selected UTF-8 file and previews its declared name, version and size. Nothing is
saved until you choose **Save inactive copy**. The library retains the exact bytes,
including the original encoding marker and line endings, in this browser profile.
It does not sync, execute, install, fetch resources, or register a script.

The library is limited to twelve copies of up to 256 KiB each. Identical SHA-256
copies are deduplicated even if you rename the source file. Different versions
are not overwritten. Download a copy before clearing browser extension data if
you need to keep it. Removing a library copy does not affect its source file.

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
For a changed file with the same declared identity, **Keep proposed copy
inactive** adds a separate exact copy without overwriting the saved baseline or
activating an update. Both versions remain independently downloadable. If the
baseline was removed in another tab, the comparison cannot save the proposal
as a paired copy. Ordinary standalone library save remains available.

The declared metadata is not a safety review. Original userscript runtime,
updates, compatibility APIs, and full Workshop release acceptance are separate.
