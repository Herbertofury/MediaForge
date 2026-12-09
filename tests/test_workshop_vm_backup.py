from base64 import b64decode
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
import zipfile
from tools.workshop_vm_backup import dry_run, inactive_backup

SCRIPTS = {
    "Localized A": ("alpha", 0, 1),
    "Localized B": ("beta", 1, 2),
}
VALUES = {"alpha-0aShared-20Title-0a": {"raw": 'o{"hidden":"fixture-secret"}'},
          "beta-0aShared-20Title-0a": {}}


def code(namespace):
    return (f"// ==UserScript==\r\n// @name Shared Title\r\n// @namespace {namespace}\r\n"
            "// ==/UserScript==\r\nthrow Error('script must never be executed');\r\n").encode()


class TestBackupDryRun(unittest.TestCase):
    def build(self, root, with_data=True, extra=None, aliased=False, manifest_text=None):
        m = {"scripts": {title: {"position": order, "config": {"enabled": enabled},
                                  "custom": {"exclude": ["https://example.invalid/private/*"]}}
                         for title, (_, enabled, order) in SCRIPTS.items()},
             "settings": {"sample": "ignored"}}
        if with_data:
            m["values"] = VALUES
        target = root / "manager.zip"
        with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
            for title, (namespace, _, _) in SCRIPTS.items():
                archive.writestr(f"{title}.user.js", code("alpha" if aliased else namespace))
            archive.writestr("violentmonkey", manifest_text or json.dumps(m))
            if extra:
                archive.writestr(*extra)
        return target

    def test_localized_filenames_and_same_declared_names_keep_distinct_storage(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path = self.build(root)
            before = path.read_bytes()
            report = dry_run(path)
            self.assertEqual(path.read_bytes(), before)
            self.assertEqual(list(root.iterdir()), [path])
            self.assertEqual(report["archiveSha256"], hashlib.sha256(before).hexdigest())
            self.assertEqual(report["writes"], 0)
            self.assertEqual(report["unmatchedValueRecords"], 0)
            self.assertNotIn("fixture-secret", json.dumps(report))
            first, second = report["scripts"]
            self.assertEqual([first["namespace"], second["namespace"]], ["alpha", "beta"])
            self.assertEqual(first["sourceSha256"], hashlib.sha256(code("alpha")).hexdigest())
            self.assertEqual((first["storage"], first["storedValueCount"]), ("included", 1))
            self.assertEqual((second["storage"], second["storedValueCount"]), ("empty", 0))
            self.assertFalse(first["sourceEnabled"])
            self.assertTrue(second["sourceEnabled"])
            self.assertFalse(second["active"])
            self.assertIn("exclude", first["customFields"])
            self.assertEqual(report["ignoredManifestSections"], ["settings"])

    def test_omitted_storage_does_not_look_like_explicit_empty_storage(self):
        with tempfile.TemporaryDirectory() as tmp:
            report = dry_run(self.build(Path(tmp), with_data=False))
            self.assertEqual([(r["storage"], r["storedValueCount"]) for r in report["scripts"]],
                             [("omitted", None), ("omitted", None)])

    def test_convert_original_bytes_only_with_no_activation_or_values(self):
        with tempfile.TemporaryDirectory() as tmp:
            backup = inactive_backup(self.build(Path(tmp)))
            self.assertEqual(set(backup), {"format", "version", "files"})
            self.assertEqual(backup["format"], "mediaforge-inactive-library")
            self.assertEqual(backup["version"], 1)
            for record, ns in zip(backup["files"], ("alpha", "beta"), strict=True):
                self.assertEqual(set(record), {"sha256", "base64"})
                self.assertEqual(b64decode(record["base64"], validate=True), code(ns))
                self.assertEqual(record["sha256"], hashlib.sha256(code(ns)).hexdigest())
            self.assertNotIn("fixture-secret", json.dumps(backup))

    def test_scriptcat_migrates_two_originals_without_reading_private_companions(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "scriptcat.zip"
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("scriptcat-config.json", b"private fixture, not parsed")
                for title, ns in (("Example a", "alpha"), ("Example b", "beta")):
                    archive.writestr(title + ".user.js", code(ns))
                    archive.writestr(title + ".storage.json", b"fixture-secret")
                    archive.writestr(title + ".options.json", b"private option, not parsed")
                archive.writestr("Extra.user.sub.js", b"never migrated")
            backup = inactive_backup(path, "scriptcat")
            self.assertEqual([b64decode(row["base64"]) for row in backup["files"]],
                             [code("alpha"), code("beta")])
            self.assertNotIn("fixture-secret", json.dumps(backup))

    def test_scriptcat_refuses_missing_companions_and_mixed_manager_markers(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "scriptcat.zip"
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("scriptcat-config.json", b"{}")
                archive.writestr("Example.user.js", code("alpha"))
                archive.writestr("Example.options.json", b"{}")
            with self.assertRaisesRegex(ValueError, "matching options and storage"):
                inactive_backup(path, "scriptcat")
            with zipfile.ZipFile(path, "a") as archive:
                archive.writestr("Example.storage.json", b"{}")
                archive.writestr("violentmonkey", b"{}")
            with self.assertRaisesRegex(ValueError, "unambiguous ScriptCat"):
                inactive_backup(path, "scriptcat")

    def greasemonkey_fixture(self, root, *, extra=None, ambiguous=False, overlap=False):
        path = root / "greasemonkey.zip"
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.mkdir("Shared Title")
            archive.writestr("Shared Title/Shared Title.user.js", code("alpha"))
            archive.writestr("Shared Title/.gm.json", json.dumps({
                "downloadUrl": None, "enabled": False, "userMatches": ["https://fixture.invalid/*"],
            }))
            archive.writestr("Shared Title/.stored.json", b"fixture-secret-not-read")
            if ambiguous:
                archive.writestr("Shared Title/resource.user.js", code("resource"))
            archive.mkdir("Shared Title.2")
            archive.writestr("Shared Title.2/Example.user.js", b"\xef\xbb\xbf" + code("beta"))
            archive.writestr("Shared Title.2/.gm.json", json.dumps({
                "downloadUrl": "https://fixture.invalid/path/Example.user.js?ref=a", "enabled": True,
            }))
            archive.writestr("Shared Title.2/dependency.user.js", code("dependency"))
            archive.writestr("Shared Title.2/.files.json", json.dumps({
                "https://fixture.invalid/dep": "Shared Title.2/" +
                    ("Example.user.js" if overlap else "dependency.user.js"),
            }))
            if extra:
                archive.writestr(*extra)
        return path

    def test_greasemonkey_uses_only_originals_from_each_folder(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = self.greasemonkey_fixture(Path(tmp))
            original = path.read_bytes()
            backup = inactive_backup(path, "greasemonkey")
            self.assertEqual(path.read_bytes(), original)
            self.assertEqual(set(backup), {"format", "version", "files"})
            expected = (code("alpha"), b"\xef\xbb\xbf" + code("beta"))
            self.assertEqual([b64decode(record["base64"]) for record in backup["files"]], list(expected))
            self.assertEqual([record["sha256"] for record in backup["files"]],
                             [hashlib.sha256(blob).hexdigest() for blob in expected])
            self.assertNotIn("fixture-secret", json.dumps(backup))

    def test_greasemonkey_refuses_unsafe_or_ambiguous_layouts(self):
        cases = [
            ({"extra": ("Shared Title/../away", b"x")}, "Unsupported grouped"),
            ({"extra": ("Shared Title/../away.user.js", code("other"))}, "Unsupported grouped"),
            ({"extra": ("Shared Title/\\not-safe", b"x")}, "Unsupported grouped"),
            ({"extra": ("SHARED TITLE/extra", b"x")}, "Duplicate Greasemonkey folder"),
            ({"extra": ("Shared Title/SHARED TITLE.USER.JS", code("other"))}, "Duplicate"),
            ({"extra": ("violentmonkey", b"{}")}, "Unsupported grouped"),
            ({"ambiguous": True}, "primary script is ambiguous"),
            ({"overlap": True}, "overlaps a companion"),
        ]
        for options, expected in cases:
            with self.subTest(options=list(options)), tempfile.TemporaryDirectory() as tmp:
                with self.assertRaisesRegex(ValueError, expected):
                    inactive_backup(self.greasemonkey_fixture(Path(tmp), **options), "greasemonkey")

    def test_ambiguous_and_oversized_archives_are_refused(self):
        cases = [
            ({"extra": ("../outside.txt", b"not read")}, "regular root"),
            ({"extra": ("LOCALIZED A.USER.JS", b"other contents")}, "Duplicate"),
            ({"extra": ("large.bin", b"x" * (256 * 1024 + 1))}, "expanded"),
            ({"aliased": True}, "Duplicate script identity"),
            ({"manifest_text": '{"scripts":{},"scripts":{} }'}, "Duplicate manifest key"),
        ]
        for options, expected in cases:
            with self.subTest(options=list(options)), tempfile.TemporaryDirectory() as tmp:
                with self.assertRaisesRegex(ValueError, expected):
                    dry_run(self.build(Path(tmp), **options))


if __name__ == "__main__":
    unittest.main()
