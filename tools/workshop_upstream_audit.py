"""Read-only review of pinned source metadata; never import or execute upstream code."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

ROOT = Path(__file__).resolve().parent.parent
LEDGER = ROOT / "docs" / "workshop-upstream-ledger.json"
MAX_SOURCE = 4 * 1024 * 1024
MAX_TREE = 2 * 1024 * 1024
SHA1 = re.compile(r"[0-9a-f]{40}\Z")
SHA256 = re.compile(r"[0-9a-f]{64}\Z")
REPOS = {
    "hoothin/UserScripts": ("e12c9192996c81451c88a85d47950e38104f9b1d", None, "No repository-level license established; inspect individual files."),
    "hoothin/SearchJumper": ("1d58de1ccd563c54f9fa72a7d38515af65aac34b", "LICENSE", "Repository GPL-3.0 notice; script declares MPL-2.0 separately. Treat them as distinct."),
    "violentmonkey/violentmonkey": ("f3f4e7f50e92f84e83076046171e042ecce6c4ff", "LICENSE", "MIT notice at the v2.50.0 source pin; review vendored dependencies separately."),
    "scriptscat/scriptcat": ("45ab315afe43e9e4042b762829763cc4c6cb703e", "LICENSE", "GPL-3.0 notice at the v1.5.2 source pin; comparisons only."),
    "greasemonkey/greasemonkey": ("6080f9161d8f87780a1fc652e8418f9fd4627974", "LICENSE.mit", "Pinned 4.14 source has an MIT license file; GitHub's aggregate classification is NOASSERTION."),
    "erosman/firemonkey": ("107a3d09ccbf4dfc59e84e6b7ea51821aa603685", "LICENSE", "MPL-2.0 notice at the v3.12 source pin; comparisons only."),
    "Tampermonkey/tampermonkey": ("cdfc253c07267104de29d8cebb88fcd621ae5167", "COPYING", "GPL-3.0 notice applies to the historical public tree, not the current store package."),
}
HOOTHIN, SEARCHJUMPER = "hoothin/UserScripts", "hoothin/SearchJumper"
CORE = {
    (HOOTHIN, "Picviewer CE+/Picviewer CE+.user.js"), (HOOTHIN, "Pagetual/pagetual.user.js"),
    (SEARCHJUMPER, "searchJumper.user.js"), (HOOTHIN, "DownloadAllContent/DownloadAllContent.user.js"),
    (HOOTHIN, "X-Downloader/X-Downloader.user.js"), (HOOTHIN, "Easy offline/Easy offline.user.js"),
    (HOOTHIN, "True URL downloads/True URL downloads.user.js"),
}
COMPANIONS = {
    (HOOTHIN, "Picviewer CE+/dist.user.js"), (HOOTHIN, "Picviewer CE+/pvcep_pdf_addon.user.js"),
    (HOOTHIN, "DownloadAllContent/DownloadAllContentSavaAsZIP.user.js"),
    (HOOTHIN, "Easy offline/Easy offline pikpak.user.js"), (HOOTHIN, "SearchJumper/HideSaladict.user.js"),
}
EXCLUDED = {
    "Mouse Gestures/Mouse Gestures.user.js", "Select All Checkboxes/Select All Checkboxes.user.js",
    "Switch Traditional Chinese and Simplified Chinese/Switch Traditional Chinese and Simplified Chinese.user.js",
}


def require(value, message):
    if not value:
        raise ValueError(message)


def role(repo, path):
    pair = repo, path
    if pair in CORE:
        return "core"
    if pair in COMPANIONS:
        return "companion"
    if repo == HOOTHIN and path in EXCLUDED:
        return "excluded"
    return "inventory-only"


def receipt(data):
    return {"git_blob": hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest(),
            "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)}


def header_summary(data):
    candidate = data[:65536].decode("utf-8-sig", errors="replace")
    m = re.search(r"(?m)^\s*//\s*==UserScript==[ \t]*\r?\n(.*?)^\s*//\s*==/UserScript==", candidate, re.S)
    if not m:
        return {"complete": False, "licenses": [], "versions": [], "match_declarations": 0,
                "include_declarations": 0, "dependency_declarations": 0, "resource_declarations": 0}
    fields = {}
    for key, value in re.findall(r"(?m)^[ \t]*//[ \t]*@([A-Za-z][\w:-]*)[ \t]+([^\r\n]*)", m.group(1)):
        fields.setdefault(key.lower(), []).append(value.strip())
    # Keep factual, bounded header notices and counts. No fetched code or
    # site-scope patterns, tokens, dependency URLs or executable content.
    def labels(key):
        return sorted({v for v in fields.get(key, []) if v and len(v) <= 120 and v.isascii()})
    return {"complete": True, "licenses": labels("license"), "versions": labels("version"),
            "match_declarations": len(fields.get("match", [])), "include_declarations": len(fields.get("include", [])),
            "dependency_declarations": len(fields.get("require", [])), "resource_declarations": len(fields.get("resource", []))}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def read_url(url, limit):
    parsed = urlsplit(url)
    require(parsed.scheme == "https" and parsed.netloc in ("api.github.com", "raw.githubusercontent.com"),
            "Unexpected source host")
    req = Request(url, headers={"User-Agent": "MediaForge-pinned-upstream-audit/1"})
    with build_opener(NoRedirect()).open(req, timeout=18) as response:
        require(response.geturl() == url, "Redirected pinned source")
        data = response.read(limit + 1)
    require(0 < len(data) <= limit, "Pinned source exceeds audit budget")
    return data


def raw(repo, pin, path, read=read_url):
    encoded = "/".join(quote(part, safe="") for part in path.split("/"))
    return read(f"https://raw.githubusercontent.com/{repo}/{pin}/{encoded}", MAX_SOURCE)


def snapshot():
    repositories = {}
    for name, (pin, license_path, boundary) in REPOS.items():
        license_file = {"path": license_path, **receipt(raw(name, pin, license_path))} if license_path else None
        repositories[name] = {"commit": pin, "license_file": license_file, "source_boundary": boundary}
    scripts = []
    for name in (HOOTHIN, SEARCHJUMPER):
        pin = REPOS[name][0]
        tree = json.loads(read_url(f"https://api.github.com/repos/{name}/git/trees/{pin}?recursive=1", MAX_TREE))
        require(not tree["truncated"], "GitHub source tree inventory is incomplete")
        for item in tree["tree"]:
            if item["type"] == "blob" and item["path"].endswith(".user.js"):
                scripts.append({"repository": name, "path": item["path"], "git_blob": item["sha"], "size": item["size"],
                                "scope": role(name, item["path"])})

    def audit(item):
        if item["scope"] in ("core", "companion"):
            data = raw(item["repository"], REPOS[item["repository"]][0], item["path"])
            checked = receipt(data)
            require(checked["git_blob"] == item["git_blob"] and checked["size"] == item["size"], "Git tree and raw source disagree")
            item.update(sha256=checked["sha256"], header=header_summary(data))
        return item

    with ThreadPoolExecutor(max_workers=4) as pool:
        scripts = list(pool.map(audit, scripts))
    return {"schema": 1, "repositories": repositories,
            "scripts": sorted(scripts, key=lambda item: (item["repository"], item["path"]))}


def validate(data):
    require(data["schema"] == 1 and set(data["repositories"]) == set(REPOS), "Unrecognized upstream ledger")
    seen = set()
    for key, item in data["repositories"].items():
        pin, path, note = REPOS[key]
        require(item["commit"] == pin and item["source_boundary"] == note, "Unexpected repository pin or boundary")
        info = item["license_file"]
        if path is None:
            require(info is None, "Do not invent aggregate license")
        else:
            require(info["path"] == path and SHA1.fullmatch(info["git_blob"]) and SHA256.fullmatch(info["sha256"])
                    and 0 < info["size"] <= MAX_SOURCE, "Invalid license file receipt")
    for item in data["scripts"]:
        repo, path = item["repository"], item["path"]
        pair = repo, path
        require(repo in (HOOTHIN, SEARCHJUMPER) and pair not in seen and path.endswith(".user.js")
                and PurePosixPath(path).as_posix() == path and ".." not in PurePosixPath(path).parts
                and not path.startswith("/") and SHA1.fullmatch(item["git_blob"]) and item["size"] > 0,
                "Invalid or ambiguous script inventory entry")
        seen.add(pair)
        require(item["scope"] == role(*pair), "Unexpected script scope")
        if item["scope"] in ("core", "companion"):
            require(SHA256.fullmatch(item["sha256"]) and item["size"] <= MAX_SOURCE
                    and type(item["header"]["complete"]) is bool, "Missing bounded verified source summary")
        else:
            require("sha256" not in item and "header" not in item, "An inventory-only file was not selected for body review")
    require(CORE | COMPANIONS | {(HOOTHIN, path) for path in EXCLUDED} <= seen, "Named workload is missing")
    require(sum(repo == HOOTHIN for repo, _ in seen) == 34 and sum(repo == SEARCHJUMPER for repo, _ in seen) == 1,
            "Pinned tree inventory count changed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--verify-upstream", action="store_true", help="Recheck official GitHub trees and selected source digests")
    mode.add_argument("--make", type=Path, help="Write a new ledger to an unused output file; does not overwrite the repository")
    args = parser.parse_args()
    if args.make:
        new = snapshot()
        validate(new)
        with args.make.open("x", encoding="utf-8", newline="\n") as file:
            json.dump(new, file, ensure_ascii=False, indent=2)
            file.write("\n")
        print("Created verified pinned upstream ledger:", args.make.name)
        return
    committed = json.loads(LEDGER.read_text(encoding="utf-8"))
    validate(committed)
    if args.verify_upstream:
        require(snapshot() == committed, "Pinned upstream proofs differ from the committed ledger")
    print("Workshop upstream ledger: 7 exact source pins, 35 inventoried scripts, 12 checked source headers, 3 scoped exclusions."
          + (" Official sources rechecked." if args.verify_upstream else " Offline policy check only."))


if __name__ == "__main__":
    main()
