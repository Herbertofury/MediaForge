#!/usr/bin/env bash
# Only run real installs on GitHub's ephemeral Linux runner.
set -euo pipefail

retry_apt() {
  local log status delay
  log=$(mktemp)
  for delay in 0 8 25; do
    if ((delay)); then
      printf 'Retrying the verified package archive after %s seconds.\n' "$delay"
      sleep "$delay"
    fi
    if "$@" >"$log" 2>&1; then
      cat "$log"
      rm -f -- "$log"
      return 0
    else
      status=$?
      cat "$log" >&2
    fi
    # Retry synchronization/transient index failures only. Signature,
    # certificate, repository authorization and unrelated errors still fail.
    if ! grep -Eqi 'File has unexpected size|Hash Sum mismatch|Mirror sync in progress|Temporary failure resolving' "$log" ||
       grep -Eqi 'NO_PUBKEY|not signed|invalid signature|certificate verification failed|401 Unauthorized|403 Forbidden' "$log"; then
      break
    fi
  done
  rm -f -- "$log"
  return "$status"
}

use_official_archive() {
  for source in /etc/apt/sources.list /etc/apt/sources.list.d/ubuntu.sources; do
    if test -f "$source"; then
      sudo sed -Ei '/^(URIs:|deb )/s@(mirror\+file:/etc/apt/apt-mirrors\.txt|https?://[a-z0-9-]+\.ec2\.archive\.ubuntu\.com/ubuntu/?)([[:space:]]|$)@https://archive.ubuntu.com/ubuntu/\2@g' "$source"
    fi
  done
}

verify_chromium() {
  node --input-type=module <<'JS'
import { chromium } from 'playwright';
for (const opts of [{channel:'chromium'}, {}]) {
  const browser=await chromium.launch({...opts,headless:true,timeout:15000});
  try {
    const page=await browser.newPage();
    await page.setContent('<title>MediaForge fixture browser</title>');
    if(await page.title()!=='MediaForge fixture browser')throw Error('Pinned Chromium did not render');
  } finally {await browser.close();}
}
JS
}

main() {
  if [[ "${GITHUB_ACTIONS:-}" != true || "${RUNNER_OS:-}" != Linux ]]; then
    echo 'Use this setup only on the disposable GitHub Linux runner.' >&2
    return 1
  fi
  # Download the exact Playwright browser version; do not substitute a
  # preinstalled browser or weaken the later packaged extension checks.
  npx playwright install chromium
  if verify_chromium; then
    echo 'Pinned Chromium and headless shell booted with runner libraries.'
  else
    use_official_archive
    retry_apt npx playwright install-deps chromium
    verify_chromium
    echo 'Pinned Chromium and headless shell booted after verified dependency installation.'
  fi

  if ! command -v ffmpeg >/dev/null || ! command -v ffprobe >/dev/null; then
    use_official_archive
    retry_apt sudo apt-get -q -o APT::Update::Error-Mode=any update
    retry_apt sudo apt-get install -y --no-install-recommends ffmpeg
  fi
  ffmpeg -version | sed -n '1p'
  ffprobe -version | sed -n '1p'
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi

