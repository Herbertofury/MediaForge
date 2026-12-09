#!/usr/bin/env bash
# Refuse a different checkout, artifact attempt, or package before any browser runs.
set -euo pipefail
[[ "${TESTED_SOURCE:-}" =~ ^[a-f0-9]{40}$ && "${TESTED_CHECKSUMS:-}" =~ ^[a-f0-9]{64}$ ]]
[[ "$(git rev-parse HEAD)" == "$TESTED_SOURCE" ]]
cd artifacts/release
shopt -s nullglob
files=(*-SHA256.txt)
[[ "${#files[@]}" == 1 ]]
[[ "$(sha256sum "${files[0]}" | cut -d ' ' -f 1)" == "$TESTED_CHECKSUMS" ]]
sha256sum -c "${files[0]}"
for archive in *.zip; do unzip -tqq "$archive"; done
