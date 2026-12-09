"""Review a Violentmonkey ZIP, or convert its original scripts into an inactive backup."""
import argparse
from base64 import b64encode
from hashlib import sha256
import io
import json
from pathlib import Path
import re
import stat
import subprocess
import sys
import unicodedata
import zipfile

ROOT = Path(__file__).resolve().parent.parent
ARCHIVE_LIMIT = 4 * 1024 * 1024
ENTRY_LIMIT = 256 * 1024
MAX_ENTRIES = 48
WORKSHOP_MAX_COPIES = 12
TOTAL_LIMIT = 6 * 1024 * 1024
VM_ESCAPE = re.compile(r'[-/:*?"<>|%\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]')

# Static JS only: archive entries are supplied via stdin as JSON data.
HEADER_HELPER = """
import {readFileSync} from 'node:fs';
import {inspectUserscriptMetadata} from './src/workshop/script-metadata.js';
const sources = JSON.parse(readFileSync(0, 'utf8'));
process.stdout.write(JSON.stringify(sources.map(source => {
  const {status,fields} = inspectUserscriptMetadata(source);
  return status === 'ok' && fields.name?.length === 1
    ? [fields.namespace?.[0] || '', fields.name[0], fields.version?.[0] || ''] : null;
})));
"""


def unique_pairs(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError("Duplicate manifest key")
        obj[key] = value
    return obj


def bad_constant(_):
    raise ValueError("Invalid manifest number")


def dict_field(obj, name, default=None):
    value = obj.get(name, default)
    if not isinstance(value, dict):
        raise ValueError(f"Expected an object for {name}")
    return value


def vm_uri(namespace, name):
    return VM_ESCAPE.sub(lambda m: f"-{ord(m[0]):02x}", f"{namespace}\n{name}\n")


def read_entry(archive, item):
    with archive.open(item) as source:
        data = source.read(item.file_size + 1)
    if len(data) != item.file_size:
        raise ValueError("Incomplete archive entry")
    return data


def inspect_backup(path):
    with path.open("rb") as source:
        raw = source.read(ARCHIVE_LIMIT + 1)
    if not raw or len(raw) > ARCHIVE_LIMIT:
        raise ValueError("Backup must be at most 4 MiB")
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        infos = archive.infolist()
        if not 2 <= len(infos) <= MAX_ENTRIES:
            raise ValueError("Backup entry count outside the dry-run budget")
        index, normalized = {}, set()
        total = 0
        for item in infos:
            n = item.orig_filename
            norm = unicodedata.normalize("NFKC", n).casefold()
            if (not n or n != item.filename or len(n) > 240 or
                    any(ord(c) < 32 or c in '/\\:' for c in norm) or norm in (".", "..") or
                    item.is_dir() or stat.S_IFMT(item.external_attr >> 16) not in (0, stat.S_IFREG)):
                raise ValueError("Unsupported archive item (only regular root files are reviewed)")
            if norm in normalized or item.flag_bits & 1:
                raise ValueError("Duplicate or encrypted archive item")
            if item.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                raise ValueError("Unsupported compression")
            normalized.add(norm)
            index[n] = item
            total += item.file_size
            if item.file_size > ENTRY_LIMIT or total > TOTAL_LIMIT:
                raise ValueError("Backup exceeds the expanded dry-run budget")
        marker = index.get("violentmonkey")
        if marker is None:
            raise ValueError("No Violentmonkey backup manifest")
        package = json.loads(read_entry(archive, marker).decode("utf-8-sig"),
                             object_pairs_hook=unique_pairs, parse_constant=bad_constant)
        if not isinstance(package, dict):
            raise ValueError("Expected a Violentmonkey manifest object")
        scripts = dict_field(package, "scripts")
        values = dict_field(package, "values", {})
        filenames = [n for n in index if n.endswith(".user.js")]
        if not filenames or {n[:-8] for n in filenames} != set(scripts):
            raise ValueError("Script files do not match manifest records exactly")
        other_entries = len(index) - len(filenames) - 1
        code = [read_entry(archive, index[n]) for n in filenames]
        headers = subprocess.run(
            ["node", "--input-type=module", "-e", HEADER_HELPER], cwd=ROOT,
            input=json.dumps([entry.decode("utf-8-sig") for entry in code]).encode("ascii"),
            capture_output=True, check=True, timeout=12,
        )
        parsed = json.loads(headers.stdout)
        if len(parsed) != len(filenames) or any(not item for item in parsed):
            raise ValueError("A script header is missing or ambiguous")
        records = []
        seen_uri = set()
        for filename, code_bytes, (ns, name, version) in zip(filenames, code, parsed):
            key = vm_uri(ns, name)
            if key in seen_uri:
                raise ValueError("Duplicate script identity")
            seen_uri.add(key)
            entry = scripts[filename[:-8]]
            if not isinstance(entry, dict):
                raise ValueError("Invalid script record")
            config = dict_field(entry, "config")
            custom = dict_field(entry, "custom", {})
            position = entry.get("position")
            if type(position) is not int or position < 0:
                raise ValueError("Invalid script order")
            enabled = config.get("enabled")
            if type(enabled) is not int or enabled not in (0, 1):
                raise ValueError("Invalid input enabled state")
            store = values.get(key)
            if key in values and not isinstance(store, dict):
                raise ValueError("Invalid script values record")
            records.append({
                "filename": filename, "name": name, "namespace": ns, "version": version,
                "sourceSha256": sha256(code_bytes).hexdigest(), "sourceBytes": len(code_bytes),
                "sourceEnabled": bool(enabled), "active": False, "position": position,
                "customFields": sorted(k for k, v in custom.items() if k != "pathMap" and
                                       v is not None and v != [] and v != {}),
                "storage": ("included" if store else "empty") if key in values else
                           ("not-recorded" if "values" in package else "omitted"),
                "storedValueCount": len(store) if isinstance(store, dict) else None,
            })
        unresolved = len(set(values) - seen_uri)
        fields = sorted(set(package) - {"scripts", "values"})
        report = {
            "format": "violentmonkey-zip", "mode": "dry-run", "writes": 0,
            "archiveSha256": sha256(raw).hexdigest(),
            "nonScriptEntriesNotReviewed": other_entries,
            "ignoredManifestSections": fields, "unmatchedValueRecords": unresolved,
            "scripts": sorted(records, key=lambda row: (row["position"], row["filename"])),
        }
        return report, dict(zip(filenames, code))


def dry_run(path):
    return inspect_backup(path)[0]


def inactive_backup(path):
    report, originals = inspect_backup(path)
    if len(originals) > WORKSHOP_MAX_COPIES:
        raise ValueError("The Workshop can hold up to 12 scripts; no partial backup was converted")
    copies = [{"sha256": row["sourceSha256"],
               "base64": b64encode(originals[row["filename"]]).decode("ascii")}
              for row in report["scripts"]]
    return {"format": "mediaforge-inactive-library", "version": 1, "files": copies}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("backup", type=Path)
    parser.add_argument("--inactive-backup", type=Path, metavar="NEW_JSON",
                        help="write a new scripts-only Workshop backup with no settings or values")
    args = parser.parse_args()
    try:
        if args.inactive_backup:
            output = json.dumps(inactive_backup(args.backup), separators=(",", ":")).encode("ascii")
            with args.inactive_backup.open("xb") as target:
                target.write(output)
            print(f"Wrote {args.inactive_backup}. No scripts were installed.")
        else:
            print(json.dumps(dry_run(args.backup), ensure_ascii=True, indent=2))
    except (OSError, ValueError, RecursionError, RuntimeError, zipfile.BadZipFile,
            subprocess.SubprocessError) as error:
        parser.exit(2, f"Not reviewed: {error}\n")


if __name__ == "__main__":
    main()
