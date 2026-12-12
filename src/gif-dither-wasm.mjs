import * as paletteTools from './quantize.mjs';
const { applyPalette, applyPaletteDither, gifDitherByteTable } = paletteTools;

export function qualifiesForRustGifPalette(width, height) {
  return Number.isSafeInteger(width) && Number.isSafeInteger(height) &&
    width > 0 && height > 0 && width * height >= 32768 && width * height <= 1920 * 1080;
}

// Load only the extension's bundled module. Older or constrained browsers
// keep the original byte-identical encoder instead of failing the export.
export async function loadRustGifPalette(useDither) {
  if (typeof gifDitherByteTable!=='function') return null;
  try {
    const url = new URL(useDither?'./gif-dither.wasm':'./gif-clean-palette.wasm', import.meta.url);
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) return null;
    const { instance } = await WebAssembly.instantiate(await response.arrayBuffer());
    const { memory, reserve, map, release } = instance.exports;
    if (!(memory instanceof WebAssembly.Memory) || ![reserve,map,release].every(fn=>typeof fn==='function')) return null;
    let disabled = false;
    return (rgba, palette, width, amount) => {
      const pixels = rgba.length / 4;
      const fallback = () => amount>0 ? applyPaletteDither(rgba,palette,width,amount) : applyPalette(rgba,palette);
      if (disabled || !qualifiesForRustGifPalette(width,pixels/width) ||
          !palette.length || palette.length > 256) return fallback();
      try {
        const lookup = gifDitherByteTable(amount);
        const size = rgba.length + palette.length * 3 + lookup.length + pixels;
        const ptr = reserve(size);
        if (!ptr) throw new Error('GIF palette buffer unavailable');
        try {
          const bytes = new Uint8Array(memory.buffer);
          bytes.set(rgba,ptr);
          let cursor = ptr+rgba.length;
          for (const color of palette) { bytes.set(color,cursor); cursor+=3; }
          bytes.set(lookup,cursor);
          if ((useDither?map(pixels,width,palette.length):map(pixels,width,palette.length,3))!==1) throw new Error('GIF palette mapping failed');
          return new Uint8Array(memory.buffer).slice(ptr+size-pixels,ptr+size);
        } finally { release(); }
      } catch {
        disabled = true;
        return fallback();
      }
    };
  } catch { return null; }
}
