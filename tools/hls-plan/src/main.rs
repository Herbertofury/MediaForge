use m3u8_rs::{AlternativeMediaType, VariantStream, parse_master_playlist};
use std::{
    cmp::Ordering,
    io::{self, Read},
    process::ExitCode,
};

const MAX_BYTES: usize = 512 * 1024;

#[derive(Debug, PartialEq)]
enum Audio {
    Unverified,
    InBand,
    Separate(usize),
    ChoiceRequired,
}

#[derive(Debug, PartialEq)]
struct Plan {
    variant: usize,
    width: u64,
    height: u64,
    fps: f64,
    audio: Audio,
}

fn visual_quality(a: &VariantStream, b: &VariantStream) -> Ordering {
    let dimension = |v: &VariantStream| {
        v.resolution
            .map(|r| u128::from(r.width) * u128::from(r.height))
    };
    dimension(a).cmp(&dimension(b)).then_with(|| {
        a.frame_rate
            .unwrap_or(0.)
            .total_cmp(&b.frame_rate.unwrap_or(0.))
    })
}

fn plan(bytes: &[u8]) -> Result<Plan, &'static str> {
    if bytes.len() > MAX_BYTES {
        return Err("manifest_too_large");
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "malformed_manifest")?;
    if text.lines().next() != Some("#EXTM3U") {
        return Err("malformed_manifest");
    }
    if text
        .lines()
        .map(str::trim)
        .any(|line| line.starts_with("#EXT-X-SESSION-KEY:") || line.starts_with("#EXT-X-KEY:"))
    {
        return Err("protected_or_keyed_manifest");
    }
    if text.lines().any(|line| {
        line.starts_with("#EXT-X-DEFINE:") || line.starts_with("#EXT-X-CONTENT-STEERING:")
    }) {
        return Err("unsupported_manifest_indirection");
    }
    let mut declared = 0;
    let mut lines = text.lines();
    while let Some(line) = lines.next() {
        if line.starts_with("#EXT-X-STREAM-INF:") {
            // The parser accepts an absent URL as empty. A tagged variant
            // without a URI is malformed, not a lower-quality fallback.
            let next = lines.next().ok_or("malformed_manifest")?.trim();
            if next.is_empty() || next.starts_with('#') {
                return Err("malformed_manifest");
            }
            declared += 1;
        }
    }
    if declared == 0 {
        return Err("master_playlist_required");
    }
    let (rest, master) = parse_master_playlist(bytes).map_err(|_| "malformed_manifest")?;
    if !rest.iter().all(u8::is_ascii_whitespace)
        || master.variants.iter().filter(|v| !v.is_i_frame).count() != declared
    {
        return Err("malformed_manifest");
    }
    let mut best: Option<(usize, &VariantStream)> = None;
    let mut tied = false;
    for (idx, variant) in master.variants.iter().enumerate() {
        if variant.is_i_frame {
            continue;
        }
        let Some(resolution) = variant.resolution else {
            // A declared audio-only stream is not comparable to video. Otherwise a
            // missing resolution could hide the best variant.
            if variant
                .codecs
                .as_deref()
                .is_some_and(|codecs| codecs.split(',').all(is_audio_codec))
            {
                continue;
            }
            return Err("resolution_unverified");
        };
        if resolution.width == 0
            || resolution.height == 0
            || variant.bandwidth == 0
            || variant.uri.is_empty()
            || variant
                .frame_rate
                .is_some_and(|fps| !fps.is_finite() || fps <= 0.)
        {
            return Err("malformed_manifest");
        }
        if variant
            .hdcp_level
            .as_ref()
            .is_some_and(|level| !matches!(level, m3u8_rs::HDCPLevel::None))
        {
            return Err("protected_or_keyed_manifest");
        }
        if variant.video.is_some() {
            return Err("alternate_video_choice_required");
        }
        match best.map(|(_, old)| visual_quality(variant, old)) {
            None | Some(Ordering::Greater) => {
                best = Some((idx, variant));
                tied = false;
            }
            Some(Ordering::Equal) => {
                tied = true;
            }
            Some(Ordering::Less) => {}
        }
    }
    let (variant, winner) = best.ok_or("no_video_variant")?;
    // Do not make a quality claim from bitrate alone across different encoders,
    // audio groups, or HDR/SDR. Return a choice when the evidence cannot rank.
    if tied {
        return Err("video_choice_required");
    }
    if master.variants.iter().any(|v| {
        !v.is_i_frame
            && v.uri != winner.uri
            && v.resolution == winner.resolution
            && (v.frame_rate.is_none() || winner.frame_rate.is_none())
    }) {
        return Err("frame_rate_unverified");
    }
    let range = |v: &VariantStream| {
        v.other_attributes
            .as_ref()
            .and_then(|attrs| attrs.get("VIDEO-RANGE"))
            .map(|v| format!("{v:?}"))
    };
    let winning_range = range(winner);
    if master.variants.iter().any(|v| {
        !v.is_i_frame
            && v.resolution == winner.resolution
            && v.uri != winner.uri
            && range(v) != winning_range
    }) {
        return Err("color_range_choice_required");
    }
    let audio = match winner.audio.as_deref() {
        None if winner
            .codecs
            .as_deref()
            .is_some_and(|c| c.split(',').any(is_audio_codec)) =>
        {
            Audio::InBand
        }
        None => Audio::Unverified,
        Some(group) => {
            let mut options = master.alternatives.iter().enumerate().filter(|(_, m)| {
                m.media_type == AlternativeMediaType::Audio && m.group_id == group
            });
            let first = options.next().ok_or("audio_group_missing")?;
            let mut preferred = first.1.default.then_some(first);
            let mut multiple = false;
            for option in options {
                multiple = true;
                if option.1.default && preferred.replace(option).is_some() {
                    return Err("multiple_default_audio_tracks");
                }
            }
            match preferred.or((!multiple).then_some(first)) {
                Some((i, m)) if m.uri.is_some() => Audio::Separate(i),
                Some(_) => Audio::InBand,
                None => Audio::ChoiceRequired,
            }
        }
    };
    let r = winner.resolution.expect("validated resolution");
    Ok(Plan {
        variant,
        width: r.width,
        height: r.height,
        fps: winner.frame_rate.unwrap_or(0.),
        audio,
    })
}

fn is_audio_codec(raw: &str) -> bool {
    let kind = raw.trim().split('.').next().unwrap_or("");
    matches!(
        kind,
        "mp4a" | "opus" | "flac" | "ac-3" | "ec-3" | "ac-4" | "alac" | "mp3"
    )
}

fn main() -> ExitCode {
    if std::env::args_os().len() != 1 {
        eprintln!("Usage: supply a local HLS master playlist on stdin (no URLs or credentials).");
        return ExitCode::from(2);
    }
    let mut bytes = Vec::new();
    let status = io::stdin()
        .take((MAX_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "unable_to_read_manifest")
        .and_then(|_| plan(&bytes));
    match status {
        Ok(p) => {
            let (kind, idx) = match p.audio {
                Audio::InBand => ("in_band", "null".to_owned()),
                Audio::Unverified => ("unverified", "null".to_owned()),
                Audio::Separate(i) => ("separate", i.to_string()),
                Audio::ChoiceRequired => ("choice_required", "null".to_owned()),
            };
            let fps = if p.fps == 0. {
                "null".to_owned()
            } else {
                p.fps.to_string()
            };
            println!(
                "{{\"schema\":1,\"kind\":\"hls_plan\",\"variant_index\":{},\"width\":{},\"height\":{},\"fps\":{},\"audio\":\"{}\",\"audio_index\":{}}}",
                p.variant, p.width, p.height, fps, kind, idx
            );
            ExitCode::SUCCESS
        }
        Err(code) => {
            println!("{{\"schema\":1,\"kind\":\"unavailable\",\"reason\":\"{code}\"}}");
            ExitCode::from(1)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn pick(text: &str) -> Result<Plan, &'static str> {
        plan(format!("#EXTM3U\n{text}\n").as_bytes())
    }
    const LOW: &str = "#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=320x180,FRAME-RATE=30.000,CODECS=\"avc1.42e01e,mp4a.40.2\"\npreview.m3u8";
    const BEST: &str = "#EXT-X-STREAM-INF:BANDWIDTH=1700000,RESOLUTION=1280x720,FRAME-RATE=120.000,CODECS=\"avc1.42e01e,mp4a.40.2\"\nbest.m3u8?token=secret-like";
    #[test]
    fn ranks_by_evidence_not_peak_bitrate() {
        let p = pick(&format!("{LOW}\n{BEST}")).unwrap();
        assert_eq!(
            (p.variant, p.width, p.height, p.fps, p.audio),
            (1, 1280, 720, 120., Audio::InBand)
        );
        let slower = BEST
            .replace("120.000", "59.940")
            .replace("best.m3u8", "slow.m3u8");
        assert_eq!(pick(&format!("{slower}\n{BEST}")).unwrap().variant, 1);
    }
    #[test]
    fn missing_audio_and_missing_dimensions_are_not_silently_assumed() {
        let mixed = "#EXT-X-STREAM-INF:BANDWIDTH=3100000\nunknown.m3u8";
        assert_eq!(
            pick(&format!("{LOW}\n{mixed}")),
            Err("resolution_unverified")
        );
        assert_eq!(
            pick(&BEST.replace(",mp4a.40.2", "")).unwrap().audio,
            Audio::Unverified
        );
        assert_eq!(
            pick(&format!("{BEST}\n{}", BEST.replace("1700000", "2100000"))),
            Err("video_choice_required")
        );
    }
    #[test]
    fn prefers_only_the_default_audio_from_the_matching_group() {
        let audio = "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"main\",NAME=\"English\",DEFAULT=YES,URI=\"en.m3u8\"\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"main\",NAME=\"Japanese\",DEFAULT=NO,URI=\"ja.m3u8\"";
        let track = BEST.replace("RESOLUTION=", "AUDIO=\"main\",RESOLUTION=");
        assert_eq!(
            pick(&format!("{audio}\n{track}")).unwrap().audio,
            Audio::Separate(0)
        );
        assert_eq!(
            pick(&format!("{}\n{track}", audio.replace("YES", "NO")))
                .unwrap()
                .audio,
            Audio::ChoiceRequired
        );
        assert_eq!(pick(&track), Err("audio_group_missing"));
    }
    #[test]
    fn different_color_range_is_not_traded_for_motion_automatically() {
        let hdr = BEST
            .replace("120.000", "60.000,VIDEO-RANGE=PQ")
            .replace("best.m3u8", "hdr.m3u8");
        assert_eq!(
            pick(&format!("{hdr}\n{BEST}")),
            Err("color_range_choice_required")
        );
    }

    #[test]
    fn refuses_unknown_or_protected_streams_without_echoing_inputs() {
        let keyed = "#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,URI=\"https://example.test/key\"";
        assert_eq!(
            pick(&format!("{keyed}\n{BEST}")),
            Err("protected_or_keyed_manifest")
        );
        assert_eq!(
            pick("#EXTINF:2,\nvideo.ts"),
            Err("master_playlist_required")
        );
        assert_eq!(plan(&vec![0; MAX_BYTES + 1]), Err("manifest_too_large"));
        assert_eq!(
            pick(&format!("{BEST}\n#EXT-X-STREAM-INF:BANDWIDTH=100")),
            Err("malformed_manifest")
        );
    }
}
