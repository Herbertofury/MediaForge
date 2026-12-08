use super::presentation;
use hls_transmux::{
    ByteRange, Error, HlsInput, HlsInputs, PrepareOptions, ResourceBudget, Source, SourceLocation,
    TextResource, finalize_staged_classic, prepare_hls,
};
use std::{
    collections::BTreeMap,
    future::Future,
    io::{self, Read, Seek, SeekFrom, Write},
    pin::Pin,
    sync::Arc,
    task::{Context, Poll},
};
use wasm_bindgen::prelude::*;
type R<T> = Result<T, Error>;
type FutureR<'a, T> = Pin<Box<dyn Future<Output = R<T>> + Send + 'a>>;
const MAX: u64 = 512 * 1024 * 1024;
const PIECE: u64 = 16 * 1024 * 1024;
#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = globalThis, js_name = mfRead)]
    fn read_slot(slot: u32, offset: f64, dst: &mut [u8]) -> i32;
    #[wasm_bindgen(js_namespace = globalThis, js_name = mfWrite)]
    fn write_slot(slot: u32, offset: f64, src: &[u8]) -> i32;
}

#[derive(Debug)]
struct BrowserFile {
    slot: u32,
    offset: u64,
    len: u64,
}
impl BrowserFile {
    fn new(slot: u32, len: u64) -> Self {
        Self {
            slot,
            offset: 0,
            len,
        }
    }
}
fn ioerror() -> io::Error {
    io::Error::other("OPFS range transfer rejected")
}
impl Read for BrowserFile {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        let n = (self.len - self.offset).min(out.len() as u64) as usize;
        if n == 0 {
            return Ok(0);
        }
        let count = read_slot(self.slot, self.offset as f64, &mut out[..n]);
        if count < 0 || count as usize != n {
            return Err(ioerror());
        }
        self.offset += n as u64;
        Ok(n)
    }
}
impl Write for BrowserFile {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        let end = self
            .offset
            .checked_add(data.len() as u64)
            .filter(|&n| n <= MAX)
            .ok_or_else(ioerror)?;
        let n = write_slot(self.slot, self.offset as f64, data);
        if n < 0 || n as usize != data.len() {
            return Err(ioerror());
        }
        self.offset = end;
        self.len = self.len.max(end);
        Ok(n as usize)
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
impl Seek for BrowserFile {
    fn seek(&mut self, position: SeekFrom) -> io::Result<u64> {
        let offset = match position {
            SeekFrom::Start(n) => Some(n),
            SeekFrom::Current(n) => self.offset.checked_add_signed(n),
            SeekFrom::End(n) => self.len.checked_add_signed(n),
        };
        self.offset = offset.filter(|&n| n <= self.len).ok_or_else(ioerror)?;
        Ok(self.offset)
    }
}
impl tokio::io::AsyncWrite for BrowserFile {
    fn poll_write(
        mut self: Pin<&mut Self>,
        _: &mut Context<'_>,
        data: &[u8],
    ) -> Poll<io::Result<usize>> {
        Poll::Ready(Write::write(&mut *self, data))
    }
    fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }
    fn poll_shutdown(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }
}

#[derive(Debug, Default)]
struct StagedSource {
    entries: BTreeMap<String, (u64, u64)>,
}
impl StagedSource {
    fn get(&self, loc: &SourceLocation, range: Option<&ByteRange>, max: u64) -> R<Vec<u8>> {
        let SourceLocation::Url(u) = loc else {
            return Err(Error::invalid("not a staged URL"));
        };
        let Some(&(p, size)) = self.entries.get(u.as_str()) else {
            return Err(Error::invalid("resource not in stage"));
        };
        let (offset, n) = range.map_or((0, size), |r| (r.offset, r.length));
        if n == 0 || n > max || offset.checked_add(n).is_none_or(|end| end > size) {
            return Err(Error::invalid("bad staged range"));
        }
        let mut file = BrowserFile::new(0, p + size);
        file.seek(SeekFrom::Start(p + offset))?;
        let mut out = vec![0; n as usize];
        file.read_exact(&mut out)?;
        Ok(out)
    }
}
impl Source for StagedSource {
    fn read_text<'a>(&'a self, loc: &'a SourceLocation) -> FutureR<'a, TextResource> {
        Box::pin(async move {
            let content = String::from_utf8(self.get(loc, None, 65536)?)
                .map_err(|_| Error::invalid("manifest text error"))?;
            Ok(TextResource {
                content,
                location: loc.clone(),
            })
        })
    }
    fn read_bytes<'a>(
        &'a self,
        loc: &'a SourceLocation,
        range: Option<&'a ByteRange>,
    ) -> FutureR<'a, Vec<u8>> {
        Box::pin(async move { self.get(loc, range, PIECE) })
    }
}
fn patch(
    file: &mut BrowserFile,
    video: &presentation::Track,
    audio: &presentation::Track,
) -> R<u64> {
    let mut p = 0;
    let mut movie = None;
    while p < file.len {
        let mut b = [0u8; 8];
        file.seek(SeekFrom::Start(p))?;
        file.read_exact(&mut b)?;
        let n = u64::from(u32::from_be_bytes(b[..4].try_into().unwrap()));
        if n < 8 || n > file.len - p {
            return Err(Error::invalid("classic bounds"));
        }
        if &b[4..] == b"moov" && (movie.replace((p, n)).is_some() || n > PIECE) {
            return Err(Error::invalid("moov bounds"));
        }
        p += n;
    }
    let (p, n) = movie.ok_or_else(|| Error::invalid("classic moov missing"))?;
    let mut bytes = vec![0; n as usize];
    file.seek(SeekFrom::Start(p))?;
    file.read_exact(&mut bytes)?;
    presentation::align_mp4(&mut bytes, video, audio).map_err(Error::invalid)?;
    file.seek(SeekFrom::Start(p))?;
    file.write_all(&bytes)?;
    Ok(file.len)
}

#[wasm_bindgen]
pub struct StagedMux {
    src: StagedSource,
    total: u64,
}
#[wasm_bindgen]
impl StagedMux {
    #[wasm_bindgen(constructor)]
    pub fn new(total: u32) -> Result<StagedMux, JsValue> {
        let total = u64::from(total);
        if total == 0 || total > MAX {
            return Err(JsValue::from_str("stage cap"));
        }
        Ok(Self {
            src: StagedSource::default(),
            total,
        })
    }
    pub fn add(&mut self, audio: bool, name: &str, pos: u32, len: u32) -> Result<(), JsValue> {
        if name.is_empty()
            || name.len() > 64
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-.".contains(&b))
            || len == 0
            || u64::from(len) > PIECE
            || u64::from(pos) + u64::from(len) > self.total
            || self.src.entries.len() >= 512
        {
            return Err(JsValue::from_str("bad stage descriptor"));
        }
        let role = if audio { "audio" } else { "video" };
        let path = format!("https://fixture.invalid/{role}/{name}");
        if self
            .src
            .entries
            .insert(path, (pos.into(), len.into()))
            .is_some()
        {
            return Err(JsValue::from_str("duplicate stage descriptor"));
        }
        Ok(())
    }
    pub async fn finish(self) -> Result<u32, JsValue> {
        let f = |error: &dyn std::fmt::Display| JsValue::from_str(&error.to_string());
        let mut timing = [
            presentation::Track::default(),
            presentation::Track::default(),
        ];
        let mut inputs = Vec::new();
        let src = Arc::new(self.src);
        for (i, role) in ["video", "audio"].into_iter().enumerate() {
            let name = format!("https://fixture.invalid/{role}/");
            let url = |s: &str| -> Result<SourceLocation, JsValue> {
                Ok(SourceLocation::Url(url::Url::parse(s).map_err(|e| f(&e))?))
            };
            let playlist = url(&format!("{name}{role}.m3u8"))?;
            for path in src
                .entries
                .keys()
                .filter(|s| s.starts_with(&name) && s.contains("init-"))
            {
                timing[i]
                    .add_init(
                        &src.get(&url(path)?, None, PIECE).map_err(|e| f(&e))?,
                        i == 1,
                    )
                    .map_err(JsValue::from_str)?;
            }
            for path in src
                .entries
                .keys()
                .filter(|s| s.starts_with(&name) && s.contains("chunk-"))
            {
                timing[i]
                    .add_media(&src.get(&url(path)?, None, PIECE).map_err(|e| f(&e))?)
                    .map_err(JsValue::from_str)?;
            }
            inputs.push(HlsInput::custom(src.clone(), playlist));
        }
        let audio = inputs.pop().unwrap();
        let video = inputs.pop().unwrap();
        let options = PrepareOptions::default()
            .with_write_mfra(false)
            .with_budget(
                ResourceBudget::default()
                    .with_max_in_flight_reads(1)
                    .with_max_probe_segments_per_input(2),
            );
        let mux = prepare_hls(HlsInputs::new(video).with_audio(audio), options)
            .await
            .map_err(|e| f(&e))?;
        let mut fragments = BrowserFile::new(1, 0);
        mux.write_to(&mut fragments).await.map_err(|e| f(&e))?;
        let mut classic = BrowserFile::new(2, 0);
        let length = fragments.len;
        let bytes =
            finalize_staged_classic(&mut fragments, length, &mut classic).map_err(|e| f(&e))?;
        let checked = patch(&mut classic, &timing[0], &timing[1]).map_err(|e| f(&e))?;
        if bytes != checked {
            return Err(JsValue::from_str("classic length mismatch"));
        }
        Ok(checked as u32)
    }
}
