"""Package the tested x64 Windows Rust CLI, without FFmpeg or browser code."""
import argparse
import hashlib
import json
import re
import struct
import subprocess
import zipfile
from pathlib import Path

CRATE = Path(__file__).resolve().parent
REPO = CRATE.parents[1]
TARGET = "x86_64-pc-windows-msvc"
REGISTRY = "registry+https://github.com/rust-lang/crates.io-index"
NOTICE = re.compile(r"^(?:LICEN[CS]E|COPYING|NOTICE|COPYRIGHT|UNLICENSE)(?:[._-].*)?$", re.I)
SIMPLE_ID = re.compile(r"[A-Za-z0-9_.+-]+")
COMMIT = re.compile(r"[0-9a-f]{40}")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def write_entry(archive, name, data, executable=False):
    member = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
    member.create_system = 3
    member.external_attr = (0o100755 if executable else 0o100644) << 16
    archive.writestr(member, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)


def run_json(*command):
    return json.loads(subprocess.check_output(command, cwd=REPO, timeout=35))


def checked_windows_imports(image):
    if image[:2] != b"MZ" or len(image) < 64:
        raise ValueError("Expected a Windows executable")
    pe = struct.unpack_from("<I", image, 60)[0]
    if not 64 <= pe <= len(image) - 24 or image[pe:pe + 6] != b"PE\0\0\x64\x86":
        raise ValueError("Expected a Windows x64 PE executable")
    sections, opt_size = struct.unpack_from("<H12xH", image, pe + 6)
    opt = pe + 24
    first = opt + opt_size
    if (not 1 <= sections <= 96 or opt_size < 224 or first + 40 * sections > len(image)
            or struct.unpack_from("<H", image, opt)[0] != 0x20b):
        raise ValueError("Invalid PE section table")
    if struct.unpack_from("<2I", image, opt + 112 + 13 * 8) != (0, 0):
        raise ValueError("Unreviewed delay-load libraries")
    imported_rva, imported_size = struct.unpack_from("<2I", image, opt + 120)
    ranges = [struct.unpack_from("<4I", image, first + i * 40 + 8) for i in range(sections)]

    def file_at(rva, size):
        for _, virtual, length, raw in ranges:
            if virtual <= rva and rva - virtual + size <= length and raw + rva - virtual + size <= len(image):
                return raw + rva - virtual
        raise ValueError("Import outside executable")

    if not 20 <= imported_size <= 20 * 128:
        raise ValueError("Invalid PE import table size")
    table = file_at(imported_rva, imported_size)
    libraries = []
    for slot in range(table, table + imported_size - 19, 20):
        fields = struct.unpack_from("<5I", image, slot)
        if not any(fields):
            break
        start = file_at(fields[3], 1)
        end = image.find(b"\0", start, start + 160)
        if end <= start:
            raise ValueError("Invalid Windows library name")
        name = image[start:end].decode("ascii").lower()
        if not re.fullmatch(r"[a-z0-9_-]+\.dll", name):
            raise ValueError("Invalid Windows library name")
        if not (name.startswith("api-ms-win-core-") or name in {
            "advapi32.dll", "bcrypt.dll", "bcryptprimitives.dll", "crypt32.dll", "dbghelp.dll",
            "iphlpapi.dll", "kernel32.dll", "ntdll.dll", "secur32.dll", "user32.dll",
            "userenv.dll", "version.dll", "ws2_32.dll",
        }):
            raise ValueError(f"Portable binary requires an unreviewed DLL: {name}")
        libraries.append(name)
    else:
        raise ValueError("Unterminated PE import table")
    if not libraries:
        raise ValueError("No Windows system imports")
    return sorted(set(libraries))


def dependency_notices(metadata):
    result = {}
    packages = []
    reachable = {entry["id"] for entry in metadata["resolve"]["nodes"]}
    for info in sorted(metadata["packages"], key=lambda p: (p["name"], p["version"])):
        if info["id"] not in reachable or info["id"] == metadata["resolve"]["root"]:
            continue
        name, version = info["name"], info["version"]
        if (info["source"] != REGISTRY or not info.get("license")
                or not SIMPLE_ID.fullmatch(name) or not SIMPLE_ID.fullmatch(version)):
            raise ValueError(f"Unreviewed dependency metadata: {name}")
        root = Path(info["manifest_path"]).resolve().parent
        sources = sorted(path for path in root.rglob("*") if NOTICE.fullmatch(path.name) and path.is_file())
        if info.get("license_file"):
            declared = root / info["license_file"]
            if declared not in sources:
                sources.append(declared)
        if not sources:
            raise ValueError(f"No packaged license text: {name} {version}")
        packaged = []
        for path in sources:
            if not path.resolve().is_relative_to(root) or path.is_symlink():
                raise ValueError(f"License path escaped its dependency: {name}")
            relative = path.relative_to(root).as_posix()
            if any(not SIMPLE_ID.fullmatch(part) for part in relative.split("/")):
                raise ValueError(f"Unexpected notice path: {relative}")
            member = f"licenses/{name}-{version}/{relative}"
            data = path.read_bytes()
            if not 0 < len(data) <= 2 * 1024 * 1024 or member in result:
                raise ValueError(f"Unexpected notice size or duplicate: {member}")
            result[member] = data
            packaged.append(member)
        packages.append({"name": name, "version": version, "license": info["license"],
                         "notices": packaged})
    return result, packages


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("exe", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("commit")
    args = parser.parse_args()
    if not COMMIT.fullmatch(args.commit):
        parser.error("commit must be the exact 40-character Git source SHA")
    actual = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=REPO, timeout=15).decode().strip()
    if actual != args.commit:
        raise ValueError("Build source commit does not match checkout")
    subprocess.run(["git", "diff", "--quiet", "HEAD", "--"], cwd=REPO, timeout=15, check=True)
    executable = args.exe.resolve(strict=True)
    if executable.name != "mediaforge-hls-plan.exe":
        raise ValueError("Unexpected executable name")
    binary = executable.read_bytes()
    imports = checked_windows_imports(binary)
    capabilities = run_json(str(executable), "--capabilities")
    metadata = run_json(
        "cargo", "metadata", "--locked", "--offline", "--all-features",
        "--filter-platform", TARGET, "--format-version", "1",
        "--manifest-path", str(CRATE / "Cargo.toml")
    )
    builtin = next(p for p in metadata["packages"] if p["id"] == metadata["resolve"]["root"])
    if (capabilities.get("schema"), capabilities.get("kind"), capabilities.get("fetch"),
            capabilities.get("version")) != (1, "capabilities", True, builtin["version"]):
        raise ValueError("Unexpected binary capability receipt")
    notices, packages = dependency_notices(metadata)

    def committed(path):
        # Source archives use Git blob bytes, not the checkout's newline policy.
        return subprocess.check_output(["git", "show", f"{actual}:{path}"], cwd=REPO, timeout=15)

    receipt = {
        "format": 1, "source_commit": actual, "target": TARGET,
        "crate_lock_sha256": digest(committed("tools/hls-plan/Cargo.lock")),
        "binary_sha256": digest(binary), "capabilities": capabilities,
        "windows_system_imports": imports,
        "dependency_notices": packages, "bundled_ffmpeg": False,
    }
    entries = {
        **notices,
        executable.name: binary,
        "README.md": committed("tools/hls-plan/WINDOWS-PORTABLE.md"),
        "LICENSE": committed("LICENSE"),
        "BUILD-RECEIPT.json": (json.dumps(receipt, sort_keys=True, indent=2) + "\n").encode(),
    }
    args.out.mkdir(parents=True, exist_ok=True)
    bundle = args.out / f"MediaForge-Native-v{builtin['version']}-Windows-x64.zip"
    with zipfile.ZipFile(bundle, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name, data in sorted(entries.items()):
            write_entry(archive, name, data, executable=(name == executable.name))
    with zipfile.ZipFile(bundle) as readback:
        if readback.testzip() is not None or any(readback.read(name) != data for name, data in entries.items()):
            raise ValueError("Bundle readback failed")
    archive_hash = digest(bundle.read_bytes())
    with bundle.with_suffix(".sha256.txt").open("x", encoding="ascii", newline="\n") as sums:
        sums.write(f"{archive_hash}  {bundle.name}\n")
    print(json.dumps({"archive": bundle.name, "sha256": archive_hash,
                      "entries": len(entries), "crates": len(packages), "version": builtin["version"]}))


if __name__ == "__main__":
    main()
