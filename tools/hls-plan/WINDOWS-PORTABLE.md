# MediaForge Native for Windows x64

This optional portable command-line downloader is separate from the MediaForge
browser extension. Extract the ZIP to a folder you control. There is no
installer, service, administrator requirement, or browser connection. The
executable does not require Rust, Python, or Cargo to run.

From PowerShell in the extracted folder:

    .\mediaforge-hls-plan.exe --help
    .\mediaforge-hls-plan.exe --version
    .\mediaforge-hls-plan.exe --capabilities

To inspect a local HLS master without making any requests:

    Get-Content -Raw .\master.m3u8 | .\mediaforge-hls-plan.exe

To save a supported, authorized clear HLS stream with in-band audio, supply the
known playlist URL on stdin. The destination must be new:

    'https://media.example.org/master.m3u8' | .\mediaforge-hls-plan.exe --fetch-clear-fmp4 .\original.mp4

Some sources deliver independent video and audio tracks. The split HLS and
DASH commands need an explicitly named, absolute path to your own trusted
FFmpeg executable; FFmpeg is not bundled. These paths copy local tracks
without re-encoding, and do not pass browser credentials or remote URLs to
FFmpeg. If the stream is incomplete, protected, or unsupported, the tool
will refuse it rather than silently save a lower-quality substitute.

The ZIP SHA-256 is supplied with the release. BUILD-RECEIPT.json ties the
binary and its dependencies to its exact source. License notices are in
licenses/. This preview has no automatic browser or provider account access.
