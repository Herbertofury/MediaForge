# Resource observation memory proof

The ordinary MediaForge renderer keeps network observations so removed or
buffer-evicted media can still be found. This change preserves the observed
URL, type, initiator, title and complete decoded size. It derives filename
extension, thumbnail and source label only when asked for full discovery.
Discovery order, network behavior and size-replacement rules are unchanged.

## Reproduce the native save check

With a verified sandboxed Edge executable and its unpacked candidate, set
`MFGX_EXTENSION_DIR`, `CHROMIUM` and `MFGX_TEMP_ROOT` to the explicit disposable
paths, then run `node tools/workshop-resource-byte-proof.cjs` with the existing
Playwright environment. No user profile is used. Native file readback is
confined to a temporary downloads directory created by the test.

In the local Edge fixture, MediaForge recorded the exact 25,131 decoded
SVG bytes, retained that size across a later timing-opaque response, and did
not treat an HTTP 206 response as the whole asset. Ordinary sidebar Download
saved the byte-identical original after separate thumbnail loading. Discovery
itself made no added request. This is a focused local package check, not
a new hosted release requirement.

## Local Opera GX measurement

A separate authored equal-work fixture used 24 trusted keys, 72 decoded tiles
and one exact decoded video frame; each run made the same 75 loopback
requests. Old and new signed sandboxed GX each ran four fresh profiles
in bare/media/media/bare order. For each profile the first page was reported
separately; the three later pages were the warm samples. None opened Workshop
or executed a userscript. The same explicit full discovery produced 73
records with identical order and fields, including 15 removed tiles and
their original observed titles, with no extra requests.

The separate heap run used lightweight V8 retained-allocation sampling
and explicit garbage collection in each disposable renderer before reading
renderer JS heap. Six warm media samples per version had these observations:

| Instrument | Prior p50 (range), KiB | Candidate p50 (range), KiB |
| --- | ---: | ---: |
| Renderer JS heap after GC | 1930.97 (1930.91-1931.02) | 1919.23 (1919.15-1919.27) |
| Sampled retained bytes under resource-record observer stack | 47.48 (42.64-54.70) | 34.84 (34.48-38.98) |

Reported p50 uses nearest rank. Bare controls stayed near 1606.8 KiB.
This removes about 11.7 KiB of post-GC renderer JavaScript heap on that
fixture. It measures one first-party allocation path, not total browser or
system memory, startup, execution latency, energy, CPU or per-script cost.
The separate Edge heap sample failed the equal decoded-frame check and was
not used for memory figures. This does not close a Workshop acceptance row.
