#!/usr/bin/env python3
"""Bind the exact packaged runtime roles across CI operating systems.

Compare names, lengths and SHA-256 of uncompressed, CRC-checked entries.
The existing Ubuntu archive byte seals remain separate and unchanged.
"""
import argparse
import hashlib
import json
import re
from pathlib import Path
from zipfile import ZipFile


def verify(archive, expected=None, destination=None):
    with ZipFile(archive) as package:
        entries = package.infolist()
        names = [entry.filename for entry in entries]
        if (not 1 <= len(entries) <= 512 or "manifest.json" not in names
                or len({name.casefold() for name in names}) != len(names)
                or any(not re.fullmatch(r"[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*(?:/[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*)*", name)
                       for name in names)
                or any(entry.external_attr >> 16 != 0o100644 for entry in entries)
                or sum(entry.file_size for entry in entries) > 128 * 1024 * 1024):
            raise ValueError("Unexpected Chromium runtime role inventory")
        rows = []
        for entry in sorted(entries, key=lambda item: item.filename):
            with package.open(entry) as data:
                rows.append([entry.filename, entry.file_size, hashlib.file_digest(data, "sha256").hexdigest()])
        digest = hashlib.sha256(json.dumps(rows, separators=(",", ":")).encode("ascii")).hexdigest()
        if expected is not None and digest != expected:
            raise ValueError("Chromium runtime payload differs from the same-attempt package")
        if destination is not None:
            destination.mkdir(exist_ok=False)
            package.extractall(destination)
        return digest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--expect")
    parser.add_argument("--extract", type=Path)
    args = parser.parse_args()
    if args.extract is not None and not re.fullmatch(r"[a-f0-9]{64}", args.expect or ""):
        parser.error("extraction requires an exact expected SHA-256")
    try:
        print(verify(args.archive, args.expect, args.extract))
    except (OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
