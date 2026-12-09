# GIF Conversion

MediaForge GX 0.4 rebuilds the MP4-to-GIF path around frame correctness, long-video stability, and maximum visual quality.

## Maximum-quality default

The default preset uses:

- 256-color local palettes per encoded frame;
- stable ordered dithering for smoother gradients without random temporal noise;
- compositor-synchronized frame capture through `requestVideoFrameCallback()` when available;
- exact centisecond timing distribution so 24/30 FPS exports do not drift over long clips;
- exact duplicate-frame folding: visually identical source samples extend timing instead of wasting another encoded frame;
- chunked GIF output storage so large files do not repeatedly reallocate/copy one enormous contiguous buffer.

Two alternate presets are available: **Clean** (256 colors, no dither) and **Fast** (192 colors, no dither).

## Long-video corruption guardrails

Older builds waited only for `seeked`, which can occur before a newly decoded video frame is actually presented. 0.4 waits for the compositor frame callback after each seek when supported, then captures the canvas. It also removes the old 5,000-frame conversion cap.

The encoder now grows as fixed chunks and builds the final Blob from those chunks. A hard failure occurs before the output exceeds the browser-safe 3.75 GiB boundary; MediaForge GX will not knowingly save a partial/corrupt GIF.

## Timing accuracy

GIF frame delays are integer centiseconds. Instead of rounding every 30 FPS frame to the same 30 ms, MediaForge GX distributes 30/40 ms frame delays so cumulative playback duration tracks the source. The regression suite checks ten-minute 30, 40, and 50 FPS schedules.

**40 and 50 FPS** are optional targets in sidebar Settings. 50 FPS uses 20 ms
delays for full sample intervals. Duplicate source frames may fold, so the
encoded frame count can be lower and a slower source does not gain motion
detail. Higher settings can increase conversion time and file size. Defaults
are unchanged. [GIF89a] specifies 10 ms timing units; a positive delay cannot
represent 120 evenly spaced frames per second. Playback in another app may
also differ from the encoded timing.

The held candidate's converter test uses a one-second 120 FPS video
with a different frame index encoded into every image. At the 50 FPS
export setting, Chromium and Opera GX produced 50 distinct, ordered
frames with 20 ms delays and a one-second total duration. This verifies
sampling from a 120 FPS source, not a 120 FPS GIF or playback on Discord.

To keep all the motion when the original video is directly downloadable,
choose **Download** instead of **GIF** on the video card. A packaged
browser check reads the actual saved video back, compares its exact bytes,
and independently confirms all 120 frames are still present.

[GIF89a]: https://www.w3.org/Graphics/GIF/spec-gif89a.txt

## Export a segment

In the gallery, choose **Clip GIF** on a direct MP4 or WebM. Play or seek the video, then set start and end from the playhead. You can also type seconds directly. A blank end means the end of the source. **Use full video** resets the range; **Cancel** leaves the original unchanged and does not start a download. The current GIF width, FPS and quality settings carry over. A trimmed output gets a `-clip.gif` suffix; the ordinary **GIF** action is still one-click and exports the full video.

### If a GIF export stops

MediaForge 0.5.6 keeps the converter open on failure and shows the reason in the sidebar. **Retry conversion** keeps the existing source and options. **Retry save** uses the already encoded GIF when Chrome confirms that the previous save failed. If the converter closed or Chrome cannot confirm the save, check Downloads before restarting. A transient source failure can retry once; a refused or rate-limited source is not bypassed.
