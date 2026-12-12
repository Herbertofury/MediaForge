
import json
from pathlib import Path
import tempfile
import unittest

from tools.package_workshop_companion import package, validated_site


class TestCompanion(unittest.TestCase):
    def test_rejects_ambiguous_and_broad_origins(self):
        for site in ['http://example.com', 'https://*.example.com', 'https://example.com/a',
                     'https://user@example.com', 'https://Example.com', 'https://192.0.2.1',
                     'https://example.com:444', 'https://example.com?x', 'http://127.0.0.1']:
            with self.subTest(site=site), self.assertRaises(ValueError):
                validated_site(site)
        self.assertEqual(validated_site('https://docs.example.com'), 'https://docs.example.com')

    def test_build_has_one_optional_origin_no_media_privileges_no_overwrite(self):
        with tempfile.TemporaryDirectory() as d:
            dest = Path(d) / 'companion'
            package(dest, 'https://docs.example.com')
            received = json.loads((dest/'manifest.json').read_text())
            self.assertEqual(received['permissions'], ['userScripts'])
            self.assertEqual(received['optional_host_permissions'], ['https://docs.example.com/*'])
            self.assertNotIn('host_permissions', received)
            self.assertNotIn('content_scripts', received)
            self.assertNotIn('externally_connectable', received)
            self.assertEqual(received['minimum_chrome_version'], '138')
            root = Path(__file__).resolve().parent.parent
            for relative in ('vendor/acorn/acorn.mjs', 'vendor/acorn/LICENSE', 'src/workshop/native-classic-syntax.mjs'):
                self.assertEqual((dest / relative).read_bytes(), (root / relative).read_bytes())
            self.assertTrue((dest/'syntax-worker.mjs').is_file())

            self.assertEqual(json.loads((dest/'companion-site.mjs').read_text().splitlines()[0].split('=',1)[1].strip().rstrip(';')),
                             'https://docs.example.com')
            with self.assertRaises(FileExistsError):
                package(dest, 'https://different.example.com')

    def test_firefox_makes_both_privileges_optional_and_binds_a_stable_site_id(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            manifests = []
            for i, name in enumerate(("docs.example.com", "docs.example.com", "other.example.com")):
                dest = root / str(i)
                package(dest, "https://" + name, browser="firefox")
                m = json.loads((dest / "manifest.json").read_text())
                self.assertEqual(m["optional_permissions"], ["userScripts"])
                self.assertEqual(m["optional_host_permissions"], ["https://" + name + "/*"])
                self.assertNotIn("permissions", m)
                self.assertNotIn("host_permissions", m)
                self.assertEqual(m["background"], {"scripts": ["companion.js"]})
                manifests.append(m["browser_specific_settings"]["gecko"]["id"])
            self.assertEqual(manifests[0], manifests[1])
            self.assertNotEqual(manifests[0], manifests[2])
