"""Bundle bytes from the pinned wasm-pack build, plus upstream license texts."""
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = ROOT / "tools/hls-browser-mux/Cargo.toml"
WASM = "mediaforge_hls_browser_mux"
DEST = ROOT / "vendor/hls-mux"
MAP = {f"{WASM}.js": f"{WASM}.mjs", f"{WASM}_bg.wasm": f"{WASM}_bg.wasm"}

def notices():
    graph = json.loads(subprocess.check_output([
        "cargo", "metadata", "--locked", "--offline", "--filter-platform",
        "wasm32-unknown-unknown", "--format-version", "1", "--manifest-path", str(MANIFEST),
    ], cwd=ROOT, encoding="utf-8"))
    texts = {}
    lines = ["MediaForge browser MP4 mux dependency notices", "",
             "Includes the resolved Rust/WASM Cargo package graph and build dependencies.", ""]
    for p in sorted(graph["packages"], key=lambda q: (q["name"], q["version"])):
        if p["source"] is None:
            continue
        directory = Path(p["manifest_path"]).parent
        files = sorted(f for f in directory.iterdir() if f.is_file()
                       and f.name.upper().startswith(("LICENSE", "COPYING", "NOTICE")))
        if not files or not p["license"]:
            raise ValueError(f"No reviewable license for {p['name']}")
        lines.append(f"{p['name']} {p['version']} | {p['license']}")
        for file in files:
            content = file.read_text(encoding="utf-8").rstrip() + "\n"
            digest = hashlib.sha256(content.encode("utf-8")).hexdigest()
            texts[digest] = content
            lines.append(f"  {file.name}: {digest}")
    for digest, content in sorted(texts.items()):
        lines.extend(("", f"--- {digest} ---", content))
    return ("\n".join(lines).rstrip() + "\n").encode("utf-8")

def main(mode, source):
    artifacts = {out: (source / origin).read_bytes() for origin, out in MAP.items()}
    glue = f"{WASM}.mjs"
    original = b"        const ret = new Function(getStringFromWasm0(arg0, arg1));\n        return ret;"
    replacement = (
        b"        if (getStringFromWasm0(arg0, arg1) !== 'return this') throw new Error('Unexpected dynamic JavaScript');\n"
        b"        return () => globalThis;"
    )
    if artifacts[glue].count(original) != 1:
        raise ValueError("The pinned js-sys global-object fallback changed; review before bundling")
    artifacts[glue] = artifacts[glue].replace(original, replacement)
    if not artifacts[f"{WASM}_bg.wasm"].startswith(b"\x00asm\x01\x00\x00\x00"):
        raise ValueError("Missing WebAssembly module")
    if re.search(rb"(?:[A-Za-z]:\\|/home/|/Users/|/root/)[A-Za-z0-9_.-]{2,}",artifacts[f"{WASM}_bg.wasm"]):
        raise ValueError("WebAssembly includes build-machine paths; rebuild using build.py")
    artifacts["DEPENDENCY-LICENSES.txt"] = notices()
    artifacts["SHA256.txt"] = "".join(
        f"{hashlib.sha256(data).hexdigest()}  {name}\n" for name, data in sorted(artifacts.items())
    ).encode("ascii")
    if mode == "check":
        mismatches = [name for name, data in artifacts.items() if (DEST / name).read_bytes() != data]
        if mismatches:
            raise ValueError(f"Bundle is not reproducible: {mismatches}")
    elif mode == "write":
        DEST.mkdir(parents=True, exist_ok=True)
        for name, data in artifacts.items():
            (DEST / name).write_bytes(data)
    else:
        raise ValueError("Use check or write")
    print(f"Verified {len(artifacts)} local WASM bundle files ({mode})")

if __name__ == "__main__":
    main(sys.argv[1], Path(sys.argv[2]).resolve())
