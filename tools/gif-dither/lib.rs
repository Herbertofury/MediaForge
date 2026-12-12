const BIN_COUNT: usize = 65536;
const MAX_PIXELS: usize = 1920 * 1080;
const TABLE: usize = 64 * 256;
// Single instance, checked lengths, and no Rust raw-pointer dereference.
static INPUT: std::sync::Mutex<Vec<u8>> = std::sync::Mutex::new(Vec::new());
#[unsafe(no_mangle)]
pub extern "C" fn reserve(n: usize) -> usize {
    if n == 0 || n > MAX_PIXELS * 5 + TABLE + 768 {
        return 0;
    }
    let mut buf = INPUT.lock().unwrap_or_else(|e| e.into_inner());
    buf.resize(n, 0);
    buf.as_mut_ptr() as usize
}
#[unsafe(no_mangle)]
pub extern "C" fn release() {
    INPUT.lock().unwrap_or_else(|e| e.into_inner()).clear();
}
#[inline(always)]
fn sq(v: i32) -> i32 {
    v * v
}
#[inline(always)]
fn bounds(v: i32, low: i32, high: i32) -> (i32, i32) {
    let a = v - low;
    let b = high - v;
    (sq((-a).max(-b).max(0)), sq(a.abs().max(b.abs())))
}
#[inline]
fn shortlist<const GREEN: i32>(out: &mut Vec<u8>, pal: &[[u8; 3]], r: i32, g: i32, b: i32) {
    let r = r & !15;
    let g = g & !15;
    let b = b & !15;
    let mut lower = [0; 256];
    let mut upper = i32::MAX;
    for (j, [x, y, z]) in pal.iter().enumerate() {
        let (lr, ur) = bounds(*x as i32, r, r + 15);
        let (lg, ug) = bounds(*y as i32, g, g + 15);
        let (lb, ub) = bounds(*z as i32, b, b + 15);
        lower[j] = 2 * lr + GREEN * lg + lb;
        upper = upper.min(2 * ur + GREEN * ug + ub);
    }
    out.extend(
        lower[..pal.len()]
            .iter()
            .enumerate()
            .filter_map(|(i, &lo)| (lo <= upper).then_some(i as u8)),
    );
}
#[unsafe(no_mangle)]
pub extern "C" fn map(pixels: usize, width: usize, colors: usize, green_weight: i32) -> i32 {
    match green_weight {
        3 => map_frame::<3>(pixels, width, colors),
        _ => 0,
    }
}
fn map_frame<const GREEN: i32>(pixels: usize, width: usize, colors: usize) -> i32 {
    if pixels == 0
        || pixels > MAX_PIXELS
        || width == 0
        || width > pixels
        || colors == 0
        || colors > 256
    {
        return 0;
    }
    let total = pixels * 5 + TABLE + colors * 3;
    let mut raw = INPUT.lock().unwrap_or_else(|e| e.into_inner());
    if raw.len() != total || pixels % width != 0 {
        return 0;
    }
    let (input, rest) = raw.split_at_mut(pixels * 4);
    let (palette, rest) = rest.split_at_mut(colors * 3);
    let (lut, out) = rest.split_at_mut(TABLE);
    let mut entries = [[0u8; 3]; 256];
    for (index, color) in palette.chunks_exact(3).enumerate() {
        entries[index].copy_from_slice(color);
    }
    let pal = &entries[..colors];
    let mut cells: Vec<Vec<u8>> = vec![Vec::new(); 4096];
    let mut last = vec![u32::MAX; BIN_COUNT];
    let mut values = vec![0u8; BIN_COUNT];
    let mut x = 0;
    let mut y = 0;
    for (pix, dest) in input.chunks_exact(4).zip(out) {
        let p = (((y & 7) * 8) + (x & 7)) * 256;
        x += 1;
        if x == width {
            x = 0;
            y += 1;
        }
        let rgb = |byte: u8| {
            if GREEN == 4 {
                lut[p + byte as usize] as i32
            } else {
                byte as i32
            }
        };
        let r = rgb(pix[0]);
        let g = rgb(pix[1]);
        let b = rgb(pix[2]);
        let key = ((r >> 3) << 11 | (g >> 2) << 5 | b >> 3) as usize;
        let exact = (r << 16 | g << 8 | b) as u32;
        if last[key] != exact {
            let cell = ((r >> 4) << 8 | (g >> 4) << 4 | b >> 4) as usize;
            let set = &mut cells[cell];
            if set.is_empty() {
                shortlist::<GREEN>(set, pal, r, g, b);
            }
            let mut best = 0;
            let mut score = i32::MAX;
            for &i in set.iter() {
                let [pr, pg, pb] = pal[i as usize];
                let d = 2 * sq(r - pr as i32) + GREEN * sq(g - pg as i32) + sq(b - pb as i32);
                if d < score {
                    score = d;
                    best = i;
                }
            }
            last[key] = exact;
            values[key] = best;
        }
        *dest = values[key];
    }
    1
}
