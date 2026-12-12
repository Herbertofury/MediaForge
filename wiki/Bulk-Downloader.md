# Bulk Downloader

The **Media on this page** panel is designed as a high-density media library rather than a one-shot downloader popup.

## Search

Search matches filename, URL, title/alt text, host, type, extension, MIME, and discovery source. Multiple words are ANDed.

Regex is supported:

```text
/character.*\.png/i
```

## Sorting

- Page position
- File size: largest / smallest
- Megapixels
- Width
- Height
- Type
- Filename
- URL

Unknown values are kept visible and sorted after known values instead of being silently dropped.

## Filters

- Images / GIFs / video / audio / SVG
- File-size presets and custom min/max MB
- Minimum/maximum width and height
- 512 / 1024 / 2048+ dimension presets
- 4 MP+
- Portrait / landscape / square-ish
- Same-host only
- Hide unknown metadata

## Selection

Selection is logical, not tied to currently materialized cards. That matters for virtualization: you can select all 2,000 matching records even though only the first viewport-sized batch exists in the DOM.

Actions include:

- Download selected
- ZIP selected
- Copy selected URLs
- Export JSON manifest
- Select visible
- Invert visible
- Clear selection

## Per-item actions

Every relevant record can expose:

- Download
- Save As
- View
- Copy URL
- Open source
- Save as real GIF for compatible MP4 animation/video
- Google Lens for HTTP(S) images

## ZIP export in 0.5.0

ZIP selected streams authorized direct media into temporary browser-private storage, preserves selection order and original bytes, and uses ZIP64 when needed. An incomplete response stops the entire export; reconnect to the original source and retry. Watch the browser download until it finishes. Ensure sufficient free local space for the temporary file and destination; browsers without private storage fall back to ZIP32. No new browser permission or upload is required.

## X profile videos and GIFs

Open a creator’s Media tab on X, then use the quick filter labeled with the creator’s handle. Select from the visible matches before downloading, copying or exporting. The filter only includes direct videos and GIFs supported by both the observed post and matching author metadata. It excludes reposted or uncertain clips, clears old selections when toggled, and stops the scoped export if the active profile changes. More results may appear as the page loads more posts; the filter does not archive an entire account.
