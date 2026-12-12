#!/usr/bin/env bash
# Verify the exact runner-local build and workflow attempt before any browser runs.
set -euo pipefail
[[ $# -eq 0 || ( $# -eq 1 && "$1" == --rebuild ) ]]
[[ "${TESTED_RUN_ID:-}" =~ ^[1-9][0-9]*$ && "${TESTED_RUN_ATTEMPT:-}" =~ ^[1-9][0-9]*$ ]]
[[ "$TESTED_RUN_ID" == "${GITHUB_RUN_ID:-}" && "$TESTED_RUN_ATTEMPT" == "${GITHUB_RUN_ATTEMPT:-}" ]]
[[ "${TESTED_SOURCE:-}" =~ ^[a-f0-9]{40}$ && "${TESTED_CHECKSUMS:-}" =~ ^[a-f0-9]{64}$ ]]
[[ "$(git rev-parse HEAD)" == "$TESTED_SOURCE" ]]
if [[ "${1:-}" == --rebuild ]]; then
  [[ ! -e artifacts/release && ! -L artifacts/release ]]
  bash tools/package.sh artifacts/release HEAD
fi
cd artifacts/release
shopt -s nullglob
files=(*-SHA256.txt)
[[ "${#files[@]}" == 1 ]]
[[ "$(sha256sum "${files[0]}" | cut -d ' ' -f 1)" == "$TESTED_CHECKSUMS" ]]
sha256sum -c "${files[0]}"
for archive in *.zip; do unzip -tqq "$archive"; done
