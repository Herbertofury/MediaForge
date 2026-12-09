"""Bounded and inert upstream change review."""
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from workshop_upstream_audit import EXCLUDED, HOOTHIN, LEDGER
from workshop_upstream_changes import compare, official_tree


class WorkshopUpstreamChangeTests(unittest.TestCase):
    def setUp(self):
        self.ledger = json.loads(LEDGER.read_text(encoding="utf-8"))
        self.pin = self.ledger["repositories"][HOOTHIN]["commit"]
        self.paths = {item["path"]: item["git_blob"] for item in self.ledger["scripts"]
                      if item["repository"] == HOOTHIN}

    def test_default_is_pinned_before_tree_request_and_never_reads_script_bodies(self):
        calls = []

        def get(url, _limit):
            calls.append(url)
            if url.endswith("/commits/HEAD"):
                return json.dumps({"sha": self.pin})
            return json.dumps({"truncated": False, "tree": [
                {"type": "blob", "path": path, "sha": blob} for path, blob in self.paths.items()
            ]})

        pin, paths = official_tree(HOOTHIN, None, get)
        self.assertEqual(pin, self.pin)
        self.assertEqual(calls, [f"https://api.github.com/repos/{HOOTHIN}/commits/HEAD",
                                 f"https://api.github.com/repos/{HOOTHIN}/git/trees/{pin}?recursive=1"])
        self.assertEqual(compare(self.ledger, HOOTHIN, pin, paths)["changes"], [])

    def test_classifier_reports_exact_blobs_exclusions_removal_and_unreviewed_additions(self):
        paths = self.paths.copy()
        excluded = sorted(EXCLUDED)[0]
        removed = "Pagetual/pagetual.user.js"
        paths[excluded] = "b" * 40
        paths["new.user.js"] = "c" * 40
        del paths[removed]
        changes = {item["path"]: item for item in compare(self.ledger, HOOTHIN, "a" * 40, paths)["changes"]}
        self.assertEqual(changes[excluded]["scope"], "excluded")
        self.assertEqual(changes[excluded]["reviewed_blob"], self.paths[excluded])
        self.assertEqual(changes[excluded]["candidate_blob"], "b" * 40)
        self.assertEqual((changes[removed]["change"], changes[removed]["scope"]), ("removed", "core"))
        self.assertEqual((changes["new.user.js"]["change"], changes["new.user.js"]["scope"]),
                         ("added", "inventory-only"))

    def test_truncated_or_duplicate_evidence_refuses_and_unknown_sources_never_fetch(self):
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            official_tree(HOOTHIN, self.pin, lambda *_: '{"truncated":true}')
        entry = {"type": "blob", "path": "test.user.js", "sha": "b" * 40}
        with self.assertRaisesRegex(ValueError, "Ambiguous"):
            official_tree(HOOTHIN, self.pin, lambda *_: json.dumps({"truncated": False, "tree": [entry, entry]}))
        with self.assertRaisesRegex(ValueError, "Unsupported"):
            official_tree("unexpected/repository", self.pin, lambda *_: self.fail("network called"))


if __name__ == "__main__":
    unittest.main()
