from base64 import b64decode, b64encode
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile
from tools.workshop_vm_backup import dry_run, inactive_backup, write_new_backup

SCRIPTS = {
    "Localized A": ("alpha", 0, 1),
    "Localized B": ("beta", 1, 2),
}
VALUES = {"alpha-0aShared-20Title-0a": {"raw": 'o{"hidden":"fixture-secret"}'},
          "beta-0aShared-20Title-0a": {}}


def code(namespace):
    return (f"// ==UserScript==\r\n// @name Shared Title\r\n// @namespace {namespace}\r\n"
            "// ==/UserScript==\r\nthrow Error('script must never be executed');\r\n").encode()


class TestBackupPublication(unittest.TestCase):
    def test_storage_flush_failure_never_exposes_partial_destination(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            output = root / "restored.json"
            with patch("tools.workshop_vm_backup.os.fsync", side_effect=OSError("fixture disk full")):
                with self.assertRaisesRegex(OSError, "fixture disk full"):
                    write_new_backup(output, b"complete source")
            self.assertEqual(list(root.iterdir()), [])
            write_new_backup(output, b"complete source")
            self.assertEqual(output.read_bytes(), b"complete source")
            self.assertEqual(list(root.iterdir()), [output])

    def test_concurrent_destination_is_never_replaced(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            output = root / "restored.json"
            commit = "rename" if os.name == "nt" else "link"
            original = getattr(os, commit)

            def compete(staging, dest):
                self.assertEqual(staging.read_bytes(), b"candidate")
                self.assertFalse(dest.exists())
                dest.write_bytes(b"independent data")
                return original(staging, dest)

            with patch(f"tools.workshop_vm_backup.os.{commit}", side_effect=compete):
                with self.assertRaises(FileExistsError):
                    write_new_backup(output, b"candidate")
            self.assertEqual(output.read_bytes(), b"independent data")
            self.assertEqual(list(root.iterdir()), [output])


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

    def test_full_count_cli_conversion_is_exact_and_keeps_original_read_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "scriptcat.zip"
            scripts = [code(f"namespace-{i:03}") for i in range(120)]
            with zipfile.ZipFile(source, "w", zipfile.ZIP_DEFLATED) as archive:
                archive.writestr("scriptcat-config.json", b"never parsed")
                for index, script in enumerate(scripts):
                    label = f"Script {index:03}"
                    archive.writestr(label + ".user.js", script)
                    archive.writestr(label + ".storage.json", b"fixture-secret")
                    archive.writestr(label + ".options.json", b"never parsed")
            before = source.read_bytes()
            dest = root / "reviewed.json"
            base = [sys.executable, "-B", str(Path(__file__).resolve().parents[1]
                    / "tools/workshop_vm_backup.py"), str(source), "--manager", "scriptcat",
                    "--inactive-backup", str(dest), "--expected-count"]
            failure = subprocess.run(base + ["119"], capture_output=True, text=True, timeout=20)
            self.assertEqual(failure.returncode, 2)
            self.assertIn("Expected 119 scripts, found 120", failure.stderr)
            self.assertFalse(dest.exists())
            subprocess.run(base + ["120"], check=True, capture_output=True, timeout=20)
            backup = json.loads(dest.read_bytes())
            self.assertEqual(backup["version"], 2)
            self.assertEqual([b64decode(row["base64"], validate=True) for row in backup["files"]], scripts)
            self.assertEqual([row["sha256"] for row in backup["files"]],
                             [hashlib.sha256(script).hexdigest() for script in scripts])
            self.assertEqual(source.read_bytes(), before)
            self.assertNotIn(b"fixture-secret", dest.read_bytes())

    def test_inventory_rejects_same_count_changed_source_without_any_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = self.build(root)
            before = source.read_bytes()
            dest = root / "reviewed.json"
            inventory = root / "independent.sha256"
            good_a = hashlib.sha256(code("alpha")).hexdigest()
            good_b = hashlib.sha256(code("beta")).hexdigest()
            changed = hashlib.sha256(code("different")).hexdigest()
            base = [sys.executable, "-B", str(Path(__file__).resolve().parents[1]
                    / "tools/workshop_vm_backup.py"), str(source)]
            command = base + ["--inactive-backup", str(dest), "--expected-count", "2",
                              "--expected-sha256", str(inventory)]
            for invalid, expected in (
                (f"{good_a}\n{changed}\n", "1 missing, 1 unexpected"),
                (f"{good_a}\n{good_a.upper()}\n", "duplicate fingerprints"),
                (f"{good_a} private-name.user.js\n", "with no filenames"),
                ((good_a + "\r\n") * 121, "1 to 120"),
            ):
                inventory.write_bytes(invalid.encode("ascii"))
                refused = subprocess.run(command, capture_output=True, text=True, timeout=20)
                self.assertEqual(refused.returncode, 2)
                self.assertIn(expected, refused.stderr)
                self.assertNotIn("private-name.user.js", refused.stderr)
                self.assertFalse(dest.exists())
            exact = f"{good_b.upper()}\r\n{good_a}\r\n".encode("ascii")
            inventory.write_bytes(exact)
            unbound = subprocess.run(base + ["--expected-sha256", str(inventory)],
                                     capture_output=True, text=True, timeout=20)
            self.assertEqual(unbound.returncode, 2)
            self.assertIn("requires --inactive-backup", unbound.stderr)
            accepted = subprocess.run(command, check=True, capture_output=True, text=True, timeout=20)
            self.assertIn("Verified all 2 SHA-256", accepted.stdout)
            self.assertEqual(source.read_bytes(), before)
            self.assertEqual(inventory.read_bytes(), exact)
            self.assertEqual({r["sha256"] for r in json.loads(dest.read_bytes())["files"]}, {good_a, good_b})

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

    def test_expected_source_count_refuses_incomplete_or_overfilled_archives_before_writing(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "scriptcat.zip"
            with zipfile.ZipFile(source, "w") as archive:
                archive.writestr("scriptcat-config.json", b"{}")
                for title, ns in (("Example a", "alpha"), ("Example b", "beta")):
                    archive.writestr(title + ".user.js", code(ns))
                    archive.writestr(title + ".storage.json", b"{}")
                    archive.writestr(title + ".options.json", b"{}")
            before = source.read_bytes()
            dest = root / "converted.json"
            base = [sys.executable, "-B", str(Path(__file__).resolve().parents[1]
                                            / "tools/workshop_vm_backup.py"), str(source)]
            command = base + ["--manager", "scriptcat", "--inactive-backup", str(dest)]
            for count in (1, 3):
                refused = subprocess.run(command + ["--expected-count", str(count)],
                                         capture_output=True, text=True, timeout=20)
                self.assertEqual(refused.returncode, 2)
                self.assertIn(f"Expected {count} scripts, found 2", refused.stderr)
                self.assertFalse(dest.exists())
            unbound = subprocess.run(base + ["--expected-count", "2"],
                                     capture_output=True, text=True, timeout=20)
            self.assertEqual(unbound.returncode, 2)
            self.assertIn("requires --inactive-backup", unbound.stderr)
            subprocess.run(command + ["--expected-count", "2"], check=True,
                           capture_output=True, timeout=20)
            self.assertEqual(source.read_bytes(), before)
            self.assertEqual([b64decode(row["base64"]) for row in json.loads(dest.read_bytes())["files"]],
                             [code("alpha"), code("beta")])
            converted = dest.read_bytes()
            refused_overwrite = subprocess.run(command + ["--expected-count", "2"],
                                               capture_output=True, timeout=20)
            self.assertEqual(refused_overwrite.returncode, 2)
            self.assertEqual(dest.read_bytes(), converted)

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

    def test_tampermonkey_file_export_preserves_only_exact_top_level_originals(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "tampermonkey.json"
            originals = [b"\xef\xbb\xbf" + code("alpha") + b"// caf\xc3\xa9\r\n", code("beta").replace(b"\r\n", b"\n")]
            payload = {"version": "1", "settings": {"private": "fixture-secret"}, "scripts": [
                {"name": "Shared Title", "uuid": f"synthetic-{i}", "enabled": bool(i),
                 "source": b64encode(data).decode("ascii"),
                 "requires": [{"source": b64encode(code("dependency")).decode("ascii")}],
                 "storage": {"private": "fixture-secret"}}
                for i, data in enumerate(originals)]}
            path.write_text(json.dumps(payload), encoding="utf-8")
            before = path.read_bytes()
            converted = inactive_backup(path, "tampermonkey-json")
            self.assertEqual(path.read_bytes(), before)
            self.assertEqual(set(converted), {"format", "version", "files"})
            self.assertEqual([b64decode(row["base64"]) for row in converted["files"]], originals)
            self.assertEqual([row["sha256"] for row in converted["files"]],
                             [hashlib.sha256(value).hexdigest() for value in originals])
            self.assertTrue(all(set(row) == {"base64", "sha256"} for row in converted["files"]))

    def test_tampermonkey_refuses_invalid_complete_input_and_never_writes_partial_output(self):
        good = {"source": b64encode(code("alpha")).decode("ascii")}
        cases = [
            ({"version": "2", "scripts": [good]}, "version 1"),
            ({"version": "1", "scripts": [good, good]}, "Duplicate script identity"),
            ({"version": "1", "scripts": [good, {"requires": [good]}]}, "Missing or oversized"),
            ({"version": "1", "scripts": [good, {"source": "YR=="}]}, "noncanonical"),
            ({"version": "1", "scripts": [good, {"source": "XYZ!"}]}, "Invalid Tampermonkey source Base64"),
            ({"version": "1", "scripts": [good, {"source": "/w=="}]}, "utf-8"),
            ({"version": "1", "scripts": [good] * 121}, "between 1 and 120"),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "input.json"
            output = Path(tmp) / "output.json"
            for data, reason in cases:
                with self.subTest(reason=reason):
                    target.write_text(json.dumps(data), encoding="utf-8")
                    bad = subprocess.run([sys.executable, "-B", "tools/workshop_vm_backup.py", str(target),
                                          "--manager", "tampermonkey-json", "--inactive-backup", str(output)],
                                         capture_output=True, text=True, timeout=8)
                    self.assertEqual(bad.returncode, 2)
                    self.assertIn(reason, bad.stderr)
                    self.assertFalse(output.exists())
            target.write_text('{"version":"1","scripts":[],"scripts":[]}', encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Duplicate manifest key"):
                inactive_backup(target, "tampermonkey-json")
            target.write_bytes(b"x" * (4 * 1024 * 1024 + 1))
            with self.assertRaisesRegex(ValueError, "at most 4 MiB"):
                inactive_backup(target, "tampermonkey-json")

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


class FireMonkeyCliTests(unittest.TestCase):
    def test_cli_exports_only_exact_original_and_warns_about_omitted_style(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            source = path / 'FireMonkey-example.json'
            out = path / 'converted.json'
            original = '// ==UserScript==\r\n// @name FireMonkey CLI\r\n// ==/UserScript==\r\n// caf\u00e9\r\n'
            source.write_text(json.dumps({
                'counter': True, 'sync': False, 'globalExclude': '', 'cspExclude': '', 'autoUpdateInterval': 0,
                'template': {'js': '', 'css': ''},
                '_FireMonkey CLI': {'name': 'FireMonkey CLI', 'enabled': True, 'js': original, 'value': 'ignored'},
                '_Style': {'name': 'Style', 'enabled': True, 'css': 'body{color:red}'},
            }), encoding='utf-8')
            original_backup = source.read_bytes()
            command = [sys.executable, '-B', str(Path(__file__).resolve().parents[1] / 'tools' / 'workshop_vm_backup.py'),
                       str(source), '--manager', 'firemonkey-json', '--inactive-backup', str(out)]
            wrong = subprocess.run(command + ['--expected-count', '2'], capture_output=True, text=True)
            self.assertEqual(wrong.returncode, 2, wrong.stderr)
            self.assertFalse(out.exists())
            result = subprocess.run(command + ['--expected-count', '1'], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn('Skipped 1 userstyle entry', result.stdout)
            body = json.loads(out.read_text(encoding='utf-8'))
            self.assertEqual(set(body), {'format', 'version', 'files'})
            self.assertEqual(len(body['files']), 1)
            self.assertEqual(b64decode(body['files'][0]['base64']), original.encode('utf-8'))
            self.assertEqual(source.read_bytes(), original_backup)
            self.assertNotIn('body{color:red}', out.read_text(encoding='utf-8'))


if __name__ == "__main__":
    unittest.main()
