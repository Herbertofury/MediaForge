"""Materialize a reviewed portable-I/O patch on the exact upstream crate."""
from hashlib import sha256
from pathlib import Path, PurePosixPath
import argparse
import os
import tarfile

VERSION = "0.10.0"
CRATE = f"hls-transmux-{VERSION}"
CHECKSUM = "e4d47db40d3306bba8e61cdbd7483fc15b9bfe92237dc4f45b3814ac2b08289e"
OLD = """    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn write_file(
        self,
        input: &mut std::fs::File,
        output: &mut std::fs::File,"""
NEW = """    pub(crate) fn write_file<R: std::io::Read + std::io::Seek, W: std::io::Write>(
        self,
        input: &mut R,
        output: &mut W,"""
ENTRY = """
/// Convert a fully written local fragmented MP4 using bounded payload I/O.
/// The caller owns range access, capacity limits and atomic publication.
pub fn finalize_staged_classic<R: std::io::Read + std::io::Seek, W: std::io::Write>(
    input: &mut R,
    bytes: u64,
    output: &mut W,
) -> Result<u64> {
    let check = || Ok(());
    let index = isobmff::scan_file(input, bytes, true, false, &check)?;
    let tracks = isobmff::file_tracks(&index.init)?;
    let (written, _) = mp4::Mp4Muxer::from_fragments(tracks, index.samples)
        .write_file(input, output, &check)?;
    Ok(written)
}
"""

def archive():
    cargo = Path(os.environ.get("CARGO_HOME", Path.home() / ".cargo"))
    files = sorted((cargo / "registry/cache").glob(f"*/{CRATE}.crate"))
    if not files:
        raise FileNotFoundError("Fetch the locked Cargo registry source before building")
    for file in files:
        if file.is_file() and sha256(file.read_bytes()).hexdigest() == CHECKSUM:
            return file
    raise ValueError(f"No cached archive matches the pinned {CRATE} SHA-256")

def prepare(destination):
    files = {}
    with tarfile.open(archive(), "r:gz") as source:
        for item in source:
            parts = PurePosixPath(item.name).parts
            if len(parts) < 2 or parts[0] != CRATE:
                raise ValueError("Unexpected root in upstream crate")
            if any(part in ("..", ".", "") or "\\" in part or ":" in part for part in parts):
                raise ValueError("Unsafe path in upstream crate")
            relative = "/".join(parts[1:])
            if parts[1] not in ("src", "docs", "Cargo.toml", "LICENSE", "README.md"):
                continue
            if item.isdir():
                continue
            if not item.isfile() or relative in files:
                raise ValueError("Unexpected member in reviewed upstream files")
            files[relative] = source.extractfile(item).read()
    writer = files["src/mp4.rs"].decode("utf8")
    imports = "        use std::io::{Read, Seek, SeekFrom, Write};\n        let mut buffer"
    if writer.count(OLD) != 1 or writer.count(imports) != 1 or b"fn finalize_staged_classic" in files["src/lib.rs"]:
        raise ValueError("Pinned indexed MP4 patch does not match upstream")
    files["src/mp4.rs"] = writer.replace(OLD, NEW).replace(
        imports, "        use std::io::SeekFrom;\n        let mut buffer"
    ).encode("utf8")
    files["src/lib.rs"] += ENTRY.encode("utf8")
    # Do not overwrite or adopt an unrelated directory. Existing generated
    # source is reusable only if each exact file and all contents match.
    if destination.exists():
        actual = {p.relative_to(destination).as_posix():p.read_bytes() for p in destination.rglob("*") if p.is_file()}
        if actual != files:
            raise ValueError("Build overlay exists at the destination and differs")
        return
    destination.mkdir(parents=False)
    for name, content in sorted(files.items()):
        target = destination.joinpath(*name.split("/"))
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("xb") as stream:
            stream.write(content)

if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    prepare(parser.parse_args().destination.resolve())
