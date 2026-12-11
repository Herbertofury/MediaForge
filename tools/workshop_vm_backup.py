"""Review a Violentmonkey ZIP, or convert manager originals into an inactive backup."""
import argparse
from base64 import b64decode, b64encode
from collections import Counter
from contextlib import contextmanager
import errno
from hashlib import sha256
import io
import json
import os
from pathlib import Path
from urllib.parse import urlsplit
import re
import stat
import subprocess
import sys
import tempfile
import unicodedata
import zipfile

ROOT = Path(__file__).resolve().parent.parent
ARCHIVE_LIMIT = 4 * 1024 * 1024
ENTRY_LIMIT = 256 * 1024
MAX_ENTRIES = 512
WORKSHOP_MAX_COPIES = 120
VERSION_ONE_MAX_COPIES = 12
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


@contextmanager
def reviewed_archive(path, *, grouped=False):
    with path.open("rb") as source:
        raw = source.read(ARCHIVE_LIMIT + 1)
    if not raw or len(raw) > ARCHIVE_LIMIT:
        raise ValueError("Backup must be at most 4 MiB")
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        infos = archive.infolist()
        if len(infos) < 2:
            raise ValueError("Backup entry count outside the dry-run budget")
        if len(infos) > MAX_ENTRIES:
            raise ValueError(f"ZIP exceeds the {MAX_ENTRIES}-entry limit (folders and companion files count). "
                             "Workshop has the same limit. Use a smaller backup if available. No output was written.")
        index, normalized = {}, set()
        total = 0
        for item in infos:
            n = item.orig_filename
            parts = n.removesuffix("/").split("/") if grouped else [n]
            folded = [unicodedata.normalize("NFKC", part).casefold() for part in parts]
            is_dir = item.is_dir()
            allowed_kinds = (0, stat.S_IFDIR) if is_dir else (0, stat.S_IFREG)
            if (not n or n != item.filename or len(n) > 240 or
                    (grouped and (len(parts) != (1 if is_dir else 2) or (is_dir and item.file_size))) or
                    (not grouped and is_dir) or stat.S_IFMT(item.external_attr >> 16) not in allowed_kinds or
                    any(part in ("", ".", "..") or any(ord(c) < 32 or c in '/\\:' for c in part)
                        for part in folded)):
                raise ValueError("Unsupported grouped archive item" if grouped else
                                 "Unsupported archive item (only regular root files are reviewed)")
            norm = "/".join(folded)
            if norm in normalized or item.flag_bits & 1:
                raise ValueError("Duplicate or encrypted archive item")
            if item.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                raise ValueError("Unsupported compression")
            normalized.add(norm)
            index[n] = item
            total += item.file_size
            if item.file_size > ENTRY_LIMIT or total > TOTAL_LIMIT:
                raise ValueError("Backup exceeds the expanded dry-run budget")
        yield raw, archive, index


def review_headers(code):
    headers = subprocess.run(
        ["node", "--input-type=module", "-e", HEADER_HELPER], cwd=ROOT,
        input=json.dumps([entry.decode("utf-8-sig") for entry in code]).encode("ascii"),
        capture_output=True, check=True, timeout=12,
    )
    parsed = json.loads(headers.stdout)
    if len(parsed) != len(code) or any(not item for item in parsed):
        raise ValueError("A script header is missing or ambiguous")
    return parsed


def inspect_backup(path):
    with reviewed_archive(path) as (raw, archive, index):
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
        if len(filenames) > WORKSHOP_MAX_COPIES:
            raise ValueError(f"Expected at most {WORKSHOP_MAX_COPIES} originals")
        if not filenames or {n[:-8] for n in filenames} != set(scripts):
            raise ValueError("Script files do not match manifest records exactly")
        other_entries = len(index) - len(filenames) - 1
        code = [read_entry(archive, index[n]) for n in filenames]
        parsed = review_headers(code)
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


def scriptcat_originals(path):
    with reviewed_archive(path) as (_, archive, index):
        if "scriptcat-config.json" not in index or "violentmonkey" in index:
            raise ValueError("Choose an unambiguous ScriptCat local backup with its config marker")
        source_names = sorted(name for name in index if name.endswith(".user.js"))
        if not 1 <= len(source_names) <= WORKSHOP_MAX_COPIES:
            raise ValueError(f"Choose a ScriptCat backup with between 1 and {WORKSHOP_MAX_COPIES} scripts")
        for name in source_names:
            prefix = name[:-8]
            if not prefix or prefix + ".options.json" not in index or prefix + ".storage.json" not in index:
                raise ValueError("A ScriptCat script does not have matching options and storage entries")
        # The companion filenames identify the layout. Their contents, config,
        # subscriptions, resources and stored values are never read.
        originals = [read_entry(archive, index[name]) for name in source_names]
        identities = [(namespace, name) for namespace, name, _ in review_headers(originals)]
        if len(set(identities)) != len(identities):
            raise ValueError("Duplicate script identity")
        return originals


def greasemonkey_originals(path):
    """Select only the primary file identified by a Greasemonkey 4 export."""
    with reviewed_archive(path, grouped=True) as (_, archive, index):
        groups = {}
        for name, item in index.items():
            folder, _, filename = name.partition("/")
            members = groups.setdefault(folder, {})
            if filename:
                members[filename] = item
        if not 1 <= len(groups) <= WORKSHOP_MAX_COPIES:
            raise ValueError(f"Choose a Greasemonkey backup with between 1 and {WORKSHOP_MAX_COPIES} scripts")
        originals = []
        fallback_names = []
        folder_ids = set()
        for folder, members in groups.items():
            normalized_folder = unicodedata.normalize("NFKC", folder).casefold()
            if normalized_folder in folder_ids:
                raise ValueError("Duplicate Greasemonkey folder identity")
            folder_ids.add(normalized_folder)
            marker = members.get(".gm.json")
            if marker is None:
                raise ValueError("A Greasemonkey script folder is missing .gm.json")
            details = json.loads(read_entry(archive, marker).decode("utf-8-sig"),
                                 object_pairs_hook=unique_pairs, parse_constant=bad_constant)
            if not isinstance(details, dict) or type(details.get("enabled")) is not bool:
                raise ValueError("Invalid Greasemonkey script details")
            url = details.get("downloadUrl")
            if url is None:
                # A locally created script has no source URL. Do not guess if
                # a dependency, resource or icon also looks like a userscript.
                choices = [name for name in members if name.endswith(".user.js")]
                if len(choices) != 1:
                    raise ValueError("A local Greasemonkey primary script is ambiguous")
                name = choices[0]
                fallback_names.append((len(originals), name))
            elif isinstance(url, str) and url and not any(ord(c) < 32 for c in url):
                name = urlsplit(url).path.rsplit("/", 1)[-1]
                if not name.endswith(".user.js") or name not in members:
                    raise ValueError("A Greasemonkey primary script does not match its export URL")
            else:
                raise ValueError("Invalid Greasemonkey export URL")
            file_map = members.get(".files.json")
            mapped = {}
            if file_map is not None:
                mapped = json.loads(read_entry(archive, file_map).decode("utf-8-sig"),
                                    object_pairs_hook=unique_pairs, parse_constant=bad_constant)
                if not isinstance(mapped, dict) or not all(isinstance(v, str) for v in mapped.values()):
                    raise ValueError("Invalid Greasemonkey resource map")
            primary_path = folder + "/" + name
            if primary_path in mapped.values() or details.get("iconFilename") == primary_path:
                raise ValueError("A Greasemonkey primary script overlaps a companion file")
            originals.append(read_entry(archive, members[name]))
        headers = review_headers(originals)
        for index, filename in fallback_names:
            if filename != headers[index][1] + ".user.js":
                raise ValueError("A local Greasemonkey filename does not match its script")
        identities = [(namespace, name) for namespace, name, _ in headers]
        if len(set(identities)) != len(identities):
            raise ValueError("Duplicate script identity")
        return originals


def tampermonkey_json_originals(path):
    with path.open("rb") as source:
        raw = source.read(ARCHIVE_LIMIT + 1)
    if not raw or len(raw) > ARCHIVE_LIMIT:
        raise ValueError("Tampermonkey JSON backup must be at most 4 MiB")
    data = json.loads(raw.decode("utf-8-sig"), object_pairs_hook=unique_pairs,
                      parse_constant=bad_constant)
    if not isinstance(data, dict) or data.get("version") != "1":
        raise ValueError("Expected Tampermonkey File export version 1 (JSON, not ZIP)")
    scripts = data.get("scripts")
    if not isinstance(scripts, list) or not 1 <= len(scripts) <= WORKSHOP_MAX_COPIES:
        raise ValueError(f"Choose a Tampermonkey File export with between 1 and {WORKSHOP_MAX_COPIES} scripts")
    originals = []
    # Offline data only: nested dependency sources, settings, grants and
    # activation state are never promoted into the output.
    for record in scripts:
        encoded = record.get("source") if isinstance(record, dict) else None
        if not isinstance(encoded, str) or not 1 <= len(encoded) <= ((ENTRY_LIMIT + 2) // 3) * 4:
            raise ValueError("Missing or oversized Tampermonkey script source")
        try:
            blob = b64decode(encoded, validate=True)
        except ValueError:
            raise ValueError("Invalid Tampermonkey source Base64") from None
        if not blob or len(blob) > ENTRY_LIMIT or b64encode(blob).decode("ascii") != encoded:
            raise ValueError("Invalid or noncanonical Tampermonkey source Base64")
        originals.append(blob)
    headers = review_headers(originals)
    identities = [(namespace, name) for namespace, name, _ in headers]
    if len(set(identities)) != len(identities):
        raise ValueError("Duplicate script identity")
    return originals


FIREMONKEY_HELPER = '''
import {readFileSync} from 'node:fs';
import {previewInactiveBackup} from './src/workshop/local-library.mjs';
try {
  const result=await previewInactiveBackup(new Blob([readFileSync(0)]));
  if(result.source!=='firemonkey')throw Error('Expected a FireMonkey Settings export.');
  process.stdout.write(JSON.stringify({omittedStyles:result.omittedStyles,
    sources:result.copies.map(row=>Buffer.from(row.bytes).toString('base64'))}));
} catch(error) {
  process.stdout.write(JSON.stringify({error:String(error?.message||'Invalid FireMonkey settings backup.').slice(0,180)}));
}
'''


def firemonkey_json_originals(path):
    with path.open('rb') as source:
        raw = source.read(ARCHIVE_LIMIT + 1)
    if not raw or len(raw) > ARCHIVE_LIMIT:
        raise ValueError('FireMonkey JSON backup must be at most 4 MiB')
    # Same offline parser used in the browser worker. Data goes to stdin,
    # never into the static trusted module source or command arguments.
    checked = subprocess.run(
        ['node', '--input-type=module', '-e', FIREMONKEY_HELPER], input=raw,
        cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=15, check=True,
    )
    data = json.loads(checked.stdout)
    if not isinstance(data, dict):
        raise ValueError('Invalid FireMonkey review receipt')
    if isinstance(data.get('error'), str):
        raise ValueError(data['error'])
    sources, omitted = data.get('sources'), data.get('omittedStyles')
    if (not isinstance(sources, list) or not 1 <= len(sources) <= WORKSHOP_MAX_COPIES or
            type(omitted) is not int or not 0 <= omitted <= WORKSHOP_MAX_COPIES - len(sources)):
        raise ValueError('Invalid FireMonkey review receipt')
    originals = [b64decode(item, validate=True) for item in sources]
    if any(not 1 <= len(blob) <= ENTRY_LIMIT for blob in originals):
        raise ValueError('Invalid FireMonkey original size')
    return originals, omitted


def inactive_backup(path, manager="violentmonkey", *, notices=None):
    if manager == "tampermonkey-json":
        code = tampermonkey_json_originals(path)
    elif manager == "firemonkey-json":
        code, omitted = firemonkey_json_originals(path)
        if notices is not None and omitted:
            notices.append(f"Skipped {omitted} userstyle {'entry' if omitted == 1 else 'entries'}; only userscripts were copied.")
    elif manager == "greasemonkey":
        code = greasemonkey_originals(path)
    elif manager == "scriptcat":
        code = scriptcat_originals(path)
    elif manager == "violentmonkey":
        report, originals = inspect_backup(path)
        code = [originals[row["filename"]] for row in report["scripts"]]
    else:
        raise ValueError("Unknown manager backup format")
    if len(code) > WORKSHOP_MAX_COPIES:
        raise ValueError(f"The Workshop can hold up to {WORKSHOP_MAX_COPIES} scripts; no partial backup was converted")
    copies = [{"sha256": sha256(source).hexdigest(),
               "base64": b64encode(source).decode("ascii")} for source in code]
    version = 2 if len(copies) > VERSION_ONE_MAX_COPIES else 1
    return {"format": "mediaforge-inactive-library", "version": version, "files": copies}

def expected_inventory(path):
    """Read a bounded, filename-free manifest of exact original bytes."""
    limit = WORKSHOP_MAX_COPIES * 66  # 64 ASCII hex bytes plus optional CRLF.
    with path.open("rb") as file:
        data = file.read(limit + 1)
    if not data or len(data) > limit:
        raise ValueError(f"Choose an inventory with 1 to {WORKSHOP_MAX_COPIES} SHA-256 fingerprints")
    lines = data.replace(b"\r\n", b"\n").removesuffix(b"\n").split(b"\n")
    if not 1 <= len(lines) <= WORKSHOP_MAX_COPIES or any(
            not re.fullmatch(rb"[a-fA-F0-9]{64}", line) for line in lines):
        raise ValueError("Inventory must contain one SHA-256 fingerprint per line, with no filenames")
    hashes = Counter(line.decode("ascii").lower() for line in lines)
    if len(hashes) != len(lines):
        raise ValueError("Inventory contains duplicate fingerprints")
    return hashes


def write_new_backup(path, contents):
    """Publish complete bytes without replacing an existing destination."""
    if os.path.lexists(path):
        raise FileExistsError(errno.EEXIST, "Backup already exists", path)
    staged = None
    published = False
    try:
        # Same directory keeps the commit on one filesystem. Do not open
        # the requested output until an independently staged file is complete.
        with tempfile.NamedTemporaryFile(mode="wb", dir=path.parent,
                                         prefix=".mediaforge-", suffix=".part", delete=False) as target:
            staged = Path(target.name)
            if target.write(contents) != len(contents):
                raise OSError("Incomplete staged backup write")
            target.flush()
            os.fsync(target.fileno())
        if os.name == "nt":
            # On Windows os.rename fails if the destination already exists.
            os.rename(staged, path)
        else:
            # POSIX rename overwrites; a new hard link does not.
            try:
                os.link(staged, path)
            except OSError as error:
                if error.errno in (errno.EOPNOTSUPP, errno.ENOSYS, errno.EXDEV):
                    raise OSError("Choose a local output folder that supports atomic backup saves") from error
                raise
        published = True
    finally:
        if staged is not None:
            try:
                staged.unlink(missing_ok=True)
            except OSError:
                state = "Backup saved" if published else "Backup not saved"
                print(f"{state}; could not remove temporary file {staged}.", file=sys.stderr)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("backup", type=Path)
    parser.add_argument("--manager", choices=("violentmonkey", "scriptcat", "greasemonkey", "tampermonkey-json", "firemonkey-json"), default="violentmonkey")
    parser.add_argument("--inactive-backup", type=Path, metavar="NEW_JSON",
                        help="write a new scripts-only Workshop backup with no settings or values")
    parser.add_argument("--expected-count", type=int, choices=range(1, WORKSHOP_MAX_COPIES + 1),
                        metavar=f"1..{WORKSHOP_MAX_COPIES}", help="require this many exported scripts before creating any output")
    parser.add_argument("--expected-sha256", type=Path, metavar="INVENTORY",
                        help="require exact original bytes from an independent one-SHA-256-per-line inventory")
    args = parser.parse_args()
    if args.expected_count is not None and args.inactive_backup is None:
        parser.error("--expected-count requires --inactive-backup")
    if args.expected_sha256 is not None and args.inactive_backup is None:
        parser.error("--expected-sha256 requires --inactive-backup")
    if args.manager != "violentmonkey" and not args.inactive_backup:
        parser.error("This manager is supported only with --inactive-backup")
    try:
        if args.inactive_backup:
            inventory = expected_inventory(args.expected_sha256) if args.expected_sha256 is not None else None
            notices = []
            backup = inactive_backup(args.backup, args.manager, notices=notices)
            count = len(backup["files"])
            if args.expected_count is not None and count != args.expected_count:
                raise ValueError(f"Expected {args.expected_count} scripts, found {count}. "
                                 "Check the source manager and export again. No output was written")
            if inventory is not None:
                found = Counter(row["sha256"] for row in backup["files"])
                if inventory != found:
                    missing, unexpected = (inventory - found).total(), (found - inventory).total()
                    raise ValueError(f"Originals do not match the inventory: {missing} missing, "
                                     f"{unexpected} unexpected. No output was written")
            output = json.dumps(backup, separators=(",", ":")).encode("ascii")
            write_new_backup(args.inactive_backup, output)
            print(f"Wrote {count} inactive originals to {args.inactive_backup}.")
            for notice in notices:
                print(notice)
            if inventory is not None:
                print(f"Verified all {count} SHA-256 fingerprints against the supplied inventory.")
            if args.manager == "scriptcat" and args.expected_count is None and inventory is None:
                print("Compare the count with ScriptCat before migrating: some exports omit same-name scripts.")
        else:
            print(json.dumps(dry_run(args.backup), ensure_ascii=True, indent=2))
    except (OSError, ValueError, RecursionError, RuntimeError, zipfile.BadZipFile,
            subprocess.SubprocessError) as error:
        parser.exit(2, f"Not reviewed: {error}\n")


if __name__ == "__main__":
    main()
