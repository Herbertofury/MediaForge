#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
exec python3 -B "$ROOT/tools/package.py" "${1:-$ROOT/artifacts/release}" "${2:-HEAD}" "${@:3}"
