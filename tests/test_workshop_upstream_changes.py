"""Bounded and inert upstream change review."""
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from workshop_upstream_audit import EXCLUDED, HOOTHIN, LEDGER, MAX_SOURCE, NoRedirect, receipt
from workshop_upstream_changes import compare, official_tree, parsed_header, published_channel, review_header_changes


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


    def test_exact_header_review_requires_selected_path_and_never_discloses_values_or_runs_source(self):
        path = "Pagetual/pagetual.user.js"
        candidate = "e" * 40
        before = ("\ufeff// ==UserScript==\r\n// @grant none\r\n// @match https://private.invalid/old\r\n"
                  "// @require https://private.invalid/one\r\n// @require https://private.invalid/two\r\n"
                  "// ==/UserScript==\r\nthrow Error('SOURCE BODY');").encode()
        after = ("// ==UserScript==\n// @grant GM_addStyle\n// @match https://private.invalid/new\n"
                 "// @require https://private.invalid/two\n// @require https://private.invalid/one\n"
                 "// @updateURL https://private.invalid/token\n// ==/UserScript==\nthrow Error('BODY');").encode()
        ledger = {**self.ledger, "scripts": [{"repository": HOOTHIN, "path": path,
                                               "git_blob": receipt(before)["git_blob"]}]}
        report = compare(ledger, HOOTHIN, candidate, {path: receipt(after)["git_blob"]})
        calls = []

        def read(url, limit):
            calls.append((url, limit))
            return before if "/" + self.pin + "/" in url else after

        reviewed = review_header_changes(report, path, read)
        self.assertEqual(calls, [(f"https://raw.githubusercontent.com/{HOOTHIN}/{pin}/{path}", MAX_SOURCE)
                                 for pin in (self.pin, candidate)])
        changes = {row["directive"]: row for row in reviewed["changed_declarations"]}
        self.assertEqual(changes.keys(), {"grant", "match", "require", "updateurl"})
        self.assertEqual(changes["grant"]["removed_api_names"], ["none"])
        self.assertEqual(changes["grant"]["added_api_names"], ["GM_addStyle"])
        self.assertEqual((changes["match"]["removed_count"], changes["match"]["added_count"]), (1, 1))
        self.assertTrue(changes["require"]["order_only"])
        self.assertFalse(reviewed["body_reviewed"])
        self.assertEqual(reviewed["permission_or_compatibility_verdict"], "not_performed")
        self.assertNotIn("private.invalid", json.dumps(reviewed))
        self.assertNotIn("SOURCE BODY", json.dumps(reviewed))

    def test_header_review_refuses_mismatches_exclusions_and_unreviewed_source(self):
        paths = self.paths.copy()
        excluded = sorted(EXCLUDED)[0]
        for path in (excluded, "Pagetual/pagetual.user.js", "not-reviewed.user.js"):
            paths[path] = "c" * 40
        report = compare(self.ledger, HOOTHIN, "a" * 40, paths)
        for path in (excluded, "not-reviewed.user.js", "unknown.user.js"):
            with self.subTest(path=path), self.assertRaisesRegex(ValueError, "previously reviewed"):
                review_header_changes(report, path, lambda *_: self.fail("unreviewed path was requested"))
        with self.assertRaisesRegex(ValueError, "does not match"):
            review_header_changes(report, "Pagetual/pagetual.user.js", lambda *_: b"mismatched payload")
        fixtures = [b"const plan=1;\n// ==UserScript==\n// ==/UserScript==",
                    b"// ==UserScript==\n// ==UserScript==\n// ==/UserScript==",
                    b"// ==UserScript==\n// @grant none\n",
                    b"// ==UserScript==\n// " + b"X" * 65536 + b"\n// ==/UserScript=="]
        for data in fixtures:
            with self.assertRaisesRegex(ValueError, "header"):
                parsed_header(data)
        self.assertIsNone(NoRedirect().redirect_request(None, None, 302, "Found", {}, "https://example.invalid"))

    def test_published_channel_resolves_exact_tag_not_target_branch_and_skips_drafts(self):
        root=f"https://api.github.com/repos/{HOOTHIN}"
        tag_sha='a'*40
        commit='b'*40
        prior='c'*40
        doc=lambda tag,when,preview=False,draft=False:dict(tag_name=tag,published_at=when,
              prerelease=preview,draft=draft,target_commitish='not-the-tag')
        rows=[doc('v2-pre', '2026-09-03T00:00:00Z',True),
              doc('v3-private', '2026-10-09T00:00:00Z',False,True),
              doc('v1', '2026-08-02T00:00:00Z'),
              doc('v2', '2026-09-04T00:00:00Z')]
        data = {
            root+'/releases?per_page=20':rows,
            root+'/git/ref/tags/v2':dict(ref='refs/tags/v2',object=dict(type='tag',sha=tag_sha)),
            root+'/git/tags/'+tag_sha:dict(sha=tag_sha,object=dict(type='commit',sha=commit)),
            root+'/git/ref/tags/v2-pre':dict(ref='refs/tags/v2-pre',object=dict(type='commit',sha=prior)),
        }
        visited=[]
        def read(url,_limit):
            visited.append(url)
            return json.dumps(data[url])
        stable=published_channel(HOOTHIN,'stable',read)
        self.assertEqual((stable['release_tag'],stable['candidate_revision'],stable['checked']),('v2',commit,4))
        preview=published_channel(HOOTHIN,'prerelease',read)
        self.assertEqual((preview['release_tag'],preview['candidate_revision']),('v2-pre',prior))
        self.assertEqual(visited,[root+'/releases?per_page=20',root+'/git/ref/tags/v2',root+'/git/tags/'+tag_sha,
                                  root+'/releases?per_page=20',root+'/git/ref/tags/v2-pre'])

    def test_empty_or_ambiguous_publish_window_never_falls_back_to_development(self):
        visited=[]
        def call(payload):
            def read(url,_limit):
                visited.append(url)
                self.assertTrue(url.endswith('/releases?per_page=20'))
                return json.dumps(payload)
            return read
        self.assertEqual(published_channel(HOOTHIN,'stable',call([])),
                         {'channel':'stable','checked':0,'window_limit':20,'status':'none-in-window'})
        safe=dict(tag_name='v1',published_at='2026-09-03T00:00:00Z',prerelease=False,draft=False)
        with self.assertRaisesRegex(ValueError,'most recent'):
            published_channel(HOOTHIN,'stable',call([safe,{**safe,'tag_name':'v2'}]))
        with self.assertRaisesRegex(ValueError,'Unusable public release identity'):
            published_channel(HOOTHIN,'stable',call([{**safe,'tag_name':'../main'}]))
        self.assertEqual(len(visited),3)


if __name__ == "__main__":
    unittest.main()
