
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
            self.assertEqual(json.loads((dest/'companion-site.mjs').read_text().split('=',1)[1].strip().rstrip(';')),
                             'https://docs.example.com')
            with self.assertRaises(FileExistsError):
                package(dest, 'https://different.example.com')
