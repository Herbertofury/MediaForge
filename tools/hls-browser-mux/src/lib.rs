mod presentation;
use hls_transmux::{
    HlsInput, HlsInputs, MemorySource, PrepareOptions, ResourceBudget, SourceLocation, prepare_hls,
};
use std::sync::Arc;
use wasm_bindgen::prelude::*;
const MAX: usize = 16 * 1024 * 1024;

#[wasm_bindgen]
pub struct ClearTrackMux {
    video: MemorySource,
    audio: MemorySource,
    used: usize,
    video_timing: presentation::Track,
    audio_timing: presentation::Track,
}
#[wasm_bindgen]
impl ClearTrackMux {
    #[wasm_bindgen(constructor)]
    pub fn new(video_playlist: String, audio_playlist: String) -> Result<ClearTrackMux, JsValue> {
        let used = video_playlist.len() + audio_playlist.len();
        if used > 65536 {
            return Err(JsValue::from_str("playlist_budget"));
        }
        Ok(Self {
            video: MemorySource::new().text(
                "https://mediaforge.invalid/video/media.m3u8",
                video_playlist,
            ),
            audio: MemorySource::new().text(
                "https://mediaforge.invalid/audio/media.m3u8",
                audio_playlist,
            ),
            used,
            video_timing: presentation::Track::default(),
            audio_timing: presentation::Track::default(),
        })
    }
    pub fn add(&mut self, is_audio: bool, name: &str, data: Vec<u8>) -> Result<(), JsValue> {
        if name.len() > 64
            || !name.ends_with(".m4s")
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
            || data.is_empty()
            || data.len() > MAX.saturating_sub(self.used)
        {
            return Err(JsValue::from_str("resource_budget_or_name"));
        }
        let timing = if is_audio {
            &mut self.audio_timing
        } else {
            &mut self.video_timing
        };
        let result = if name.starts_with("init-") {
            timing.add_init(&data, is_audio)
        } else {
            timing.add_media(&data)
        };
        result.map_err(JsValue::from_str)?;
        self.used += data.len();
        let (target, role) = if is_audio {
            (&mut self.audio, "audio")
        } else {
            (&mut self.video, "video")
        };
        *target = std::mem::replace(target, MemorySource::new())
            .segment(format!("https://mediaforge.invalid/{role}/{name}"), data);
        Ok(())
    }
    pub async fn finish(self) -> Result<Vec<u8>, JsValue> {
        let failure = |error: &dyn std::fmt::Display| JsValue::from_str(&error.to_string());
        let video = HlsInput::custom(
            Arc::new(self.video),
            SourceLocation::Url(
                url::Url::parse("https://mediaforge.invalid/video/media.m3u8")
                    .map_err(|e| failure(&e))?,
            ),
        );
        let audio = HlsInput::custom(
            Arc::new(self.audio),
            SourceLocation::Url(
                url::Url::parse("https://mediaforge.invalid/audio/media.m3u8")
                    .map_err(|e| failure(&e))?,
            ),
        );
        let options = PrepareOptions::default().with_budget(
            ResourceBudget::default()
                .with_max_in_flight_reads(2)
                .with_max_probe_segments_per_input(2),
        );
        let prepared = prepare_hls(HlsInputs::new(video).with_audio(audio), options)
            .await
            .map_err(|e| failure(&e))?;
        let (mut out, _) = prepared.into_mp4_bytes().await.map_err(|e| failure(&e))?;
        presentation::align_mp4(&mut out, &self.video_timing, &self.audio_timing)
            .map_err(JsValue::from_str)?;
        if out.len() > MAX {
            return Err(JsValue::from_str("output_budget"));
        }
        Ok(out)
    }
}
