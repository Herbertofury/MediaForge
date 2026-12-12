use std::io::{self, Read, Seek};

pub(super) const MAX_META: u64 = 2 * 1024 * 1024;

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

pub(super) fn check_part<R: Read + Seek>(
    file: &mut R,
    offset: u64,
    len: u64,
    init: bool,
) -> Result<(), &'static str> {
    if len == 0 || (init && len > MAX_META) {
        return Err("invalid_iso_part");
    }
    let limit = offset.checked_add(len).ok_or("invalid_iso_part")?;
    file.seek(io::SeekFrom::Start(offset))
        .map_err(|_| "invalid_iso_box")?;
    let mut first = false;
    let mut second = false;
    while file.stream_position().map_err(|_| "invalid_iso_box")? < limit {
        let (kind, size, end) = header(file, limit)?;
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

// The separate-track route must not hand a mismatched or duplicated description
// to FFmpeg. Read the bounded initialization or fragment headers only.
fn children<R: Read + Seek>(
    file: &mut R,
    end: u64,
    mut visit: impl FnMut(&mut R, [u8; 4], u64, u64) -> Result<(), &'static str>,
) -> Result<(), &'static str> {
    while file.stream_position().map_err(|_| "invalid_iso_box")? < end {
        let (kind, len, last) = header(file, end)?;
        visit(file, kind, len, last)?;
        file.seek(io::SeekFrom::Start(last))
            .map_err(|_| "invalid_iso_box")?;
    }
    Ok(())
}

pub(super) fn check_role<R: Read + Seek>(
    file: &mut R,
    len: u64,
    expected: [u8; 4],
) -> Result<(), &'static str> {
    file.seek(io::SeekFrom::Start(0))
        .map_err(|_| "invalid_iso_box")?;
    let mut tracks = 0u32;
    let mut role = None;
    children(file, len, |f, box_type, _, end| {
        if &box_type == b"moov" {
            children(f, end, |f, box_type, _, end| {
                if &box_type == b"trak" {
                    tracks = tracks.checked_add(1).ok_or("unexpected_track_layout")?;
                    children(f, end, |f, kind, _, end| {
                        if &kind == b"mdia" {
                            children(f, end, |f, kind, size, _| {
                                if &kind == b"hdlr" {
                                    if role.is_some() || size < 12 {
                                        return Err("unexpected_track_layout");
                                    }
                                    let mut data = [0; 12];
                                    f.read_exact(&mut data).map_err(|_| "invalid_iso_box")?;
                                    role = Some(
                                        <[u8; 4]>::try_from(&data[8..12])
                                            .map_err(|_| "invalid_iso_box")?,
                                    );
                                }
                                Ok(())
                            })?;
                        }
                        Ok(())
                    })?;
                }
                Ok(())
            })?;
        }
        Ok(())
    })?;
    if tracks != 1 || role != Some(expected) {
        return Err("unexpected_track_layout");
    }
    Ok(())
}

pub(super) fn check_sequence<R: Read + Seek>(
    file: &mut R,
    offset: u64,
    len: u64,
    sequence: &mut Option<u32>,
) -> Result<(), &'static str> {
    let limit = offset.checked_add(len).ok_or("invalid_iso_part")?;
    file.seek(io::SeekFrom::Start(offset))
        .map_err(|_| "invalid_iso_box")?;
    children(file, limit, |f, kind, _, end| {
        if &kind == b"moof" {
            let mut next = None;
            children(f, end, |f, kind, size, _| {
                if &kind == b"mfhd" {
                    if size != 8 || next.is_some() {
                        return Err("unverified_fragment_sequence");
                    }
                    let mut data = [0u8; 8];
                    f.read_exact(&mut data).map_err(|_| "invalid_iso_box")?;
                    if data[..4] != [0; 4] {
                        return Err("unverified_fragment_sequence");
                    }
                    next = Some(u32::from_be_bytes(
                        data[4..].try_into().map_err(|_| "invalid_iso_box")?,
                    ));
                }
                Ok(())
            })?;
            let next = next.ok_or("unverified_fragment_sequence")?;
            if sequence.is_some_and(|previous| previous.checked_add(1) != Some(next)) {
                return Err("unverified_fragment_sequence");
            }
            *sequence = Some(next);
        }
        Ok(())
    })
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
        check_part(&mut Cursor::new(bytes), 0, bytes.len() as u64, init)
    }

    #[test]
    fn validates_only_the_new_range_in_the_shared_staging_file() {
        let init = [iso_box(b"ftyp", b"isom0000"), iso_box(b"moov", b"metadata")].concat();
        let part = [iso_box(b"moof", b"metadata"), iso_box(b"mdat", b"payload")].concat();
        let mut file = Cursor::new([init.clone(), part.clone(), part.clone()].concat());
        let start = init.len() as u64;
        let len = part.len() as u64;
        assert_eq!(
            check_part(&mut file, start, len - 1, false),
            Err("invalid_iso_box")
        );
        assert_eq!(check_part(&mut file, start, len, false), Ok(()));
        assert_eq!(file.position(), start + len);
        assert_eq!(check_part(&mut file, start + len, len, false), Ok(()));
        assert_eq!(file.position(), start + 2 * len);
    }

    #[test]
    fn verifies_every_sequence_in_one_appended_range_and_never_reads_another() {
        fn part(sequence: u32) -> Vec<u8> {
            let header = [0u32.to_be_bytes(), sequence.to_be_bytes()].concat();
            [
                iso_box(b"moof", &iso_box(b"mfhd", &header)),
                iso_box(b"mdat", b"payload"),
            ]
            .concat()
        }

        let previous = part(410);
        let next = [part(411), part(412)].concat();
        let duplicate = part(412);
        let missing = part(414);
        let mut file = Cursor::new(
            [
                previous.clone(),
                next.clone(),
                duplicate.clone(),
                missing.clone(),
            ]
            .concat(),
        );
        let offset = previous.len() as u64;
        let length = next.len() as u64;
        let mut sequence = Some(410);
        assert_eq!(
            check_sequence(&mut file, offset, length, &mut sequence),
            Ok(())
        );
        assert_eq!(sequence, Some(412));
        assert_eq!(file.position(), offset + length);
        assert_eq!(
            check_sequence(
                &mut file,
                offset + length,
                duplicate.len() as u64,
                &mut sequence
            ),
            Err("unverified_fragment_sequence")
        );
        assert_eq!(
            check_sequence(
                &mut file,
                offset + length + duplicate.len() as u64,
                missing.len() as u64,
                &mut sequence
            ),
            Err("unverified_fragment_sequence")
        );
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
