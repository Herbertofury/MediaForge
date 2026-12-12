mod dash;
#[cfg(feature = "fetch")]
mod fetch;
#[cfg(feature = "fetch")]
mod iso_fragments;
mod transport;

use m3u8_rs::{AlternativeMediaType, VariantStream, parse_master_playlist, parse_media_playlist};
use std::{
    cmp::Ordering,
    io::{self, Read},
    path::PathBuf,
    process::ExitCode,
};

const MAX_BYTES: usize = 512 * 1024;

#[derive(Clone, Copy, Debug, PartialEq)]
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
    #[cfg(feature = "fetch")]
    uri: String,
    #[cfg(feature = "fetch")]
    audio_uri: Option<String>,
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

fn clear_playlist_text(bytes: &[u8]) -> Result<&str, &'static str> {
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
    Ok(text)
}

#[derive(Debug, PartialEq, Eq)]
struct MediaReceipt {
    segments: usize,
    sequence: u64,
    duration_ms: u64,
    segment_names: Vec<String>,
    init_uri: Option<String>,
    #[cfg(feature = "fetch")]
    segment_durations_ms: Vec<u64>,
}

fn inspect_media(bytes: &[u8]) -> Result<MediaReceipt, &'static str> {
    let text = clear_playlist_text(bytes)?;
    let mut declared = 0;
    let mut ended = false;
    let mut waiting_for_uri = false;
    let mut init_maps = 0;
    for line in text
        .lines()
        .map(str::trim)
        .skip(1)
        .filter(|line| !line.is_empty())
    {
        if ended {
            return Err("content_after_endlist");
        }
        match line.split(':').next().unwrap_or("") {
            "#EXT-X-ENDLIST" if line == "#EXT-X-ENDLIST" && !waiting_for_uri => ended = true,
            "#EXTINF" if !waiting_for_uri && line.starts_with("#EXTINF:") => waiting_for_uri = true,
            "#EXT-X-MAP" if declared == 0 && !waiting_for_uri && init_maps == 0 => init_maps += 1,
            "#EXT-X-VERSION"
            | "#EXT-X-TARGETDURATION"
            | "#EXT-X-MEDIA-SEQUENCE"
            | "#EXT-X-PLAYLIST-TYPE"
            | "#EXT-X-INDEPENDENT-SEGMENTS"
            | "#EXT-X-PROGRAM-DATE-TIME" => {}
            tag if tag.starts_with("#EXT") => return Err("unsupported_media_playlist_tag"),
            tag if tag.starts_with('#') => {}
            _ if waiting_for_uri => {
                declared += 1;
                waiting_for_uri = false;
            }
            _ => return Err("malformed_manifest"),
        }
    }
    if !ended || waiting_for_uri {
        return Err("incomplete_or_live_media_playlist");
    }
    let (rest, media) = parse_media_playlist(bytes).map_err(|_| "malformed_manifest")?;
    if !rest.iter().all(u8::is_ascii_whitespace)
        || !media.end_list
        || media.target_duration == 0
        || declared == 0
        || media.segments.len() != declared
        || media
            .media_sequence
            .checked_add((declared - 1) as u64)
            .is_none()
    {
        return Err("malformed_manifest");
    }
    let mut init_uri = None;
    for segment in &media.segments {
        if let Some(map) = &segment.map {
            if map.byte_range.is_some()
                || map.uri.is_empty()
                || init_uri.as_ref().is_some_and(|uri| uri != &map.uri)
            {
                return Err("unsupported_initialization_map");
            }
            init_uri = Some(map.uri.clone());
        }
    }
    if init_uri.is_some() != (init_maps == 1) || (init_maps == 1 && media.segments[0].map.is_none())
    {
        return Err("unsupported_initialization_map");
    }
    let mut duration_ms = 0u64;
    #[cfg(feature = "fetch")]
    let mut segment_durations_ms = Vec::with_capacity(declared);
    for segment in &media.segments {
        let duration = f64::from(segment.duration) * 1000.0;
        if !duration.is_finite()
            || duration < 0.5
            || duration >= u64::MAX as f64
            || segment.uri.is_empty()
        {
            return Err("invalid_segment");
        }
        #[cfg(feature = "fetch")]
        segment_durations_ms.push(duration.round() as u64);
        duration_ms = duration_ms
            .checked_add(duration.round() as u64)
            .ok_or("invalid_segment")?;
    }
    Ok(MediaReceipt {
        segments: declared,
        sequence: media.media_sequence,
        duration_ms,
        init_uri,
        #[cfg(feature = "fetch")]
        segment_durations_ms,
        segment_names: media.segments.into_iter().map(|s| s.uri).collect(),
    })
}

fn plan(bytes: &[u8]) -> Result<Plan, &'static str> {
    let text = clear_playlist_text(bytes)?;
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
        #[cfg(feature = "fetch")]
        uri: winner.uri.clone(),
        #[cfg(feature = "fetch")]
        audio_uri: match audio {
            Audio::Separate(index) => master.alternatives[index].uri.clone(),
            _ => None,
        },
    })
}

fn is_audio_codec(raw: &str) -> bool {
    let kind = raw.trim().split('.').next().unwrap_or("");
    matches!(
        kind,
        "mp4a" | "opus" | "flac" | "ac-3" | "ec-3" | "ac-4" | "alac" | "mp3"
    )
}

fn command_options() -> impl Iterator<Item = &'static (&'static str, &'static str)> {
    [
        ("help", ""),
        ("version", ""),
        ("capabilities", ""),
        ("inspect-media", "< MEDIA.m3u8"),
        ("inspect-dash", "< MANIFEST.mpd"),
        ("assemble-ts", "DIRECTORY OUTPUT.ts < MEDIA.m3u8"),
    ]
    .iter()
    .chain(
        [
            ("fetch-clear-ts", "OUTPUT.ts < AUTHORIZED_URL"),
            ("fetch-clear-fmp4", "OUTPUT.mp4 < AUTHORIZED_URL"),
            (
                "fetch-clear-mp4",
                "ABSOLUTE_FFMPEG OUTPUT.mp4 < AUTHORIZED_URL",
            ),
            (
                "fetch-clear-fmp4-mp4",
                "ABSOLUTE_FFMPEG OUTPUT.mp4 < AUTHORIZED_URL",
            ),
            (
                "fetch-clear-dash",
                "ABSOLUTE_FFMPEG OUTPUT.mp4 < AUTHORIZED_URL",
            ),
        ]
        .iter()
        .filter(|_| cfg!(feature = "fetch")),
    )
}

fn help_text() -> String {
    use std::fmt::Write;
    let mut help = String::from(
        "Usage: mediaforge-hls-plan [OPTION] [ARGUMENTS]\n\n\
         Without an option, read a local HLS master playlist and print its selected rendition.\n\n\
         Options:\n",
    );
    for (name, args) in command_options() {
        let _ = writeln!(help, "  --{name} {args}");
    }
    if cfg!(feature = "fetch") {
        help.push_str(
            "\nFetch modes read one authorized clear playlist URL from stdin and do not use browser credentials.\n\
             Modes requiring FFmpeg copy verified local tracks without re-encoding.\n",
        );
    } else {
        help.push_str("\nThis build has no network acquisition support.\n");
    }
    help
}

fn capability_report() -> String {
    let commands = command_options()
        .map(|(name, _)| format!("\"{name}\""))
        .collect::<Vec<_>>()
        .join(",");
    format!(
        "{{\"schema\":1,\"kind\":\"capabilities\",\"version\":\"{}\",\"fetch\":{},\"commands\":[{commands}]}}",
        env!("CARGO_PKG_VERSION"),
        cfg!(feature = "fetch")
    )
}

fn main() -> ExitCode {
    let mut args = std::env::args_os().skip(1);
    enum Mode {
        Plan,
        Inspect,
        DashInspect,
        #[cfg(feature = "fetch")]
        DashFetch(PathBuf, PathBuf),
        Assemble(PathBuf, PathBuf),
        #[cfg(feature = "fetch")]
        Download(PathBuf),
        #[cfg(feature = "fetch")]
        Mux(PathBuf, PathBuf),
        #[cfg(feature = "fetch")]
        MuxFragmented(PathBuf, PathBuf),
        #[cfg(feature = "fetch")]
        Fragmented(PathBuf),
    }
    let mode = match (args.next(), args.next(), args.next(), args.next()) {
        (None, None, None, None) => Mode::Plan,
        (Some(flag), None, None, None) if flag == "--help" || flag == "-h" => {
            print!("{}", help_text());
            return ExitCode::SUCCESS;
        }
        (Some(flag), None, None, None) if flag == "--version" || flag == "-V" => {
            println!("mediaforge-hls-plan {}", env!("CARGO_PKG_VERSION"));
            return ExitCode::SUCCESS;
        }
        (Some(flag), None, None, None) if flag == "--capabilities" => {
            println!("{}", capability_report());
            return ExitCode::SUCCESS;
        }
        (Some(flag), None, None, None) if flag == "--inspect-dash" => Mode::DashInspect,
        #[cfg(feature = "fetch")]
        (Some(flag), Some(tool), Some(output), None) if flag == "--fetch-clear-dash" => {
            Mode::DashFetch(tool.into(), output.into())
        }
        #[cfg(feature = "fetch")]
        (Some(flag), Some(output), None, None) if flag == "--fetch-clear-fmp4" => {
            Mode::Fragmented(output.into())
        }

        #[cfg(feature = "fetch")]
        (Some(flag), Some(tool), Some(output), None) if flag == "--fetch-clear-fmp4-mp4" => {
            Mode::MuxFragmented(tool.into(), output.into())
        }
        #[cfg(feature = "fetch")]
        (Some(flag), Some(tool), Some(output), None) if flag == "--fetch-clear-mp4" => {
            Mode::Mux(tool.into(), output.into())
        }
        #[cfg(feature = "fetch")]
        (Some(flag), Some(output), None, None) if flag == "--fetch-clear-ts" => {
            Mode::Download(output.into())
        }
        (Some(flag), None, None, None) if flag == "--inspect-media" => Mode::Inspect,
        (Some(flag), Some(root), Some(output), None) if flag == "--assemble-ts" => {
            Mode::Assemble(root.into(), output.into())
        }
        _ => {
            eprint!("{}", help_text());
            return ExitCode::from(2);
        }
    };
    let mut bytes = Vec::new();
    if io::stdin()
        .take((MAX_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .is_err()
    {
        return unavailable("unable_to_read_manifest");
    }
    #[cfg(feature = "fetch")]
    match &mode {
        Mode::DashFetch(tool, output) => {
            return report_download(
                fetch::download_dash(&bytes, tool, output),
                "downloaded_dash",
            );
        }
        Mode::Download(output) => {
            return report_download(fetch::download(&bytes, output), "downloaded_ts");
        }
        Mode::Fragmented(output) => {
            return report_download(
                fetch::download_fragmented(&bytes, output),
                "downloaded_fmp4",
            );
        }
        Mode::MuxFragmented(tool, output) => {
            return report_download(
                fetch::download_split_fmp4(&bytes, tool, output),
                "downloaded_split_fmp4",
            );
        }
        Mode::Mux(tool, output) => {
            return report_download(fetch::download_mp4(&bytes, tool, output), "downloaded_mp4");
        }
        _ => {}
    }
    if matches!(mode, Mode::DashInspect) {
        return match dash::plan(&bytes) {
            Ok(plan) => {
                let (w, h, fps) = plan.visual();
                println!(
                    "{{\"schema\":1,\"kind\":\"dash_plan\",\"width\":{w},\"height\":{h},\"fps\":{fps},\"duration_ms\":{},\"video_segments\":{},\"audio_segments\":{}}}",
                    plan.duration_ms(),
                    plan.video.media.len(),
                    plan.audio.media.len()
                );
                ExitCode::SUCCESS
            }
            Err(code) => unavailable(code),
        };
    }
    if let Mode::Assemble(root, output) = mode {
        return match inspect_media(&bytes).and_then(|receipt| {
            if receipt.init_uri.is_some() {
                return Err("mpegts_playlist_required");
            }
            transport::assemble(&receipt.segment_names, &root, &output)
                .map(|length| (receipt.segments, length))
        }) {
            Ok((segments, length)) => {
                println!(
                    "{{\"schema\":1,\"kind\":\"assembled_ts\",\"segments\":{segments},\"bytes\":{length}}}"
                );
                ExitCode::SUCCESS
            }
            Err(code) => unavailable(code),
        };
    }
    if matches!(mode, Mode::Inspect) {
        return match inspect_media(&bytes) {
            Ok(m) => {
                println!(
                    "{{\"schema\":1,\"kind\":\"media_playlist\",\"segments\":{},\"media_sequence\":{},\"declared_duration_ms\":{}}}",
                    m.segments, m.sequence, m.duration_ms
                );
                ExitCode::SUCCESS
            }
            Err(code) => unavailable(code),
        };
    }
    let status = plan(&bytes);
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
        Err(code) => unavailable(code),
    }
}

#[cfg(feature = "fetch")]
fn report_download(result: Result<fetch::Saved, &'static str>, kind: &str) -> ExitCode {
    match result {
        Ok(saved) => {
            let fps = if saved.fps == 0. {
                "null".to_owned()
            } else {
                saved.fps.to_string()
            };
            println!(
                "{{\"schema\":1,\"kind\":\"{kind}\",\"width\":{},\"height\":{},\"fps\":{},\"segments\":{},\"bytes\":{}}}",
                saved.width, saved.height, fps, saved.segments, saved.bytes
            );
            ExitCode::SUCCESS
        }
        Err(code) => unavailable(code),
    }
}

fn unavailable(code: &str) -> ExitCode {
    println!("{{\"schema\":1,\"kind\":\"unavailable\",\"reason\":\"{code}\"}}");
    ExitCode::from(1)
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
    fn inspects_only_complete_simple_clear_child_playlists() {
        let clean = "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:5\n#EXTINF:1.5,\none.ts\n#EXTINF:2,\ntwo.ts\n#EXT-X-ENDLIST\n";
        assert_eq!(
            inspect_media(clean.as_bytes()),
            Ok(MediaReceipt {
                segments: 2,
                sequence: 5,
                duration_ms: 3500,
                init_uri: None,
                segment_names: vec!["one.ts".to_owned(), "two.ts".to_owned()],
                #[cfg(feature = "fetch")]
                segment_durations_ms: vec![1500, 2000],
            })
        );
        assert_eq!(
            inspect_media(clean.replace("#EXT-X-ENDLIST", "").as_bytes()),
            Err("incomplete_or_live_media_playlist")
        );
        assert_eq!(
            inspect_media(
                clean
                    .replace(
                        "#EXTINF:2,",
                        "#EXT-X-KEY:METHOD=AES-128,URI=\"local.key\"\n#EXTINF:2,"
                    )
                    .as_bytes()
            ),
            Err("protected_or_keyed_manifest")
        );
        assert_eq!(
            inspect_media(clean.replace("two.ts", "#EXT-X-GAP\ntwo.ts").as_bytes()),
            Err("unsupported_media_playlist_tag")
        );
        assert_eq!(
            inspect_media(format!("{clean}three.ts\n").as_bytes()),
            Err("content_after_endlist")
        );
    }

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
