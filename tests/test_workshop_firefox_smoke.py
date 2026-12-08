import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
from workshop_firefox_smoke import ADDON, temporary_xpi


class FirefoxWorkshopCandidate(unittest.TestCase):
    def test_tmp_xpi_derives_test_manifest_and_keeps_other_payload_bytes(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            version = '0.5.71'
            source = root / f'MediaForge-GX-v{version}-WorkshopTest-Chromium.zip'
            public = root / f'MediaForge-GX-v{version}-Chromium.zip'
            target = root / 'fixture.xpi'
            with self.assertRaises(ValueError):
                temporary_xpi(public, target, 'http://127.0.0.1:1/fixture')
            manifest = {
                'manifest_version':3, 'version':version, 'minimum_chrome_version':'114',
                'permissions':['downloads','storage','tabs','sidePanel','scripting'],
                'host_permissions':['<all_urls>'],
                'background':{'service_worker':'src/background.js'},
                'side_panel':{'default_path':'sidepanel.html'},
            }
            opaque = bytes(range(256))
            with ZipFile(source,'x') as archive:
                archive.writestr('manifest.json',json.dumps(manifest))
                archive.writestr('src/object.wasm',opaque)
                archive.writestr('sidepanel.html','<!doctype html><body>original panel</body>')
            temporary_xpi(source,target,'http://127.0.0.1:1/fixture')
            with ZipFile(target) as xpi:
                candidate = json.loads(xpi.read('manifest.json'))
                self.assertNotIn('sidePanel',candidate['permissions'])
                self.assertNotIn('userScripts',candidate['permissions'])
                self.assertEqual(candidate['browser_specific_settings']['gecko']['id'],ADDON)
                self.assertEqual(candidate['host_permissions'],manifest['host_permissions'])
                self.assertEqual(xpi.read('src/object.wasm'),opaque)
                panel=xpi.read('sidepanel.html')
                self.assertIn(b'original panel',panel)
                self.assertIn(b'firefox-smoke-download.mjs',panel)
                self.assertIn('firefox-smoke-download.mjs',xpi.namelist())
                self.assertNotIn('service_worker',candidate['background'])
                self.assertEqual(candidate['background']['scripts'][-1],'firefox-smoke-launch.js')
            successor=root/'successor.xpi'
            temporary_xpi(source,successor,'http://127.0.0.1:1/fixture','0.5.72')
            with ZipFile(successor) as archive:
                upgraded=json.loads(archive.read('manifest.json'))
                self.assertEqual(upgraded['version'],'0.5.72')
                self.assertEqual(upgraded['browser_specific_settings']['gecko']['id'],ADDON)
                self.assertEqual(archive.read('src/object.wasm'),opaque)
            with self.assertRaises(ValueError):
                temporary_xpi(source,root/'incorrect.xpi','http://127.0.0.1:1/fixture','not-a-version')
            with self.assertRaises(FileExistsError):
                temporary_xpi(source,target,'http://127.0.0.1:1/fixture')
