"""Compare one official Hoothin tree with the approved Workshop snapshot.

Reports path and blob changes without retrieving or executing script bodies,
editing the ledger, bypassing review, or classifying a default head as stable.
"""
import argparse
import json

from workshop_upstream_audit import (
    HOOTHIN, LEDGER, MAX_TREE, SEARCHJUMPER, SHA1, read_url, require, role, validate,
)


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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repository", choices=(HOOTHIN, SEARCHJUMPER))
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--default-head", action="store_true", help="Discover current official development HEAD once")
    mode.add_argument("--revision", help="Compare a specific 40-character official commit")
    args = parser.parse_args()
    if not args.default_head and not SHA1.fullmatch(args.revision):
        parser.error("--revision must be an exact 40-character commit")
    ledger = json.loads(LEDGER.read_text(encoding="utf-8"))
    validate(ledger)
    revision, scripts = official_tree(args.repository, args.revision)
    report = compare(ledger, args.repository, revision, scripts)
    report["source"] = "official-default-head" if args.default_head else "explicit-commit"
    print(json.dumps(report, ensure_ascii=True, indent=2))


if __name__ == "__main__":
    main()
