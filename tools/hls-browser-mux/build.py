"""Build the locked browser module without embedding the build machine's paths."""
import os
import subprocess
import sys
from pathlib import Path

CRATE = Path(__file__).resolve().parent
ROOT = CRATE.parents[1]
RUST = "rustc 1.99.0 "
PACK = "wasm-pack 0.14.0"

def output(*args):
    return subprocess.check_output(args, encoding="utf-8").strip()

def main(destination):
    if not output("rustc", "--version").startswith(RUST) or output("wasm-pack", "--version") != PACK:
        raise ValueError("Use Rust 1.99.0 and wasm-pack 0.14.0 for the pinned reproduction")
    cargo_home = Path(os.environ.get("CARGO_HOME", Path.home() / ".cargo")).resolve()
    mappings = ((cargo_home, "/cargo"), (output("rustc", "--print", "sysroot"), "/rust"), (ROOT, "/mediaforge"))
    env = os.environ.copy()
    env["CARGO_ENCODED_RUSTFLAGS"] = chr(31).join(
        value for src, dest in mappings for value in ("--remap-path-prefix", f"{src}={dest}")
    )
    subprocess.run(["wasm-pack", "build", "--target", "web", "--release",
                    "--mode", "no-install", "--out-dir", str(destination), "--", "--locked", "--offline"],
                   cwd=CRATE, env=env, check=True)

if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
