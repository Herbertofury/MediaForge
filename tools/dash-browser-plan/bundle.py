
"""Rebuild the audited, local-only browser DASH planner from pinned sources."""
import hashlib
import importlib.util
import os
from pathlib import Path
import re
import subprocess
import sys

sys.dont_write_bytecode = True
crate = Path(__file__).resolve().parent
root = crate.parents[1]
vendor = root / "vendor/dash-plan"
name = "mediaforge_dash_browser_plan"

def main(mode, output):
    if mode not in ("write", "check"):
        raise ValueError("Use write or check")
    if not subprocess.check_output(["rustc", "--version"], text=True).startswith("rustc 1.99.0 "):
        raise ValueError("Use pinned Rust 1.99.0")
    if subprocess.check_output(["wasm-pack", "--version"], text=True).strip() != "wasm-pack 0.14.0":
        raise ValueError("Use pinned wasm-pack 0.14.0")
    env = os.environ.copy()
    cargo = Path(env.get("CARGO_HOME", Path.home() / ".cargo")).resolve()
    sysroot = subprocess.check_output(["rustc", "--print", "sysroot"], text=True).strip()
    env["CARGO_ENCODED_RUSTFLAGS"] = chr(31).join(
        token for src, dest in ((cargo, "/cargo"), (sysroot, "/rust"), (root, "/mediaforge"))
        for token in ("--remap-path-prefix", f"{src}={dest}")
    )
    subprocess.run(["wasm-pack", "build", "--target", "web", "--release", "--mode", "no-install",
                    "--out-dir", str(output), "--", "--locked", "--offline"], cwd=crate, env=env, check=True)
    spec = importlib.util.spec_from_file_location("mux_bundle", root / "tools/hls-browser-mux/bundle.py")
    bundler = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bundler)
    bundler.MANIFEST = crate / "Cargo.toml"
    files = {f"{name}.mjs": (output / f"{name}.js").read_bytes(),
             f"{name}_bg.wasm": (output / f"{name}_bg.wasm").read_bytes(),
             "DEPENDENCY-LICENSES.txt": bundler.notices().replace(b"browser MP4 mux", b"browser DASH planner", 1)}
    if re.search(rb"\beval\s*\(|\bnew\s+Function\s*\(", files[f"{name}.mjs"]):
        raise ValueError("Unexpected dynamic code in browser glue")
    wasm = files[f"{name}_bg.wasm"]
    if not wasm.startswith(b"\0asm\x01\0\0\0") or re.search(rb"(?:[A-Za-z]:\\|/home/|/Users/|/root/)[A-Za-z0-9_.-]{2,}", wasm):
        raise ValueError("Invalid WASM or build-machine paths")
    files["SHA256.txt"] = "".join(f"{hashlib.sha256(data).hexdigest()}  {name}\n"
                                 for name, data in sorted(files.items())).encode("ascii")
    if mode == "check":
        mismatch = [name for name, data in files.items() if (vendor / name).read_bytes() != data]
        if mismatch:
            raise ValueError(f"Non reproducible files: {mismatch}")
    else:
        vendor.mkdir(exist_ok=True)
        for artifact, data in files.items():
            (vendor / artifact).write_bytes(data)
    print(f"DASH planner verified: {len(files)} files, {len(wasm)} WASM bytes")

if __name__ == "__main__":
    main(sys.argv[1], Path(sys.argv[2]).resolve())


