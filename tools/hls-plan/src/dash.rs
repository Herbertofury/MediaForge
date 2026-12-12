use roxmltree::{Document, Node, ParsingOptions};
use std::collections::HashSet;
#[cfg(feature = "fetch")]
use std::fmt::Write;

const NS: &str = "urn:mpeg:dash:schema:mpd:2011";
const MAX_PARTS: usize = 1024;
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Debug)]
#[cfg_attr(not(feature = "fetch"), allow(dead_code))]
pub(super) struct Track {
    pub init: String,
    pub media: Vec<String>,
    shape: (u64, u64),
    rate: (u64, u64),
    codec: String,
    bandwidth: u64,
    sampling: u64,
    scale: u64,
    layout: Vec<(u64, u64, u64)>,
}

#[derive(Debug)]
pub(super) struct Plan {
    pub video: Track,
    pub audio: Track,
    ms: u64,
}

impl Plan {
    pub fn visual(&self) -> (u64, u64, f64) {
        (
            self.video.shape.0,
            self.video.shape.1,
            self.video.rate.0 as f64 / self.video.rate.1 as f64,
        )
    }

    #[cfg(feature = "fetch")]
    pub fn local_manifest(&self) -> String {
        let mut xml = format!(
            "<MPD xmlns=\"{NS}\" profiles=\"urn:mpeg:dash:profile:isoff-live:2011\" type=\"static\" mediaPresentationDuration=\"PT{}.{:03}S\" minBufferTime=\"PT2S\"><Period id=\"0\" start=\"PT0S\">",
            self.ms / 1000,
            self.ms % 1000,
        );
        for (kind, track) in [("video", &self.video), ("audio", &self.audio)] {
            let (w, h) = track.shape;
            let (n, d) = track.rate;
            let header = if kind == "video" {
                format!("width=\"{w}\" height=\"{h}\" frameRate=\"{n}/{d}\"")
            } else {
                format!("audioSamplingRate=\"{}\"", track.sampling)
            };
            // All strings below are fixed literals or grammar-checked tokens.
            write!(xml, "<AdaptationSet contentType=\"{kind}\"><Representation id=\"{kind}\" mimeType=\"{kind}/mp4\" codecs=\"{}\" bandwidth=\"{}\" {header}><SegmentTemplate initialization=\"{kind}-init.m4s\" media=\"{kind}-$Number$.m4s\" timescale=\"{}\" startNumber=\"1\"><SegmentTimeline>",
                track.codec, track.bandwidth, track.scale).unwrap();
            for &(t, d, r) in &track.layout {
                write!(xml, "<S t=\"{t}\" d=\"{d}\" r=\"{r}\"/>").unwrap();
            }
            xml.push_str("</SegmentTimeline></SegmentTemplate></Representation></AdaptationSet>");
        }
        xml.push_str("</Period></MPD>");
        xml
    }

    pub fn duration_ms(&self) -> u64 {
        self.ms
    }
}

fn named<'a, 'input>(
    node: Node<'a, 'input>,
    name: &'static str,
) -> impl Iterator<Item = Node<'a, 'input>> {
    node.children()
        .filter(move |child| child.has_tag_name((NS, name)))
}

fn one<'a, 'input>(node: Node<'a, 'input>, name: &'static str) -> Result<Node<'a, 'input>> {
    let mut list = named(node, name);
    let child = list.next().ok_or("unsupported_dash_structure")?;
    if list.next().is_some() {
        return Err("unsupported_dash_structure");
    }
    Ok(child)
}

fn number(value: Option<&str>, min: u64, max: u64) -> Result<u64> {
    value
        .and_then(|s| s.parse::<u64>().ok())
        .filter(|v| (min..=max).contains(v))
        .ok_or("invalid_dash_number")
}

fn ms(value: &str) -> Result<u64> {
    let seconds = value
        .strip_prefix("PT")
        .and_then(|s| s.strip_suffix('S'))
        .ok_or("unsupported_dash_duration")?;
    let (whole, frac) = seconds.split_once('.').unwrap_or((seconds, ""));
    if frac.len() > 3 {
        return Err("unsupported_dash_duration");
    }
    let fraction = if frac.is_empty() {
        0
    } else {
        number(Some(frac), 0, 999)? * 10u64.pow(3 - frac.len() as u32)
    };
    Ok(number(Some(whole), 0, 3600)? * 1000 + fraction)
}

fn path(template: &str, id: &str, media_index: Option<(u64, u64)>) -> Result<String> {
    let mut out = template.replace("$RepresentationID$", id);
    if let Some((n, t)) = media_index {
        let matches = ["$Number$", "$Number%05d$", "$Time$"]
            .into_iter()
            .flat_map(|token| out.matches(token));
        let mut matches = matches;
        let token = matches.next().ok_or("unsupported_dash_template")?;
        if matches.next().is_some() {
            return Err("unsupported_dash_template");
        }
        let value = match token {
            "$Number$" => n.to_string(),
            "$Number%05d$" => format!("{n:05}"),
            "$Time$" => t.to_string(),
            _ => unreachable!(),
        };
        out = out.replace(token, &value);
    }
    if out.len() > 256
        || (!out.ends_with(".m4s") && !out.ends_with(".mp4"))
        || out.split('/').any(|part| {
            part.is_empty()
                || part.starts_with('.')
                || !part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
        })
    {
        return Err("unsupported_dash_segment_path");
    }
    Ok(out)
}

fn read_track(
    node: Node<'_, '_>,
    template: Node<'_, '_>,
    id: &str,
    is_video: bool,
    duration: u64,
) -> Result<Track> {
    let expected = if is_video { "video/mp4" } else { "audio/mp4" };
    if node.attribute("mimeType") != Some(expected) {
        return Err("unsupported_dash_codec");
    }
    let codec = node.attribute("codecs").ok_or("unsupported_dash_codec")?;
    if !(if is_video {
        codec
            .strip_prefix("avc1.")
            .or_else(|| codec.strip_prefix("avc3."))
            .is_some_and(|s| s.len() == 6 && s.bytes().all(|b| b.is_ascii_hexdigit()))
    } else {
        codec == "mp4a.40.2"
    }) {
        return Err("unsupported_dash_codec");
    }
    let mut shape = (0, 0);
    let mut rate = (0, 1);
    let mut sampling = 0;
    if is_video {
        if node.attribute("sar").is_some_and(|sar| sar != "1:1") {
            return Err("unsupported_dash_aspect");
        }
        shape = (
            number(node.attribute("width"), 1, 16384)?,
            number(node.attribute("height"), 1, 16384)?,
        );
        let raw = node
            .attribute("frameRate")
            .ok_or("missing_dash_frame_rate")?;
        let (n, d) = raw.split_once('/').unwrap_or((raw, "1"));
        rate = (
            number(Some(n), 1, 1_000_000)?,
            number(Some(d), 1, 1_000_000)?,
        );
        if rate.0 > 480 * rate.1 {
            return Err("invalid_dash_frame_rate");
        }
    } else {
        sampling = number(node.attribute("audioSamplingRate"), 8000, 192000)?;
    }
    let bandwidth = number(node.attribute("bandwidth"), 1, 10_000_000_000)?;
    let scale = number(
        template.attribute("timescale").or(Some("1")),
        1,
        1_000_000_000,
    )?;
    let mut n = number(
        template.attribute("startNumber").or(Some("1")),
        1,
        1_000_000_000,
    )?;
    let init = path(
        template
            .attribute("initialization")
            .ok_or("missing_dash_init")?,
        id,
        None,
    )?;
    let pattern = template.attribute("media").ok_or("missing_dash_media")?;
    let mut media = vec![];
    let mut layout = vec![];
    let mut t = 0u64;
    for segment in named(one(template, "SegmentTimeline")?, "S") {
        if let Some(next) = segment.attribute("t")
            && number(Some(next), 0, 4_000_000_000_000)? != t
        {
            return Err("non_contiguous_dash_timing");
        }
        let span = number(segment.attribute("d"), 1, 1_000_000_000_000)?;
        let repeat = number(
            segment.attribute("r").or(Some("0")),
            0,
            MAX_PARTS as u64 - 1,
        )?;
        if media.len() + repeat as usize + 1 > MAX_PARTS {
            return Err("dash_segment_limit");
        }
        layout.push((t, span, repeat));
        for _ in 0..=repeat {
            media.push(path(pattern, id, Some((n, t)))?);
            n += 1;
            t += span;
        }
    }
    let micros = t as u128 * 1_000_000 / scale as u128;
    let error = micros.abs_diff(duration as u128 * 1000);
    if media.is_empty() || error > if is_video { 10_000 } else { 100_000 } {
        return Err("incomplete_dash_timeline");
    }
    Ok(Track {
        init,
        media,
        shape,
        rate,
        codec: codec.to_owned(),
        bandwidth,
        sampling,
        scale,
        layout,
    })
}

fn safe_attr(tag: &str, ns: Option<&str>, name: &str) -> bool {
    if ns.is_some() {
        return (tag, ns, name)
            == (
                "MPD",
                Some("http://www.w3.org/2001/XMLSchema-instance"),
                "schemaLocation",
            );
    }
    match tag {
        "MPD" => matches!(
            name,
            "profiles"
                | "type"
                | "mediaPresentationDuration"
                | "maxSegmentDuration"
                | "minBufferTime"
        ),
        "Period" => matches!(name, "id" | "start" | "duration"),
        "AdaptationSet" => matches!(
            name,
            "id" | "contentType"
                | "startWithSAP"
                | "segmentAlignment"
                | "bitstreamSwitching"
                | "maxFrameRate"
                | "maxWidth"
                | "maxHeight"
                | "par"
        ),
        "Representation" => matches!(
            name,
            "id" | "mimeType"
                | "codecs"
                | "bandwidth"
                | "width"
                | "height"
                | "sar"
                | "frameRate"
                | "audioSamplingRate"
        ),
        "ServiceDescription" => name == "id",
        "AudioChannelConfiguration" => matches!(name, "schemeIdUri" | "value"),
        "SegmentTemplate" => matches!(
            name,
            "initialization" | "media" | "timescale" | "startNumber"
        ),
        "S" => matches!(name, "t" | "d" | "r"),
        _ => false,
    }
}

pub(super) fn plan(raw: &[u8]) -> Result<Plan> {
    let s = std::str::from_utf8(raw).map_err(|_| "invalid_dash_xml")?;
    if raw.len() > super::MAX_BYTES || s.contains("<!DOCTYPE") {
        return Err("invalid_dash_xml");
    }
    let doc = Document::parse_with_options(
        s,
        ParsingOptions {
            allow_dtd: false,
            nodes_limit: 12_000,
            entity_resolver: None,
        },
    )
    .map_err(|_| "invalid_dash_xml")?;
    let mpd = doc.root_element();
    if !mpd.has_tag_name((NS, "MPD")) || mpd.attribute("type") != Some("static") {
        return Err("static_dash_required");
    }
    // Fail closed on structure that can override origin, addressing, timing,
    // track selection or content protection anywhere in the document.
    for element in mpd.descendants().filter(Node::is_element) {
        let parent = element.parent_element().map(|n| n.tag_name().name());
        let name = element.tag_name().name();
        if !matches!(
            (parent, name),
            (None, "MPD")
                | (
                    Some("MPD"),
                    "Period" | "ProgramInformation" | "ServiceDescription"
                )
                | (Some("Period"), "AdaptationSet")
                | (Some("AdaptationSet"), "Representation" | "SegmentTemplate")
                | (
                    Some("Representation"),
                    "SegmentTemplate" | "AudioChannelConfiguration"
                )
                | (Some("SegmentTemplate"), "SegmentTimeline")
                | (Some("SegmentTimeline"), "S")
        ) || element.tag_name().namespace() != Some(NS)
            || element
                .attributes()
                .any(|a| !safe_attr(name, a.namespace(), a.name()))
        {
            return Err("unsupported_dash_structure");
        }
    }
    if mpd.attribute("profiles") != Some("urn:mpeg:dash:profile:isoff-live:2011") {
        return Err("unsupported_dash_profile");
    }
    let duration = ms(mpd
        .attribute("mediaPresentationDuration")
        .ok_or("missing_dash_duration")?)?;
    if duration == 0 {
        return Err("unsupported_dash_duration");
    }
    let period = one(mpd, "Period")?;
    if ms(period.attribute("start").unwrap_or("PT0S"))? != 0
        || period
            .attribute("duration")
            .map(ms)
            .transpose()?
            .is_some_and(|d| d != duration)
    {
        return Err("unsupported_dash_period");
    }
    let mut video: Option<Track> = None;
    let mut audio = None;
    let mut ids = HashSet::new();
    let mut assets = HashSet::new();
    for set in named(period, "AdaptationSet") {
        let is_video = match set.attribute("contentType") {
            Some("video") => true,
            Some("audio") => false,
            _ => return Err("unsupported_dash_track"),
        };
        let mut shared_templates = named(set, "SegmentTemplate");
        let shared = shared_templates.next();
        if shared_templates.next().is_some() {
            return Err("unsupported_dash_structure");
        }
        let mut reps = named(set, "Representation").peekable();
        if reps.peek().is_none() {
            return Err("missing_dash_representation");
        }
        for rep in reps {
            let id = rep
                .attribute("id")
                .filter(|s| {
                    !s.is_empty()
                        && s.len() <= 32
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
                })
                .ok_or("invalid_dash_representation")?;
            if ids.len() >= 24 || !ids.insert(id) {
                return Err("invalid_dash_representation");
            }
            let template = if let Some(template) = shared {
                // A complete shared template has no local override. Do not
                // guess at layered attributes or timeline inheritance.
                if named(rep, "SegmentTemplate").next().is_some() {
                    return Err("unsupported_dash_template_inheritance");
                }
                template
            } else {
                one(rep, "SegmentTemplate")?
            };
            let track = read_track(rep, template, id, is_video, duration)?;
            for asset in std::iter::once(&track.init).chain(&track.media) {
                if !assets.insert(asset.clone()) {
                    return Err("duplicate_dash_resource");
                }
            }
            if is_video {
                let quality = |t: &Track| {
                    (
                        t.shape.0 * t.shape.1,
                        t.rate.0 as f64 / t.rate.1 as f64,
                        t.bandwidth,
                    )
                };
                if video
                    .as_ref()
                    .is_none_or(|old| quality(&track) > quality(old))
                {
                    video = Some(track);
                }
            } else if audio.replace(track).is_some() {
                return Err("ambiguous_dash_audio");
            }
        }
    }
    Ok(Plan {
        video: video.ok_or("missing_dash_video")?,
        audio: audio.ok_or("missing_dash_audio")?,
        ms: duration,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    const MPD: &str = r#"<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" profiles="urn:mpeg:dash:profile:isoff-live:2011" type="static" mediaPresentationDuration="PT2S">
    <Period><AdaptationSet contentType="video">
      <Representation id="hi" mimeType="video/mp4" codecs="avc1.64002a" bandwidth="10" width="1280" height="720" frameRate="120">
        <SegmentTemplate timescale="1000" startNumber="8" initialization="init-$RepresentationID$.mp4" media="v-$RepresentationID$-$Number%05d$.m4s">
          <SegmentTimeline><S d="1000" r="1"/></SegmentTimeline>
        </SegmentTemplate>
      </Representation>
      <Representation id="lo" mimeType="video/mp4" codecs="avc1.42c00d" bandwidth="999" width="320" height="180" frameRate="30">
        <SegmentTemplate timescale="1000" initialization="init-$RepresentationID$.mp4" media="v-$RepresentationID$-$Number$.m4s">
          <SegmentTimeline><S d="1000" r="1"/></SegmentTimeline>
        </SegmentTemplate>
      </Representation>
    </AdaptationSet><AdaptationSet contentType="audio">
      <Representation id="audio" mimeType="audio/mp4" codecs="mp4a.40.2" bandwidth="64" audioSamplingRate="48000">
        <SegmentTemplate timescale="1000" initialization="init-a.mp4" media="a-$Number$.m4s">
          <SegmentTimeline><S d="950"/><S d="1000"/><S d="75"/></SegmentTimeline>
        </SegmentTemplate>
      </Representation>
    </AdaptationSet></Period></MPD>"#;

    #[test]
    fn selects_more_detail_and_keeps_independent_audio_timing() {
        let p = plan(MPD.as_bytes()).unwrap();
        assert_eq!(p.visual(), (1280, 720, 120.));
        assert_eq!(p.video.media, ["v-hi-00008.m4s", "v-hi-00009.m4s"]);
        assert_eq!(p.audio.media, ["a-1.m4s", "a-2.m4s", "a-3.m4s"]);
        #[cfg(feature = "fetch")]
        {
            let local = p.local_manifest();
            assert!(!local.contains("v-hi") && !local.contains("init-a.mp4"));
            assert!(local.contains("t=\"1950\" d=\"75\""));
        }
    }

    #[test]
    fn resolves_time_addresses_in_each_tracks_raw_clock() {
        let time_mpd = MPD
            .replace("$Number%05d$", "$Time$")
            .replace("$Number$", "$Time$")
            .replace("d=\"1000\" r=\"1\"", "t=\"0\" d=\"1000\" r=\"1\"");
        let p = plan(time_mpd.as_bytes()).unwrap();
        assert_eq!(p.video.media, ["v-hi-0.m4s", "v-hi-1000.m4s"]);
        assert_eq!(p.audio.media, ["a-0.m4s", "a-950.m4s", "a-1950.m4s"]);
        for bad in [
            "$Time$-$Time$",
            "$Time$-$Number$",
            "$Time$-$Number%05d$",
            "$Time%09d$",
        ] {
            assert!(
                plan(time_mpd.replace("$Time$", bad).as_bytes()).is_err(),
                "{bad}"
            );
        }
    }

    #[test]
    fn complete_adaptation_template_is_shared_without_inherited_overrides() {
        let split_start = MPD.find("<SegmentTemplate").unwrap();
        let split_end = MPD[split_start..].find("</SegmentTemplate>").unwrap()
            + split_start
            + "</SegmentTemplate>".len();
        let shared = &MPD[split_start..split_end];
        let low_start = MPD[split_end..].find("<SegmentTemplate").unwrap() + split_end;
        let low_end = MPD[low_start..].find("</SegmentTemplate>").unwrap()
            + low_start
            + "</SegmentTemplate>".len();
        let inherited = format!(
            "{}{}{}",
            MPD[..split_start].replace(
                r#"<AdaptationSet contentType="video">"#,
                &format!(r#"<AdaptationSet contentType="video">{shared}"#),
            ),
            &MPD[split_end..low_start],
            &MPD[low_end..],
        );
        let result = plan(inherited.as_bytes()).unwrap();
        assert_eq!(result.video.init, "init-hi.mp4");
        assert_eq!(result.video.media, ["v-hi-00008.m4s", "v-hi-00009.m4s"]);
        assert_eq!(result.audio.media, ["a-1.m4s", "a-2.m4s", "a-3.m4s"]);
        for bad in [
            inherited.replacen(shared, &format!("{shared}{shared}"), 1),
            inherited.replacen(
                "</Representation>",
                &format!("{shared}</Representation>"),
                1,
            ),
            inherited.replacen(
                shared,
                &shared.replace("init-$RepresentationID$", "init"),
                1,
            ),
            inherited.replacen(
                shared,
                &shared.replace("init-$RepresentationID$", "https://else.invalid/init"),
                1,
            ),
        ] {
            assert!(plan(bad.as_bytes()).is_err());
        }
    }

    #[test]
    fn refuses_unverifiable_structure_and_paths_without_fallback() {
        for (from, to) in [
            ("type=\"static\"", "type=\"dynamic\""),
            ("<Period>", "<Period/><Period>"),
            ("<Period>", "<Period xml:base=\"https://example.com\">"),
            (
                "<Period>",
                "<Period><BaseURL>https://example.com/</BaseURL>",
            ),
            ("<Period>", "<Period><ContentProtection/>"),
            ("<MPD", "<!DOCTYPE MPD><MPD"),
            ("startNumber=\"8\"", "presentationTimeOffset=\"10\""),
            ("v-$RepresentationID$-$Number%05d$.m4s", "../v-$Number$.m4s"),
            (
                "v-$RepresentationID$-$Number%05d$.m4s",
                "//media.example/v-$Number$.m4s",
            ),
            ("d=\"1000\" r=\"1\"", "d=\"1000\" r=\"-1\""),
            ("d=\"1000\" r=\"1\"", "d=\"1000\" r=\"10000\""),
            ("d=\"1000\" r=\"1\"", "d=\"1000\""),
            ("d=\"75\"", "t=\"1951\" d=\"75\""),
            ("mp4a.40.2", "unsupported.audio"),
            ("id=\"lo\"", "id=\"hi\""),
        ] {
            assert!(
                plan(MPD.replace(from, to).as_bytes()).is_err(),
                "{from} -> {to}"
            );
        }
    }
}
