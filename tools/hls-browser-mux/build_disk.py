"""Build the disk-enabled candidate with a locally materialized pinned upstream overlay."""
import os
import shutil
import subprocess
import sys
from pathlib import Path
import tomllib

sys.dont_write_bytecode=True
from build import CRATE, PACK, ROOT, RUST, output
from prepare_disk import CHECKSUM, VERSION, prepare

def main(out):
    if not output("rustc", "--version").startswith(RUST) or output("wasm-pack", "--version") != PACK:
        raise ValueError("Use the pinned Rust and wasm-pack versions")
    build=out.parent/(out.name+"-source")
    build.mkdir(exist_ok=False)
    upstream=build/"upstream"
    prepare(upstream)
    shutil.copytree(CRATE/"src",build/"src")
    lib=build/"src/lib.rs"
    lib.write_text(lib.read_text(encoding="utf8")+"\nmod disk;\n",encoding="utf8",newline="\n")
    source=CRATE/"disk-worker.rs"
    shutil.copyfile(source,build/"src"/"disk.rs")
    lock=(CRATE/"Cargo.lock").read_text(encoding="utf8")
    old=(f'name = "hls-transmux"\nversion = "{VERSION}"\n'
         f'source = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "{CHECKSUM}"\n')
    if lock.count(old)!=1:
        raise ValueError("Registry library lock identity has changed")
    lock=lock.replace(old,f'name = "hls-transmux"\nversion = "{VERSION}"\n')
    package='name = "mediaforge-hls-browser-mux"'
    first, rest=lock.split(package,1)
    if '\n "hls-transmux",\n' not in rest:
        raise ValueError("Locked browser package dependency record has changed")
    lock=first+package+rest.replace('\n "hls-transmux",\n','\n "hls-transmux",\n "tokio",\n',1)
    tomllib.loads(lock)
    (build/"Cargo.lock").write_text(lock,encoding="utf8",newline="\n")
    manifest=(CRATE/"Cargo.toml").read_text(encoding="utf8")
    original='hls-transmux = { version = "=0.10.0", default-features = false }'
    if manifest.count(original)!=1:
        raise ValueError("Upstream browser dependency has changed")
    manifest=manifest.replace(original,'hls-transmux = { path = "upstream", default-features = false }\n'
                              'tokio = { version = "1", default-features = false, features = ["io-util"] }')
    (build/"Cargo.toml").write_text(manifest,encoding="utf8",newline="\n")
    cargo_home=Path(os.environ.get("CARGO_HOME", Path.home()/".cargo")).resolve()
    mappings=((cargo_home,"/cargo"),(output("rustc","--print","sysroot"),"/rust"),(build,"/mediaforge"))
    env=os.environ.copy()
    env["CARGO_ENCODED_RUSTFLAGS"]=chr(31).join(
        x for src,dest in mappings for x in ("--remap-path-prefix",f"{src}={dest}"))
    subprocess.run(["wasm-pack","build","--target","web","--release","--mode","no-install",
                    "--out-dir",str(out),"--","--locked","--offline"],cwd=build,env=env,check=True)

if __name__=="__main__":
    main(Path(sys.argv[1]).resolve())
