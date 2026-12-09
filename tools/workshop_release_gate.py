"""Fail closed when the Workshop release is held; ordinary test builds stay usable."""
import argparse
import json
from pathlib import Path
import re

# Each release requirement has an owning tracker and optional evidence
# dependencies. Shared rows keep one owner rather than duplicating status.
WORKSTREAMS = {
    'upstream': (100,), 'parity': (100,), 'modes': (100, 99),
    'marketplace': (101,), 'health': (103, 101, 102), 'governor': (102,),
    'acceleration': (104,), 'performance-center': (105, 102),
    'manager': (99,), 'media': (1,), 'interface': (101,), 'studio': (101,),
    'security': (99, 102, 104), 'migration': (99,), 'architecture': (104, 99),
    'benchmarks': (105, 102, 104), 'upstream-maintenance': (100,),
    'coordination': (98,), 'release-acceptance': (98, 1, 105),
    'parity-verdict': (98, 100, 105),
}
KEYS = frozenset(WORKSTREAMS)


def version_triplet(value):
    if not isinstance(value, str) or not re.fullmatch(r"(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)", value, re.ASCII):
        raise ValueError("Expected a plain three-part release version")
    return tuple(map(int, value.split(".")))


def evaluate(policy, version, *, public=False):
    baseline = version_triplet(policy["baseline"])
    target = version_triplet(version)
    if type(policy["schema"]) is not int or policy["schema"] != 1 or policy["state"] not in ("hold", "ready"):
        raise ValueError("Unrecognized Workshop release policy")
    rows = policy["requirements"]
    if len(rows) != len(KEYS) or {row["key"] for row in rows} != KEYS:
        raise ValueError("Every Workshop release requirement must appear exactly once")
    pending = []
    for row in rows:
        if not isinstance(row["acceptance"], str) or not row["acceptance"].strip() or row["status"] not in ("pending", "candidate", "verified"):
            raise ValueError("Invalid Workshop release requirement")
        if row["status"] != "verified":
            pending.append(row["key"])
        evidence = row["evidence"]
        if not isinstance(evidence, list):
            raise ValueError(f"Invalid receipt list: {row['key']}")
        if row["status"] == "verified" and not evidence:
            raise ValueError(f"No reviewed acceptance receipt: {row['key']}")
        for item in evidence:
            if not re.fullmatch(r"[a-f0-9]{40}", item["commit"], re.ASCII) or not re.fullmatch(
                r"https://github\.com/Herbertofury/MediaForge/actions/runs/[1-9]\d*(?:/artifacts/[1-9]\d*)?",
                item["run"], re.ASCII
            ) or not isinstance(item["scope"], str) or not item["scope"].strip():
                raise ValueError(f"Invalid commit, run or scope in receipt: {row['key']}")
    if policy["state"] == "ready" and pending:
        raise ValueError("The Workshop cannot be ready while acceptance is unfinished")
    if (public or target > baseline) and (policy["state"] != "ready" or pending):
        raise ValueError(f"Workshop publication is held ({len(pending)} acceptance rows open). See {policy['tracker']}")
    return len(pending)


def coverage_rows(policy):
    for row in policy['requirements']:
        owner, *dependencies = WORKSTREAMS[row['key']]
        yield row['key'], row['status'], owner, dependencies, len(row['evidence'])


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--public", action="store_true", help="Require the Workshop release gate to be satisfied")
    args.add_argument("--report", action="store_true", help="List open requirements and their scoped candidate receipts")
    args.add_argument("--matrix", action="store_true", help="Print ownership, dependencies, status and evidence counts for all rows")
    parsed = args.parse_args()
    root = Path(__file__).resolve().parent.parent
    policy = json.loads((root / "docs/workshop-release-gate.json").read_text(encoding="utf-8"))
    package = json.loads((root / "package.json").read_text(encoding="utf-8"))
    try:
        pending = evaluate(policy, package["version"], public=parsed.public)
    except (ValueError, KeyError, TypeError) as exc:
        args.exit(1, f"{exc}\n")
    print(f"Workshop release gate: {policy['state']}; {pending} acceptance rows open.")
    if parsed.matrix:
        print("Requirement | State | Owning issue | Related acceptance | Scoped receipts")
        for key, state, owner, dependencies, receipts in coverage_rows(policy):
            links = ", ".join(f"#{issue}" for issue in dependencies) or "-"
            print(f"{key} | {state} | #{owner} | {links} | {receipts}")
    if parsed.report:
        for row in policy["requirements"]:
            if row["status"] == "verified":
                continue
            print(f"{row['key']} [{row['status']}]: {row['acceptance']}")
            for receipt in row["evidence"]:
                print(f"  Partial: {receipt['scope']} ({receipt['commit']}, {receipt['run']})")



if __name__ == "__main__":
    main()
