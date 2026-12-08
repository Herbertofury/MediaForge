use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek},
    path::Path,
};

pub(super) const MAX_META: u64 = 2 * 1024 * 1024;
const MAX_TOTAL: u64 = 2 * 1024 * 1024 * 1024;

fn has_protection_marker(bytes: &[u8]) -> bool {
    // A conservative refusal even when the playlist failed to advertise
    // protection. Never attempt to read keys or interpret encrypted tracks.
    bytes.windows(4).any(|b| {
        matches!(
            b,
            b"pssh" | b"sinf" | b"tenc" | b"encv" | b"enca" | b"senc" | b"saiz" | b"saio"
        )
    })
}

fn header<R: Read + Seek>(file: &mut R, limit: u64) -> Result<([u8; 4], u64, u64), &'static str> {
    let start = file.stream_position().map_err(|_| "invalid_iso_box")?;
    let mut prefix = [0u8; 8];
    file.read_exact(&mut prefix)
        .map_err(|_| "invalid_iso_box")?;
    let mut len = u64::from(u32::from_be_bytes(
        prefix[..4].try_into().map_err(|_| "invalid_iso_box")?,
    ));
    let mut header_len = 8;
    if len == 1 {
        let mut large = [0u8; 8];
        file.read_exact(&mut large).map_err(|_| "invalid_iso_box")?;
        len = u64::from_be_bytes(large);
        header_len = 16;
    }
    let end = start
        .checked_add(len)
        .filter(|&end| end <= limit && len >= header_len)
        .ok_or("invalid_iso_box")?;
    let kind = prefix[4..].try_into().map_err(|_| "invalid_iso_box")?;
    Ok((kind, len - header_len, end))
}

fn check_part<R: Read + Seek>(file: &mut R, len: u64, init: bool) -> Result<(), &'static str> {
    if len == 0 || (init && len > MAX_META) {
        return Err("invalid_iso_part");
    }
    let mut first = false;
    let mut second = false;
    while file.stream_position().map_err(|_| "invalid_iso_box")? < len {
        let (kind, size, end) = header(file, len)?;
        match (&kind, init) {
            (b"ftyp", true) if !first && size >= 8 => first = true,
            (b"moov", true) | (b"moof", false) if (8..=MAX_META).contains(&size) => {
                // Accept one ftyp+moov init and ordered moof/mdat pairs.
                if init && (!first || second) || !init && first {
                    return Err("invalid_iso_box_order");
                }
                let mut bytes = vec![0; size as usize];
                file.read_exact(&mut bytes).map_err(|_| "invalid_iso_box")?;
                if has_protection_marker(&bytes) {
                    return Err("protected_or_keyed_manifest");
                }
                if init {
                    second = true;
                } else {
                    first = true;
                }
            }
            (b"mdat", false) if first && size > 0 => {
                first = false;
                second = true;
            }
            (b"pssh", _) => return Err("protected_or_keyed_manifest"),
            (b"free" | b"skip", _) | (b"styp" | b"sidx" | b"emsg" | b"prft", false)
                if !first || init => {}
            _ => return Err("unsupported_iso_box_order"),
        }
        file.seek(io::SeekFrom::Start(end))
            .map_err(|_| "invalid_iso_box")?;
    }
    if !second || first != init {
        return Err("incomplete_iso_fragment");
    }
    Ok(())
}

pub(super) fn validate_init(path: &Path) -> Result<(), &'static str> {
    let mut f = File::open(path).map_err(|_| "segment_unreadable")?;
    let len = f.metadata().map_err(|_| "segment_unreadable")?.len();
    check_part(&mut f, len, true)
}

pub(super) fn assemble(
    initialization: &Path,
    segments: &[String],
    stage: &Path,
    staged_output: &Path,
    dest: &Path,
) -> Result<u64, &'static str> {
    if segments.is_empty() {
        return Err("missing_iso_media_segments");
    }
    let mut out = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(staged_output)
        .map_err(|_| "unable_to_create_staging_file")?;
    let mut total = 0u64;
    for (i, path) in std::iter::once(initialization.to_path_buf())
        .chain(segments.iter().map(|name| stage.join(name)))
        .enumerate()
    {
        let mut file = File::open(path).map_err(|_| "segment_unreadable")?;
        let len = file.metadata().map_err(|_| "segment_unreadable")?.len();
        total = total
            .checked_add(len)
            .filter(|sum| *sum <= MAX_TOTAL)
            .ok_or("output_limit_exceeded")?;
        check_part(&mut file, len, i == 0)?;
        file.rewind().map_err(|_| "segment_unreadable")?;
        if io::copy(&mut file.take(len + 1), &mut out).map_err(|_| "output_write_failed")? != len {
            return Err("segment_changed_or_truncated");
        }
    }
    out.sync_all().map_err(|_| "output_write_failed")?;
    drop(out);
    fs::hard_link(staged_output, dest).map_err(|e| {
        if e.kind() == io::ErrorKind::AlreadyExists {
            "output_already_exists"
        } else {
            "unable_to_publish_complete_output"
        }
    })?;
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn iso_box(kind: &[u8; 4], bytes: &[u8]) -> Vec<u8> {
        [
            (8 + bytes.len() as u32).to_be_bytes().as_slice(),
            kind.as_slice(),
            bytes,
        ]
        .concat()
    }

    fn check(bytes: &[u8], init: bool) -> Result<(), &'static str> {
        check_part(&mut Cursor::new(bytes), bytes.len() as u64, init)
    }

    #[test]
    fn accepts_only_complete_ordered_clear_boxes() {
        let ftyp = iso_box(b"ftyp", b"isom0000");
        let moov = iso_box(b"moov", b"metadata");
        let moof = iso_box(b"moof", b"metadata");
        let mdat = iso_box(b"mdat", b"payload");
        assert_eq!(check(&[ftyp.clone(), moov].concat(), true), Ok(()));
        assert_eq!(check(&[moof.clone(), mdat.clone()].concat(), false), Ok(()));
        assert_eq!(check(&moof, false), Err("incomplete_iso_fragment"));
        assert_eq!(
            check(&[moof.clone(), mdat[..12].to_vec()].concat(), false),
            Err("invalid_iso_box")
        );
        assert_eq!(
            check(&[mdat, moof].concat(), false),
            Err("unsupported_iso_box_order")
        );
        assert_eq!(
            check(&[ftyp, iso_box(b"moov", b"containing-encv")].concat(), true),
            Err("protected_or_keyed_manifest")
        );
    }
}
