"""Compare one official Hoothin tree with the approved Workshop snapshot.

Reports path and blob changes without fetching script bodies by default.
An explicitly chosen modified, previously reviewed path can be checked for
header changes; no script is executed, approved, installed or written to disk.
"""
import argparse
import json
import re
from collections import Counter
from datetime import datetime
from urllib.parse import quote

from workshop_upstream_audit import (
    HOOTHIN, LEDGER, MAX_TREE, SEARCHJUMPER, SHA1, raw, read_url, receipt, require, role, validate,
)


CHANNEL_WINDOW=20
TAG_NAME=re.compile(r"(?:[A-Za-z0-9][A-Za-z0-9_.+-]*/)*[A-Za-z0-9][A-Za-z0-9_.+-]*\Z")
PUBLISHED=re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z\Z")


def published_channel(repo, channel, read=read_url):
    require(repo in (HOOTHIN, SEARCHJUMPER), "Unsupported official repository")
    require(channel in ("stable", "prerelease"), "Unsupported published channel")
    repo_url=f"https://api.github.com/repos/{repo}"
    releases=json.loads(read(repo_url+f"/releases?per_page={CHANNEL_WINDOW}",MAX_TREE))
    require(isinstance(releases,list) and len(releases)<=CHANNEL_WINDOW,"Invalid public release listing")
    rows=[]
    for row in releases:
        require(isinstance(row,dict) and type(row.get("draft")) is bool and type(row.get("prerelease")) is bool,
                "Unusable public release listing")
        if row["draft"] or row["prerelease"]!=(channel=="prerelease"):
            continue
        tag,published=row.get("tag_name"),row.get("published_at")
        require(isinstance(tag,str) and len(tag)<=128 and ".." not in tag and TAG_NAME.fullmatch(tag) and
                isinstance(published,str) and PUBLISHED.fullmatch(published),"Unusable public release identity")
        datetime.fromisoformat(published)
        rows.append((published,tag))
    result={"channel":channel,"checked":len(releases),"window_limit":CHANNEL_WINDOW}
    if not rows:
        return {**result,"status":"none-in-window"}
    most_recent=max(row[0] for row in rows)
    tags={tag for when,tag in rows if when==most_recent}
    require(len(tags)==1,"Several releases share the most recent timestamp; choose an explicit revision")
    tag=tags.pop()
    ref=json.loads(read(repo_url+"/git/ref/tags/"+quote(tag,safe=""),MAX_TREE))
    require(ref.get("ref")=="refs/tags/"+tag,"GitHub returned a different tag reference")
    obj=ref.get("object")
    visited=set()
    while isinstance(obj,dict):
        sha=obj.get("sha")
        require(isinstance(sha,str) and SHA1.fullmatch(sha) and sha not in visited,"Invalid release tag object")
        if obj.get("type")=="commit":
            return {**result,"status":"pinned","release_tag":tag,"published_at":most_recent,"candidate_revision":sha}
        require(obj.get("type")=="tag" and len(visited)<3,"Unsupported release tag nesting")
        visited.add(sha)
        tagged=json.loads(read(repo_url+"/git/tags/"+sha,MAX_TREE))
        require(tagged.get("sha")==sha,"GitHub returned a different annotated tag")
        obj=tagged.get("object")
    raise ValueError("Release tag did not resolve to a commit")


def official_tree(repo, revision, read=read_url):
    require(repo in (HOOTHIN, SEARCHJUMPER), "Unsupported official repository")
    if revision is None:
        head = json.loads(read(f"https://api.github.com/repos/{repo}/commits/HEAD", MAX_TREE))
        revision = head["sha"]
    require(SHA1.fullmatch(revision), "Expected an exact revision")
    response = json.loads(read(f"https://api.github.com/repos/{repo}/git/trees/{revision}?recursive=1", MAX_TREE))
    require(response["truncated"] is False, "Incomplete official tree; cannot compare")
    require(isinstance(response["tree"], list), "Invalid official tree")
    scripts = {}
    for item in response["tree"]:
        if item["type"] == "blob" and item["path"].endswith(".user.js"):
            path, blob = item["path"], item["sha"]
            require(path not in scripts and SHA1.fullmatch(blob), "Ambiguous official script identity")
            scripts[path] = blob
    return revision, scripts


def compare(ledger, repo, revision, latest):
    baseline = {item["path"]: item["git_blob"] for item in ledger["scripts"] if item["repository"] == repo}
    changes = []
    for path in sorted(baseline.keys() | latest.keys()):
        old, new = baseline.get(path), latest.get(path)
        if old != new:
            changes.append({
                "path": path, "change": "added" if old is None else "removed" if new is None else "modified",
                "scope": role(repo, path), "reviewed_blob": old, "candidate_blob": new,
            })
    return {"repository": repo, "reviewed_revision": ledger["repositories"][repo]["commit"],
            "candidate_revision": revision, "changes": changes}


HEADER_LIMIT = 65536
OPEN_HEADER = re.compile(r"^[ \t]*//[ \t]*==UserScript==[ \t]*$")
CLOSE_HEADER = re.compile(r"^[ \t]*//[ \t]*==/UserScript==[ \t]*$")
DIRECTIVE = re.compile(r"^[ \t]*//[ \t]*@([A-Za-z][A-Za-z0-9_:-]{0,63})[ \t]*(.*)$")
SAFE_GRANT = re.compile(r"(?:none|unsafeWindow|GM(?:[_.][A-Za-z0-9_]{1,70})?)\Z")
FIELD_GROUPS = {
    "site_scope": frozenset(("match", "include", "exclude", "exclude-match", "connect", "nomatch")),
    "manager_apis": frozenset(("grant",)),
    "dependencies": frozenset(("require", "resource")),
    "execution": frozenset(("run-at", "inject-into", "sandbox", "noframes")),
    "updates": frozenset(("downloadurl", "updateurl", "installurl")),
    "identity": frozenset(("name", "namespace", "version", "license")),
}


def parsed_header(data):
    # Require a complete front-of-file header, with no executable prefix.
    # Read one bounded slice and never interpret any declaration as a URL.
    lines = data[:HEADER_LIMIT].splitlines()
    fields = {}
    inside = False
    for index, line in enumerate(lines):
        # Do not treat a truncated final line as a completed header marker.
        if index == len(lines) - 1 and len(data) > HEADER_LIMIT:
            break
        text = line.decode("utf-8-sig" if index == 0 else "utf-8", errors="strict")
        if CLOSE_HEADER.fullmatch(text):
            if inside:
                return fields
            break
        if OPEN_HEADER.fullmatch(text):
            require(not inside, "Ambiguous userscript metadata header")
            inside = True
            continue
        if text.strip() and not text.lstrip().startswith("//"):
            break
        if inside and text.lstrip().startswith("//") and text.lstrip()[2:].lstrip().startswith("@"):
            match = DIRECTIVE.fullmatch(text)
            require(match, "Malformed userscript header directive")
            field, value = match.groups()
            fields.setdefault(field.lower(), []).append(value.strip())
    raise ValueError("A complete front-of-file userscript header was not verified")


def review_header_changes(report, path, read=read_url):
    repo = report["repository"]
    reviewed, candidate = report["reviewed_revision"], report["candidate_revision"]
    require(repo in (HOOTHIN, SEARCHJUMPER) and SHA1.fullmatch(reviewed) and SHA1.fullmatch(candidate),
            "Expected reviewed and candidate official revisions")
    selected = [item for item in report["changes"] if item["path"] == path]
    require(len(selected) == 1 and selected[0]["change"] == "modified" and role(repo, path) in ("core", "companion"),
            "Choose one modified, previously reviewed core or companion path")
    item = selected[0]
    pair = ("reviewed_blob", "candidate_blob")
    require(all(SHA1.fullmatch(item[key]) for key in pair), "Missing exact blob identities")
    sources = []
    identities = {}
    for revision, key in zip((reviewed, candidate), pair):
        data = raw(repo, revision, path, read)
        digest = receipt(data)
        require(digest["git_blob"] == item[key], "Pinned source does not match the official tree")
        sources.append(parsed_header(data))
        identities[key] = digest
    previous, comparison = sources
    changed = []
    for key in sorted(previous.keys() | comparison.keys()):
        before, after = previous.get(key, []), comparison.get(key, [])
        if before == after:
            continue
        group = next((group for group, keys in FIELD_GROUPS.items() if key in keys), "other")
        removed, added = Counter(before) - Counter(after), Counter(after) - Counter(before)
        finding = {"directive": key, "group": group, "reviewed_count": len(before),
                   "candidate_count": len(after), "removed_count": sum(removed.values()),
                   "added_count": sum(added.values()), "order_only": not (removed or added)}
        if key == "grant":
            finding["removed_api_names"] = sorted(value for value in removed if SAFE_GRANT.fullmatch(value))
            finding["added_api_names"] = sorted(value for value in added if SAFE_GRANT.fullmatch(value))
        changed.append(finding)
    return {"path": path, "identities": identities, "changed_declarations": changed,
            "body_reviewed": False, "permission_or_compatibility_verdict": "not_performed"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repository", choices=(HOOTHIN, SEARCHJUMPER))
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--default-head", action="store_true", help="Discover current official development HEAD once")
    mode.add_argument("--revision", help="Compare a specific 40-character official commit")
    mode.add_argument("--channel", choices=("stable","prerelease"),
                      help="Compare an exact published tag from the first 20 official releases")
    parser.add_argument("--review-header", metavar="PATH",
                        help="Compare headers of one modified reviewed script using exact verified source files")
    args = parser.parse_args()
    if args.revision is not None and not SHA1.fullmatch(args.revision):
        parser.error("--revision must be an exact 40-character commit")
    ledger = json.loads(LEDGER.read_text(encoding="utf-8"))
    validate(ledger)
    try:
        published = published_channel(args.repository,args.channel) if args.channel else None
        if published and published["status"] != "pinned":
            require(not args.review_header,"No published release in the inspected window; no source was fetched")
            print(json.dumps({"repository":args.repository,"published":published},ensure_ascii=True,indent=2))
            return
        target = published["candidate_revision"] if published else args.revision
        revision, scripts = official_tree(args.repository,target)
        report = compare(ledger,args.repository,revision,scripts)
        report["source"] = ("official-published-tag" if published else
                            "official-default-head" if args.default_head else "explicit-commit")
        if published:
            report["published"] = published
        if args.review_header:
            report["header_review"] = review_header_changes(report,args.review_header)
    except (ValueError,OSError,KeyError,TypeError,AttributeError) as error:
        parser.exit(1,f"Upstream review refused: {error}\n")
    print(json.dumps(report,ensure_ascii=True,indent=2))


if __name__ == "__main__":
    main()
