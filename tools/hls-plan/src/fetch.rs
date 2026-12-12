use super::{Audio, MAX_BYTES, inspect_media, iso_fragments, plan, transport};
use std::{
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use url::{Host, Url};

const MAX_SEGMENT: u64 = 64 * 1024 * 1024;
const MAX_TOTAL: u64 = 2 * 1024 * 1024 * 1024;
const MAX_SEGMENTS: usize = 2048;
const JOB_LIMIT: Duration = Duration::from_secs(180);

fn validate_url(url: &Url) -> Result<(), &'static str> {
    let loopback = match url.host() {
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        _ => false,
    };
    if (url.scheme() != "https" && !(url.scheme() == "http" && loopback))
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err("invalid_or_unauthorized_url");
    }
    Ok(())
}

fn child(parent: &Url, resource: &str) -> Result<Url, &'static str> {
    let url = parent.join(resource).map_err(|_| "invalid_child_url")?;
    validate_url(&url)?;
    if url.origin() != parent.origin() {
        return Err("cross_origin_child_not_authorized");
    }
    Ok(url)
}

fn open(
    agent: &ureq::Agent,
    url: &Url,
    timeout: Duration,
    limit: u64,
) -> Result<(ureq::Body, u64), &'static str> {
    let res = agent
        .get(url.as_str())
        .config()
        .timeout_global(Some(timeout))
        .build()
        .header("Accept-Encoding", "identity")
        .call()
        .map_err(|_| "transport_failed")?;
    match res.status().as_u16() {
        200 => {}
        401 | 403 => return Err("server_denied_access"),
        429 => return Err("server_rate_limited"),
        300..=399 => return Err("redirect_not_followed"),
        _ => return Err("unexpected_http_status"),
    }
    if res.headers().contains_key("transfer-encoding")
        || res
            .headers()
            .get("content-encoding")
            .is_some_and(|v| !v.as_bytes().eq_ignore_ascii_case(b"identity"))
        || res.headers().contains_key("content-range")
    {
        return Err("unverifiable_http_body");
    }
    let mut lengths = res.headers().get_all("content-length").iter();
    let len = lengths
        .next()
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|n| *n > 0 && *n <= limit)
        .ok_or("missing_or_out_of_bounds_content_length")?;
    if lengths.next().is_some() {
        return Err("unverifiable_http_body");
    }
    Ok((res.into_body(), len))
}

fn manifest(agent: &ureq::Agent, url: &Url) -> Result<Vec<u8>, &'static str> {
    let (mut response, len) = open(agent, url, Duration::from_secs(8), MAX_BYTES as u64)?;
    let mut bytes = Vec::with_capacity(len as usize);
    response
        .as_reader()
        .take(len + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "manifest_transfer_incomplete")?;
    if bytes.len() as u64 != len {
        return Err("manifest_transfer_incomplete");
    }
    Ok(bytes)
}

pub(super) struct Saved {
    pub width: u64,
    pub height: u64,
    pub fps: f64,
    pub bytes: u64,
    pub segments: usize,
}

pub(super) fn download(raw: &[u8], output: &Path) -> Result<Saved, &'static str> {
    download_track_job(raw, output, None, false)
}

pub(super) fn download_mp4(
    raw: &[u8],
    ffmpeg: &Path,
    output: &Path,
) -> Result<Saved, &'static str> {
    if !ffmpeg.is_absolute() || !ffmpeg.is_file() {
        return Err("explicit_ffmpeg_binary_required");
    }
    download_track_job(raw, output, Some(ffmpeg), false)
}

pub(super) fn download_fragmented(raw: &[u8], output: &Path) -> Result<Saved, &'static str> {
    download_track_job(raw, output, None, true)
}

fn download_track_job(
    raw: &[u8],
    output: &Path,
    mux: Option<&Path>,
    fragmented: bool,
) -> Result<Saved, &'static str> {
    let url = input_url(raw)?;
    let ext = if mux.is_some() || fragmented {
        "mp4"
    } else {
        "ts"
    };
    if output.extension().and_then(|s| s.to_str()) != Some(ext) {
        return Err("wrong_output_container");
    }
    if fs::symlink_metadata(output).is_ok() {
        return Err("output_already_exists");
    }
    let parent = output
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let parent = fs::canonicalize(parent).map_err(|_| "invalid_output_directory")?;
    let agent = direct_agent();
    let timer = Instant::now();
    let top = manifest(&agent, &url)?;
    let selection = plan(&top)?;
    let selected = child(&url, &selection.uri)?;
    let (video, mut sources) = segment_urls(&agent, &selected)?;
    let video_count = sources.len();
    match (fragmented, video.init_uri.as_deref()) {
        (true, Some(init)) => sources.insert(0, child(&selected, init)?),
        (false, None) => {}
        _ => return Err("unexpected_segment_container"),
    }
    match (mux, selection.audio) {
        (None, Audio::InBand) => {}
        (None, _) => return Err("in_band_audio_required"),
        (Some(_), Audio::Separate(_)) => {
            let audio = child(
                &url,
                selection
                    .audio_uri
                    .as_deref()
                    .ok_or("audio_group_missing")?,
            )?;
            let (companion, audio_sources) = segment_urls(&agent, &audio)?;
            if companion.init_uri.is_some() {
                return Err("unexpected_segment_container");
            }
            if !aligned(&video, &companion) {
                return Err("unaligned_audio_and_video_playlists");
            }
            sources.extend(audio_sources);
        }
        (Some(_), _) => return Err("unambiguous_separate_audio_required"),
    }
    if sources.len() > MAX_SEGMENTS {
        return Err("segment_limit_exceeded");
    }
    let root = parent.join(format!(".mediaforge-http-{}", std::process::id()));
    fs::create_dir(&root).map_err(|_| "unable_to_create_staging_directory")?;
    let mut stage = Staging {
        root,
        names: Vec::with_capacity(sources.len() + 3),
    };
    let fragment_name = "selected.mp4";
    let fragment_path = stage.root.join(fragment_name);
    let mut fragment = if fragmented {
        let file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(&fragment_path)
            .map_err(|_| "unable_to_create_staging_file")?;
        stage.names.push(fragment_name.to_owned());
        Some(file)
    } else {
        None
    };
    let mut total: u64 = 0;
    let mut sequence = None;
    for (i, source) in sources.iter().enumerate() {
        let left = JOB_LIMIT
            .checked_sub(timer.elapsed())
            .ok_or("job_deadline_exceeded")?;
        let (mut body, len) = open(
            &agent,
            source,
            left.min(Duration::from_secs(8)),
            (if fragmented && i == 0 {
                iso_fragments::MAX_META
            } else {
                MAX_SEGMENT
            })
            .min(MAX_TOTAL - total),
        )?;
        let mut reader = body.as_reader().take(len + 1);
        if let Some(file) = fragment.as_mut() {
            if io::copy(&mut reader, file).map_err(|_| "segment_transfer_incomplete")? != len {
                return Err("segment_transfer_incomplete");
            }
            // Parsed inside this response's byte range. A valid box header
            // cannot consume bytes belonging to a different response.
            iso_fragments::check_part(file, total, len, i == 0)?;
            if i != 0 {
                // The cursor is returned to the end of this response for the next write.
                iso_fragments::check_sequence(file, total, len, &mut sequence)?;
            }
        } else {
            let name = format!("segment-{i:05}.ts");
            let file_path = stage.root.join(&name);
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&file_path)
                .map_err(|_| "unable_to_create_segment_file")?;
            stage.names.push(name);
            if io::copy(&mut reader, &mut file).map_err(|_| "segment_transfer_incomplete")? != len {
                return Err("segment_transfer_incomplete");
            }
        }
        total += len;
    }
    if timer.elapsed() >= JOB_LIMIT {
        return Err("job_deadline_exceeded");
    }
    let bytes = if let Some(file) = fragment {
        file.sync_all().map_err(|_| "output_write_failed")?;
        drop(file);
        publish(&fragment_path, output)?;
        total
    } else if let Some(ffmpeg) = mux {
        let tracks = ["selected-video.ts", "selected-audio.ts", "selected.mp4"];
        let video = stage.root.join(tracks[0]);
        let audio = stage.root.join(tracks[1]);
        let container = stage.root.join(tracks[2]);
        transport::assemble(&stage.names[..video_count], &stage.root, &video)?;
        stage.names.push(tracks[0].to_owned());
        transport::assemble(
            &stage.names[video_count..sources.len()],
            &stage.root,
            &audio,
        )?;
        stage.names.push(tracks[1].to_owned());
        stage.names.push(tracks[2].to_owned());
        mux_tracks(ffmpeg, &video, &audio, &container, timer)?;
        let file = fs::OpenOptions::new()
            .write(true)
            .open(&container)
            .map_err(|_| "mux_output_missing")?;
        let bytes = file.metadata().map_err(|_| "mux_output_missing")?.len();
        if bytes == 0 || bytes > MAX_TOTAL {
            return Err("unverified_mux_size");
        }
        file.sync_all().map_err(|_| "output_write_failed")?;
        drop(file);
        publish(&container, output)?;
        bytes
    } else {
        transport::assemble(&stage.names, &stage.root, output)?
    };
    Ok(Saved {
        width: selection.width,
        height: selection.height,
        fps: selection.fps,
        bytes,
        segments: sources.len() - usize::from(fragmented),
    })
}

fn input_url(raw: &[u8]) -> Result<Url, &'static str> {
    let input = std::str::from_utf8(raw)
        .map_err(|_| "invalid_or_unauthorized_url")?
        .trim();
    if input.len() > 16 * 1024 || input.chars().any(char::is_control) {
        return Err("invalid_or_unauthorized_url");
    }
    let url = Url::parse(input).map_err(|_| "invalid_or_unauthorized_url")?;
    validate_url(&url)?;
    Ok(url)
}

fn direct_agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .max_redirects(0)
        .http_status_as_error(false)
        .proxy(None)
        .build()
        .into()
}

pub(super) fn download_split_fmp4(
    raw: &[u8],
    ffmpeg: &Path,
    output: &Path,
) -> Result<Saved, &'static str> {
    if !ffmpeg.is_absolute() || !ffmpeg.is_file() {
        return Err("explicit_ffmpeg_binary_required");
    }
    if output.extension().and_then(|s| s.to_str()) != Some("mp4") {
        return Err("wrong_output_container");
    }
    if fs::symlink_metadata(output).is_ok() {
        return Err("output_already_exists");
    }
    let url = input_url(raw)?;
    let agent = direct_agent();
    let timer = Instant::now();
    let master = plan(&manifest(&agent, &url)?)?;
    if !matches!(master.audio, Audio::Separate(_)) {
        return Err("unambiguous_separate_audio_required");
    }
    let video_url = child(&url, &master.uri)?;
    let audio_url = child(
        &url,
        master.audio_uri.as_deref().ok_or("audio_group_missing")?,
    )?;
    let mut starts = Vec::new();
    let mut payloads = Vec::new();
    let mut playlists = Vec::new();
    let mut unique = std::collections::HashSet::new();
    for (stream, role, at) in [(0, "video", video_url), (1, "audio", audio_url)] {
        let (media, segments) = segment_urls(&agent, &at)?;
        let init_url = child(
            &at,
            media
                .init_uri
                .as_deref()
                .ok_or("unexpected_segment_container")?,
        )?;
        let init = format!("{role}-init.mp4");
        if !unique.insert(init_url.clone()) {
            return Err("duplicate_media_resource");
        }
        starts.push((stream, init.clone(), init_url, true));
        let max = *media
            .segment_durations_ms
            .iter()
            .max()
            .ok_or("invalid_segment")?;
        if max > 120_000 || media.duration_ms > 1_800_000 {
            return Err("playlist_duration_limit_exceeded");
        }
        let mut hls = format!(
            "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-TARGETDURATION:{}\n#EXT-X-MEDIA-SEQUENCE:{}\n#EXT-X-MAP:URI=\"{init}\"\n",
            max.div_ceil(1000),
            media.sequence,
        );
        for (n, (url, d)) in segments
            .into_iter()
            .zip(media.segment_durations_ms)
            .enumerate()
        {
            if !unique.insert(url.clone()) {
                return Err("duplicate_media_resource");
            }
            // Only trusted generated names and reviewed integers reach FFmpeg.
            let name = format!("{role}-{n:05}.m4s");
            hls.push_str(&format!("#EXTINF:{}.{:03},\n{name}\n", d / 1000, d % 1000));
            payloads.push((stream, name, url, false));
        }
        hls.push_str("#EXT-X-ENDLIST\n");
        playlists.push((format!("{role}.m3u8"), hls));
    }
    let segments = payloads.len();
    if segments + starts.len() > MAX_SEGMENTS {
        return Err("segment_limit_exceeded");
    }
    let parent = output
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let parent = fs::canonicalize(parent).map_err(|_| "invalid_output_directory")?;
    let root = parent.join(format!(".mediaforge-http-{}", std::process::id()));
    fs::create_dir(&root).map_err(|_| "unable_to_create_staging_directory")?;
    let mut stage = Staging {
        root,
        names: Vec::with_capacity(segments + 6),
    };
    let mut total = 0u64;
    let mut sequence = [None, None];
    for (track, name, url, init) in starts.into_iter().chain(payloads) {
        let left = JOB_LIMIT
            .checked_sub(timer.elapsed())
            .ok_or("job_deadline_exceeded")?;
        let limit = if init {
            iso_fragments::MAX_META
        } else {
            MAX_SEGMENT
        };
        let (mut body, len) = open(
            &agent,
            &url,
            left.min(Duration::from_secs(8)),
            limit.min(MAX_TOTAL - total),
        )?;
        let mut file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(stage.root.join(&name))
            .map_err(|_| "unable_to_create_segment_file")?;
        stage.names.push(name);
        if io::copy(&mut body.as_reader().take(len + 1), &mut file)
            .map_err(|_| "segment_transfer_incomplete")?
            != len
        {
            return Err("segment_transfer_incomplete");
        }
        iso_fragments::check_part(&mut file, 0, len, init)?;
        if init {
            iso_fragments::check_role(
                &mut file,
                len,
                if track == 0 { *b"vide" } else { *b"soun" },
            )?;
        } else {
            iso_fragments::check_sequence(&mut file, 0, len, &mut sequence[track])?;
        }
        total += len;
    }
    const MANIFEST: &str = "selected.m3u8";
    playlists.push((MANIFEST.to_owned(), concat!(
        "#EXTM3U\n#EXT-X-VERSION:7\n",
        "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"audio\",NAME=\"Selected\",DEFAULT=YES,AUTOSELECT=YES,URI=\"audio.m3u8\"\n",
        "#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO=\"audio\"\nvideo.m3u8\n",
    ).to_owned()));
    for (name, contents) in playlists {
        stage.names.push(name.clone());
        fs::write(stage.root.join(name), contents).map_err(|_| "unable_to_write_local_hls")?;
    }
    const MP4: &str = "selected.mp4";
    stage.names.push(MP4.to_owned());
    let process = Command::new(ffmpeg)
        .current_dir(&stage.root)
        .args([
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-xerror",
            "-n",
            "-protocol_whitelist",
            "file",
            "-f",
            "hls",
            "-i",
            MANIFEST,
            "-map",
            "0:v:0",
            "-map",
            "0:a:0",
            "-c",
            "copy",
            "-f",
            "mp4",
            MP4,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "cannot_start_ffmpeg")?;
    wait_for_mux(process, timer)?;
    let path = stage.root.join(MP4);
    let file = fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .map_err(|_| "mux_output_missing")?;
    let bytes = file.metadata().map_err(|_| "mux_output_missing")?.len();
    if bytes == 0 || bytes > MAX_TOTAL {
        return Err("unverified_mux_size");
    }
    file.sync_all().map_err(|_| "output_write_failed")?;
    drop(file);
    publish(&path, output)?;
    Ok(Saved {
        width: master.width,
        height: master.height,
        fps: master.fps,
        bytes,
        segments,
    })
}

pub(super) fn download_dash(
    raw: &[u8],
    ffmpeg: &Path,
    output: &Path,
) -> Result<Saved, &'static str> {
    if !ffmpeg.is_absolute() || !ffmpeg.is_file() {
        return Err("explicit_ffmpeg_binary_required");
    }
    if output.extension().and_then(|s| s.to_str()) != Some("mp4") {
        return Err("wrong_output_container");
    }
    if fs::symlink_metadata(output).is_ok() {
        return Err("output_already_exists");
    }
    let url = input_url(raw)?;
    let agent = direct_agent();
    let timer = Instant::now();
    let raw = manifest(&agent, &url)?;
    let dash = super::dash::plan(&raw)?;
    let mut sources = vec![
        (
            0,
            "video-init.m4s".to_owned(),
            child(&url, &dash.video.init)?,
            true,
        ),
        (
            1,
            "audio-init.m4s".to_owned(),
            child(&url, &dash.audio.init)?,
            true,
        ),
    ];
    for (role, name, track) in [(0, "video", &dash.video), (1, "audio", &dash.audio)] {
        for (index, resource) in track.media.iter().enumerate() {
            sources.push((
                role,
                format!("{name}-{}.m4s", index + 1),
                child(&url, resource)?,
                false,
            ));
        }
    }
    if sources.len() > MAX_SEGMENTS {
        return Err("segment_limit_exceeded");
    }
    let parent = output
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let parent = fs::canonicalize(parent).map_err(|_| "invalid_output_directory")?;
    let root = parent.join(format!(".mediaforge-http-{}", std::process::id()));
    fs::create_dir(&root).map_err(|_| "unable_to_create_staging_directory")?;
    let mut stage = Staging {
        root,
        names: Vec::with_capacity(sources.len() + 2),
    };
    let mut total = 0u64;
    let mut sequence = [None, None];
    for (track, name, source, init) in sources {
        let left = JOB_LIMIT
            .checked_sub(timer.elapsed())
            .ok_or("job_deadline_exceeded")?;
        let limit = if init {
            iso_fragments::MAX_META
        } else {
            MAX_SEGMENT
        };
        let (mut body, len) = open(
            &agent,
            &source,
            left.min(Duration::from_secs(8)),
            limit.min(MAX_TOTAL - total),
        )?;
        let mut file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(stage.root.join(&name))
            .map_err(|_| "unable_to_create_segment_file")?;
        stage.names.push(name);
        if io::copy(&mut body.as_reader().take(len + 1), &mut file)
            .map_err(|_| "segment_transfer_incomplete")?
            != len
        {
            return Err("segment_transfer_incomplete");
        }
        iso_fragments::check_part(&mut file, 0, len, init)?;
        if init {
            iso_fragments::check_role(
                &mut file,
                len,
                if track == 0 { *b"vide" } else { *b"soun" },
            )?;
        } else {
            iso_fragments::check_sequence(&mut file, 0, len, &mut sequence[track])?;
        }
        total += len;
    }
    if timer.elapsed() >= JOB_LIMIT {
        return Err("job_deadline_exceeded");
    }
    let playlist = "selected.mpd";
    stage.names.push(playlist.to_owned());
    fs::write(stage.root.join(playlist), dash.local_manifest())
        .map_err(|_| "unable_to_write_local_dash")?;
    let output_name = "selected.mp4";
    stage.names.push(output_name.to_owned());
    let process = Command::new(ffmpeg)
        .current_dir(&stage.root)
        .args([
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-xerror",
            "-n",
            "-protocol_whitelist",
            "file",
            "-f",
            "dash",
            "-i",
            playlist,
            "-map",
            "0:v:0",
            "-map",
            "0:a:0",
            "-c",
            "copy",
            "-f",
            "mp4",
            output_name,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "cannot_start_ffmpeg")?;
    wait_for_mux(process, timer)?;
    let staged = stage.root.join(output_name);
    let file = fs::OpenOptions::new()
        .write(true)
        .open(&staged)
        .map_err(|_| "mux_output_missing")?;
    let bytes = file.metadata().map_err(|_| "mux_output_missing")?.len();
    if bytes == 0 || bytes > MAX_TOTAL {
        return Err("unverified_mux_size");
    }
    file.sync_all().map_err(|_| "output_write_failed")?;
    drop(file);
    publish(&staged, output)?;
    let (width, height, fps) = dash.visual();
    Ok(Saved {
        width,
        height,
        fps,
        bytes,
        segments: dash.audio.media.len() + dash.video.media.len(),
    })
}

fn publish(staged: &Path, output: &Path) -> Result<(), &'static str> {
    fs::hard_link(staged, output).map_err(|error| {
        if error.kind() == io::ErrorKind::AlreadyExists {
            "output_already_exists"
        } else {
            "unable_to_publish_complete_output"
        }
    })
}

fn segment_urls(
    agent: &ureq::Agent,
    selected: &Url,
) -> Result<(super::MediaReceipt, Vec<Url>), &'static str> {
    let receipt = inspect_media(&manifest(agent, selected)?)?;
    if receipt.segments > MAX_SEGMENTS {
        return Err("segment_limit_exceeded");
    }
    let urls = receipt
        .segment_names
        .iter()
        .map(|name| child(selected, name))
        .collect::<Result<Vec<_>, _>>()?;
    Ok((receipt, urls))
}

fn aligned(video: &super::MediaReceipt, audio: &super::MediaReceipt) -> bool {
    if video.segments != audio.segments || video.sequence != audio.sequence {
        return false;
    }
    let mut offset = 0i128;
    video
        .segment_durations_ms
        .iter()
        .zip(&audio.segment_durations_ms)
        .all(|(&v, &a)| {
            offset += i128::from(v) - i128::from(a);
            offset.abs() <= 50
        })
}

fn mux_tracks(
    ffmpeg: &Path,
    video: &Path,
    audio: &Path,
    dest: &Path,
    timer: Instant,
) -> Result<(), &'static str> {
    let process = Command::new(ffmpeg)
        .args([
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-n",
            "-protocol_whitelist",
            "file",
            "-f",
            "mpegts",
            "-i",
        ])
        .arg(video)
        .args(["-protocol_whitelist", "file", "-f", "mpegts", "-i"])
        .arg(audio)
        .args([
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-c",
            "copy",
            "-movflags",
            "+faststart",
            "-f",
            "mp4",
        ])
        .arg(dest)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "cannot_start_ffmpeg")?;
    wait_for_mux(process, timer)
}

fn wait_for_mux(mut process: Child, timer: Instant) -> Result<(), &'static str> {
    let limit = JOB_LIMIT
        .checked_sub(timer.elapsed())
        .unwrap_or_default()
        .min(Duration::from_secs(30));
    let start = Instant::now();
    loop {
        match process.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(_)) => return Err("stream_copy_failed"),
            Ok(None) if start.elapsed() < limit => thread::sleep(Duration::from_millis(15)),
            _ => {
                let _ = process.kill();
                let _ = process.wait();
                return Err("stream_copy_stopped");
            }
        }
    }
}

struct Staging {
    root: PathBuf,
    names: Vec<String>,
}

impl Drop for Staging {
    fn drop(&mut self) {
        for name in &self.names {
            let _ = fs::remove_file(self.root.join(name));
        }
        let _ = fs::remove_dir(&self.root);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resources_cannot_change_consent_origin_or_smuggle_credentials() {
        let root = Url::parse("https://example.test/watch/master.m3u8").unwrap();
        assert_eq!(
            child(&root, "track/index.m3u8?x=a,b").unwrap().as_str(),
            "https://example.test/watch/track/index.m3u8?x=a,b"
        );
        assert_eq!(
            child(&root, "//other.test/blah"),
            Err("cross_origin_child_not_authorized")
        );
        assert_eq!(
            child(&root, "https://user@example.test/private"),
            Err("invalid_or_unauthorized_url")
        );
        assert_eq!(
            child(&root, "file:///x/test.ts"),
            Err("invalid_or_unauthorized_url")
        );
        assert_eq!(
            validate_url(&Url::parse("http://example.test/index.m3u8").unwrap()),
            Err("invalid_or_unauthorized_url")
        );
    }

    #[test]
    fn split_track_schedule_requires_bounded_alignment_at_every_boundary() {
        fn receipt(sequence: u64, durations: Vec<u64>) -> super::super::MediaReceipt {
            super::super::MediaReceipt {
                segments: durations.len(),
                sequence,
                duration_ms: durations.iter().sum(),
                segment_names: vec![],
                init_uri: None,
                segment_durations_ms: durations,
            }
        }
        let video = receipt(1, vec![1000, 1000, 1000]);
        assert!(aligned(&video, &receipt(1, vec![1000, 1010, 1000])));
        assert!(!aligned(&video, &receipt(1, vec![1200, 800, 1000])));
        assert!(!aligned(&video, &receipt(2, vec![1000, 1000, 1000])));
        assert!(!aligned(&video, &receipt(1, vec![1000, 2000])));
    }
    #[test]
    fn complete_http_job_is_byte_exact_and_packet_aligned_short_job_does_not_publish() {
        use std::{
            io::{BufRead, BufReader, Write},
            net::TcpListener,
            thread,
        };

        fn fixture(short: bool) -> (String, thread::JoinHandle<()>) {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            listener.set_nonblocking(true).unwrap();
            let worker = thread::spawn(move || {
                let until = Instant::now() + Duration::from_secs(5);
                for path in ["/master", "/playlist", "/one.ts", "/two.ts"] {
                    let mut peer = loop {
                        match listener.accept() {
                            Ok((socket, _)) => break socket,
                            Err(e)
                                if e.kind() == io::ErrorKind::WouldBlock
                                    && Instant::now() < until =>
                            {
                                thread::sleep(Duration::from_millis(4))
                            }
                            Err(e) => panic!("fixture did not receive {path}: {e}"),
                        }
                    };
                    // Winsock can inherit the nonblocking listener mode.
                    peer.set_nonblocking(false).unwrap();
                    peer.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
                    let mut reader = BufReader::new(&mut peer);
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    assert_eq!(line.split_ascii_whitespace().nth(1), Some(path));
                    loop {
                        line.clear();
                        assert_ne!(reader.read_line(&mut line).unwrap(), 0);
                        if line == "\r\n" {
                            break;
                        }
                    }
                    let mut body = match path {
                        "/master" => b"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,FRAME-RATE=120,CODECS=\"avc1.42e01e,mp4a.40.2\"\nplaylist\n".to_vec(),
                        "/playlist" => b"#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\none.ts\n#EXTINF:1,\ntwo.ts\n#EXT-X-ENDLIST\n".to_vec(),
                        _ => vec![0x47; 188*2],
                    };
                    let declared = body.len();
                    if path == "/two.ts" && short {
                        body.truncate(188);
                    }
                    write!(
                        peer,
                        "HTTP/1.1 200 OK\r\nContent-Length: {declared}\r\nConnection: close\r\n\r\n"
                    )
                    .unwrap();
                    peer.write_all(&body).unwrap();
                }
            });
            (format!("http://{addr}/master"), worker)
        }

        let root =
            std::env::temp_dir().join(format!("mediaforge-http-test-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let full = root.join("full.ts");
        let partial = root.join("partial.ts");
        let (url, worker) = fixture(false);
        let out = download(url.as_bytes(), &full).expect("complete transfer");
        worker.join().unwrap();
        assert_eq!(
            (out.width, out.height, out.fps, out.bytes),
            (1280, 720, 120., 752)
        );
        assert_eq!(fs::read(&full).unwrap(), vec![0x47; 752]);
        let (url, worker) = fixture(true);
        assert_eq!(
            download(url.as_bytes(), &partial).err(),
            Some("segment_transfer_incomplete")
        );
        worker.join().unwrap();
        assert!(!partial.exists());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_file(full).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
