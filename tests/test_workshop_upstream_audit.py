import copy
import json
import unittest

from tools import workshop_upstream_audit as audit


class UpstreamLedgerTest(unittest.TestCase):
    def setUp(self):
        self.ledger = json.loads(audit.LEDGER.read_text(encoding="utf-8"))

    def test_pinned_scope_and_third_party_not_in_runtime(self):
        audit.validate(self.ledger)
        seen = {row["path"]: row for row in self.ledger["scripts"]}
        self.assertEqual(len(seen), 35)
        self.assertEqual({path for path, row in seen.items() if row["scope"] == "excluded"}, audit.EXCLUDED)
        self.assertEqual(seen["Picviewer CE+/Picviewer CE+.user.js"]["header"]["licenses"], [])
        self.assertEqual(seen["searchJumper.user.js"]["header"]["licenses"], ["MPL-2.0"])
        self.assertIsNone(self.ledger["repositories"]["hoothin/UserScripts"]["license_file"])
        self.assertNotIn("body", seen["searchJumper.user.js"])

    def test_refuses_missing_duplicate_or_changed_classification(self):
        for change in (
            lambda doc: doc["scripts"].pop(),
            lambda doc: doc["scripts"].append(copy.deepcopy(doc["scripts"][0])),
            lambda doc: doc["scripts"][0].update(scope="excluded"),
            lambda doc: doc["repositories"]["hoothin/UserScripts"].update(commit="0" * 40),
        ):
            with self.subTest(change=change):
                altered = copy.deepcopy(self.ledger)
                change(altered)
                with self.assertRaises(ValueError):
                    audit.validate(altered)

    def test_source_audit_counts_only_declared_header_dependencies(self):
        source = (b"// ==UserScript==\r\n// @license MIT\r\n// @version 1.0\r\n"
                  b"// @require https://example.invalid/never-load\r\n"
                  b"// ==/UserScript==\r\n// @license not a header claim\r\n// @require not a header dependency")
        info = audit.header_summary(source)
        self.assertTrue(info["complete"])
        self.assertEqual(info["licenses"], ["MIT"])
        self.assertEqual(info["dependency_declarations"], 1)
        self.assertNotIn("example.invalid", json.dumps(info))
