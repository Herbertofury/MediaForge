use std::{
    fs::{self, File, OpenOptions},
    io::{BufWriter, Read, Write},
    path::{Path, PathBuf},
};

const PACKET_SIZE: usize = 188;
const MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;

pub(super) fn assemble(
    segments: &[String],
    root: &Path,
    output: &Path,
) -> Result<u64, &'static str> {
    if output.extension().and_then(|s| s.to_str()) != Some("ts") {
        return Err("output_must_be_ts");
    }
    let root = fs::canonicalize(root).map_err(|_| "invalid_segment_directory")?;
    if !root.is_dir() {
        return Err("invalid_segment_directory");
    }
    let parent = output
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let parent = fs::canonicalize(parent).map_err(|_| "invalid_output_directory")?;
    let dest = parent.join(output.file_name().ok_or("invalid_output_path")?);
    if fs::symlink_metadata(&dest).is_ok() {
        return Err("output_already_exists");
    }
    // Untrusted manifest strings never become a file path until validated.
    if segments.iter().any(|s| !simple_segment_name(s)) {
        return Err("unsupported_local_segment_name");
    }
    let path = parent.join(format!(".mediaforge-segments-{}.part", std::process::id()));
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|_| "unable_to_create_staging_file")?;
    let stage = Stage(path);
    let mut out = BufWriter::new(file);
    let mut bytes = 0;
    let mut buf = [0u8; PACKET_SIZE * 256];
    for name in segments {
        let src = root.join(name);
        // Do not follow links or read an alternate stream/file type selected by a playlist.
        let meta = fs::symlink_metadata(&src).map_err(|_| "segment_missing")?;
        if !meta.is_file() || fs::canonicalize(&src).ok().as_deref() != Some(src.as_path()) {
            return Err("unexpected_segment_file");
        }
        let mut input = File::open(src).map_err(|_| "segment_unreadable")?;
        let len = input.metadata().map_err(|_| "segment_unreadable")?.len();
        if len == 0 || len % PACKET_SIZE as u64 != 0 {
            return Err("incomplete_transport_packet");
        }
        bytes = u64::checked_add(bytes, len)
            .filter(|sum| *sum <= MAX_BYTES)
            .ok_or("output_limit_exceeded")?;
        let mut remaining = len;
        while remaining != 0 {
            let n = remaining.min(buf.len() as u64) as usize;
            input
                .read_exact(&mut buf[..n])
                .map_err(|_| "segment_changed_or_truncated")?;
            let (packets, tail) = buf[..n].as_chunks::<PACKET_SIZE>();
            if !tail.is_empty() || packets.iter().any(|p| p[0] != 0x47) {
                return Err("invalid_transport_packet");
            }
            out.write_all(&buf[..n])
                .map_err(|_| "output_write_failed")?;
            remaining -= n as u64;
        }
        if input
            .read(&mut buf[..1])
            .map_err(|_| "segment_unreadable")?
            != 0
        {
            return Err("segment_changed_or_truncated");
        }
    }
    out.flush().map_err(|_| "output_write_failed")?;
    out.get_ref()
        .sync_all()
        .map_err(|_| "output_write_failed")?;
    drop(out);
    // No overwrite race: only link the completely assembled file if the final
    // name is still absent; never fall back to a non-atomic copy.
    fs::hard_link(&stage.0, &dest).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            "output_already_exists"
        } else {
            "unable_to_publish_complete_output"
        }
    })?;
    Ok(bytes)
}

fn simple_segment_name(raw: &str) -> bool {
    let Some(stem) = raw.strip_suffix(".ts") else {
        return false;
    };
    // Reject separators, encoded paths, dot segments, device names and ADSs.
    // Requiring an ASCII alpha/digit/hyphen/underscore stem is deliberate.
    if stem.is_empty()
        || stem.len() > 200
        || !stem
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return false;
    }
    let upper = stem.to_ascii_uppercase();
    !matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM0"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT0"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

struct Stage(PathBuf);

impl Drop for Stage {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_assembly_preserves_packet_order_and_refuses_partial_output() {
        let root =
            std::env::temp_dir().join(format!("mediaforge-assembly-test-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        struct Fixture(PathBuf);
        impl Drop for Fixture {
            fn drop(&mut self) {
                for name in ["one.ts", "two.ts", "joined.ts", "not-saved.ts"] {
                    let _ = fs::remove_file(self.0.join(name));
                }
                let _ = fs::remove_dir(&self.0);
            }
        }
        let fixture = Fixture(root);
        let root = &fixture.0;
        let first = root.join("one.ts");
        let next = root.join("two.ts");
        let output = root.join("joined.ts");
        let failed = root.join("not-saved.ts");
        let mut a = [1u8; PACKET_SIZE];
        let mut b = [2u8; PACKET_SIZE];
        a[0] = 0x47;
        b[0] = 0x47;
        fs::write(&first, a).unwrap();
        fs::write(&next, b).unwrap();
        let names = ["one.ts".to_owned(), "two.ts".to_owned()];
        assert_eq!(
            assemble(&names, root, &output),
            Ok((PACKET_SIZE * 2) as u64)
        );
        assert_eq!(fs::read(&output).unwrap(), [a, b].concat());
        assert_eq!(
            assemble(&names, root, &output),
            Err("output_already_exists")
        );
        fs::write(&next, &b[..PACKET_SIZE - 1]).unwrap();
        assert_eq!(
            assemble(&names, root, &failed),
            Err("incomplete_transport_packet")
        );
        assert!(!failed.exists());
        assert_eq!(fs::read_dir(root).unwrap().count(), 3);
        assert_eq!(
            assemble(&["../outside.ts".to_owned()], root, &failed),
            Err("unsupported_local_segment_name")
        );
        assert!(!failed.exists());
    }
}
