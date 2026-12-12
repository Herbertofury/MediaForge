// Preserve presentation origin for the narrowly supported clear ISO BMFF profiles.
// Exported MP4 packet data and byte offsets are never changed here.
type R<T> = Result<T, &'static str>;

#[derive(Clone, Copy)]
struct Span<'a> {
    bytes: &'a [u8],
    offset: usize,
    kind: [u8; 4],
}

impl<'a> Span<'a> {
    fn root(bytes: &'a [u8]) -> Self {
        Self {
            bytes,
            offset: 0,
            kind: *b"root",
        }
    }
    fn children(self) -> R<Vec<Self>> {
        let mut result = Vec::new();
        let mut p = 0;
        while p < self.bytes.len() {
            let n = u32_at(self.bytes, p)? as usize;
            let end = p.checked_add(n).ok_or("box_overflow")?;
            if n < 8 || end > self.bytes.len() || result.len() >= 4096 {
                return Err("unsupported_box_range");
            }
            let kind = self.bytes[p + 4..p + 8]
                .try_into()
                .map_err(|_| "box_type")?;
            result.push(Self {
                bytes: &self.bytes[p + 8..end],
                offset: self.offset + p + 8,
                kind,
            });
            p = end;
        }
        Ok(result)
    }
    fn optional(self, kind: [u8; 4]) -> R<Option<Self>> {
        let mut result = None;
        for x in self.children()? {
            if x.kind == kind && result.replace(x).is_some() {
                return Err("duplicate_box");
            }
        }
        Ok(result)
    }
    fn one(self, kind: [u8; 4]) -> R<Self> {
        self.optional(kind)?.ok_or("required_box_missing")
    }
}
fn u32_at(d: &[u8], p: usize) -> R<u32> {
    let b = d.get(p..p + 4).ok_or("truncated_field")?;
    Ok(u32::from_be_bytes(
        b.try_into().map_err(|_| "truncated_field")?,
    ))
}
fn v0(b: Span<'_>) -> R<()> {
    if b.bytes.first() != Some(&0) {
        return Err("unsupported_version");
    }
    Ok(())
}

#[derive(Clone, Copy)]
struct Time {
    n: i128,
    d: i128,
}
impl Time {
    fn new(n: i128, d: u32) -> R<Self> {
        if d == 0 {
            return Err("missing_timescale");
        }
        Ok(Self {
            n,
            d: i128::from(d),
        })
    }
    fn sub(self, b: Self) -> Self {
        Self {
            n: self.n * b.d - b.n * self.d,
            d: self.d * b.d,
        }
    }
    fn min(self, b: Self) -> Self {
        if self.n * b.d <= b.n * self.d {
            self
        } else {
            b
        }
    }
}
#[derive(Default)]
pub struct Track {
    scale: u32,
    native_id: u32,
    edit: i128,
    gap: u32,
    movie_scale: u32,
    pts: Option<Time>,
    count: usize,
}
impl Track {
    pub fn add_init(&mut self, init: &[u8], is_audio: bool) -> R<()> {
        if self.scale != 0 {
            return Err("extra_initialization");
        }
        let moov = Span::root(init).one(*b"moov")?;
        let mv = moov.one(*b"mvhd")?;
        let tr = moov.one(*b"trak")?;
        let tk = tr.one(*b"tkhd")?;
        let md = tr.one(*b"mdia")?;
        let h = md.one(*b"hdlr")?;
        let mh = md.one(*b"mdhd")?;
        if h.bytes.get(8..12) != Some(if is_audio { b"soun" } else { b"vide" }) {
            return Err("unexpected_track_role");
        }
        v0(mv)?;
        v0(mh)?;
        v0(tk)?;
        let scale = u32_at(mh.bytes, 12)?;
        let movie = u32_at(mv.bytes, 12)?;
        if scale == 0 || movie == 0 || scale > 1_000_000 || movie > 1_000_000 {
            return Err("source_timescale_outside_bound");
        }
        let mut gap = 0;
        let mut edit = 0;
        if let Some(edts) = tr.optional(*b"edts")? {
            let e = edts.one(*b"elst")?;
            v0(e)?;
            let n = u32_at(e.bytes, 4)? as usize;
            if !(1..=2).contains(&n) || e.bytes.len() != 8 + 12 * n {
                return Err("complex_source_edit");
            }
            if n == 2 {
                if u32_at(e.bytes, 12)? != u32::MAX || u32_at(e.bytes, 16)? != 65536 {
                    return Err("complex_source_edit");
                }
                gap = u32_at(e.bytes, 8)?;
            }
            let ds = 8 + 12 * (n - 1);
            let m = u32_at(e.bytes, ds + 4)? as i32;
            if m < 0 || u32_at(e.bytes, ds + 8)? != 65536 {
                return Err("complex_source_edit");
            }
            edit = i128::from(m);
        }
        self.scale = scale;
        self.movie_scale = movie;
        self.gap = gap;
        self.edit = edit;
        self.native_id = u32_at(tk.bytes, 12)?;
        Ok(())
    }
    pub fn add_media(&mut self, data: &[u8]) -> R<()> {
        if self.scale == 0 {
            return Err("expected_initialization_first");
        }
        let mut have = false;
        for part in Span::root(data).children()? {
            if part.kind != *b"moof" {
                continue;
            }
            have = true;
            let frag = part.one(*b"traf")?;
            let tfhd = frag.one(*b"tfhd")?;
            let dt = frag.one(*b"tfdt")?;
            let tr = frag.one(*b"trun")?;
            let flags = u32_at(tfhd.bytes, 0)?;
            if flags & 0xff000000 != 0 || u32_at(tfhd.bytes, 4)? != self.native_id {
                return Err("wrong_fragment_track");
            }
            let at = 8 + 8 * usize::from(flags & 1 != 0) + 4 * usize::from(flags & 2 != 0);
            let default = if flags & 8 != 0 {
                Some(u32_at(tfhd.bytes, at)?)
            } else {
                None
            };
            let mut dts = match dt.bytes {
                [0, 0, 0, 0, a, b, c, d] => i128::from(u32::from_be_bytes([*a, *b, *c, *d])),
                [1, 0, 0, 0, a, b, c, d, e, f, g, h] => {
                    i128::from(u64::from_be_bytes([*a, *b, *c, *d, *e, *f, *g, *h]))
                }
                _ => return Err("unsupported_tfdt"),
            };
            let format = u32_at(tr.bytes, 0)?;
            let variant = format >> 24;
            let opts = format & 0x00ffffff;
            if variant > 1 || opts & !0x0f05 != 0 {
                return Err("unsupported_run");
            }
            let n = u32_at(tr.bytes, 4)? as usize;
            self.count = self.count.checked_add(n).ok_or("sample_limit")?;
            if n == 0 || self.count > 1_000_000 {
                return Err("sample_limit");
            }
            let mut at = 8 + 4 * usize::from(opts & 1 != 0) + 4 * usize::from(opts & 4 != 0);
            for _ in 0..n {
                let duration = if opts & 0x100 != 0 {
                    u32_at(tr.bytes, at)?
                } else {
                    default.ok_or("no_duration")?
                };
                if duration == 0 {
                    return Err("no_duration");
                }
                at += 4 * ((opts & 0x700).count_ones() as usize);
                let composition = if opts & 0x800 != 0 {
                    let x = u32_at(tr.bytes, at)?;
                    at += 4;
                    if variant == 0 {
                        i128::from(x)
                    } else {
                        i128::from(x as i32)
                    }
                } else {
                    0
                };
                if dts > 1_800_000_000_000 {
                    return Err("source_timestamp_outside_bound");
                }
                let a = Time::new(self.edit - dts - composition, self.scale)?;
                let timestamp = Time::new(i128::from(self.gap), self.movie_scale)?.sub(a);
                self.pts = Some(self.pts.map_or(timestamp, |old| old.min(timestamp)));
                dts += i128::from(duration);
            }
            if at != tr.bytes.len() {
                return Err("run_shape");
            }
        }
        if !have {
            return Err("no_media_fragment");
        }
        Ok(())
    }
}

pub fn align_mp4(data: &mut [u8], video: &Track, audio: &Track) -> R<()> {
    let first_video = video.pts.ok_or("no_video_presentation")?;
    let first_audio = audio.pts.ok_or("no_audio_presentation")?;
    let origin = first_video.min(first_audio);
    let moov = Span::root(data).one(*b"moov")?;
    let mv = moov.one(*b"mvhd")?;
    v0(mv)?;
    let movie_scale = i128::from(u32_at(mv.bytes, 12)?);
    if movie_scale == 0 || movie_scale > i128::from(u32::MAX) {
        return Err("missing_movie_timescale");
    }
    let mut patches = Vec::new();
    let mut max = 0;
    let mut roles = [false; 2];
    for track in moov.children()?.into_iter().filter(|b| b.kind == *b"trak") {
        let th = track.one(*b"tkhd")?;
        v0(th)?;
        let md = track.one(*b"mdia")?;
        let mh = md.one(*b"mdhd")?;
        v0(mh)?;
        let h = md.one(*b"hdlr")?;
        let (role, original, expected) = match h.bytes.get(8..12) {
            Some(b"vide") => (0, first_video, video.scale),
            Some(b"soun") => (1, first_audio, audio.scale),
            _ => return Err("unexpected_track_role"),
        };
        if std::mem::replace(&mut roles[role], true) {
            return Err("duplicate_track");
        }
        let scale = u32_at(mh.bytes, 12)?;
        if scale == 0 || scale != expected {
            return Err("different_track_timescale");
        }
        let diff = original.sub(origin);
        let ticks = (2 * diff.n * i128::from(scale) + diff.d) / (2 * diff.d);
        let desired = ticks * movie_scale;
        if desired % i128::from(scale) != 0 {
            return Err("non_integral_movie_time");
        }
        let desired = u32::try_from(desired / i128::from(scale)).map_err(|_| "time_overflow")?;
        let mut duration = u32_at(th.bytes, 20)?;
        let mut gap = 0;
        if let Some(e) = track.optional(*b"edts")? {
            let e = e.one(*b"elst")?;
            v0(e)?;
            let n = u32_at(e.bytes, 4)? as usize;
            if !(1..=2).contains(&n) || e.bytes.len() != 8 + 12 * n {
                return Err("complex_output_edit");
            }
            if n == 2 && u32_at(e.bytes, 12)? == u32::MAX && u32_at(e.bytes, 16)? == 65536 {
                gap = u32_at(e.bytes, 8)?;
                patches.push((e.offset + 8, desired));
                duration = duration
                    .checked_sub(gap)
                    .and_then(|d| d.checked_add(desired))
                    .ok_or("bad_track_duration")?;
                patches.push((th.offset + 20, duration));
            } else if n != 1 || desired != 0 {
                return Err("would_need_new_edit_box");
            }
        } else if desired != 0 {
            return Err("would_need_new_edit_box");
        }
        let _ = gap;
        max = max.max(duration);
    }
    if roles != [true, true] {
        return Err("missing_tracks");
    }
    patches.push((mv.offset + 16, max));
    for (at, value) in patches {
        data[at..at + 4].copy_from_slice(&value.to_be_bytes());
    }
    Ok(())
}
