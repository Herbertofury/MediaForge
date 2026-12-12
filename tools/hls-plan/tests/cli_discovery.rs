use std::{
    io::Read,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

fn run_with_open_stdin(args: &[&str]) -> (std::process::ExitStatus, String, String) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_mediaforge-hls-plan"))
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let input = child.stdin.take().unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            panic!("{args:?} waited for stdin or did not exit");
        }
        thread::sleep(Duration::from_millis(8));
    };
    drop(input);
    let mut out = String::new();
    let mut err = String::new();
    child
        .stdout
        .take()
        .unwrap()
        .read_to_string(&mut out)
        .unwrap();
    child
        .stderr
        .take()
        .unwrap()
        .read_to_string(&mut err)
        .unwrap();
    (status, out, err)
}

#[test]
fn help_and_version_are_immediate_and_feature_accurate() {
    let (status, out, err) = run_with_open_stdin(&["--help"]);
    assert!(status.success() && err.is_empty(), "{err}");
    assert!(out.contains("Usage: mediaforge-hls-plan"));
    assert!(out.contains("--inspect-dash") && out.contains("--assemble-ts"));
    for fetch in [
        "--fetch-clear-ts",
        "--fetch-clear-fmp4",
        "--fetch-clear-fmp4-mp4",
        "--fetch-clear-dash",
    ] {
        assert_eq!(out.contains(fetch), cfg!(feature = "fetch"), "{fetch}");
    }
    let (status, out, err) = run_with_open_stdin(&["--version"]);
    assert!(status.success() && err.is_empty(), "{err}");
    assert_eq!(
        out.trim(),
        concat!("mediaforge-hls-plan ", env!("CARGO_PKG_VERSION"))
    );
}

#[test]
fn machine_capabilities_do_not_advertise_unavailable_features_or_require_input() {
    let (status, out, err) = run_with_open_stdin(&["--capabilities"]);
    assert!(status.success() && err.is_empty(), "{err}");
    assert!(out.contains("\"schema\":1") && out.contains("\"kind\":\"capabilities\""));
    assert!(out.contains("\"inspect-dash\""));
    assert!(out.contains(if cfg!(feature = "fetch") {
        "\"fetch\":true"
    } else {
        "\"fetch\":false"
    }));
    assert_eq!(
        out.contains("\"fetch-clear-fmp4-mp4\""),
        cfg!(feature = "fetch")
    );
    let (status, out, err) = run_with_open_stdin(&["--help", "unexpected"]);
    assert_eq!(status.code(), Some(2));
    assert!(out.is_empty() && err.contains("Usage: mediaforge-hls-plan"));
}
