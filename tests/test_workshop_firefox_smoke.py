import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
from workshop_firefox_smoke import ADDON, temporary_xpi
from package import FIREFOX_BACKGROUND, firefox_workshop_manifest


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


    def test_recipe_rejects_permission_drift_and_keeps_the_exact_host_patterns(self):
        source = Path(__file__).resolve().parents[1] / 'manifest.chromium.json'
        original = json.loads(source.read_text(encoding='utf-8'))
        preview = json.loads(firefox_workshop_manifest(source.read_bytes()))
        self.assertEqual(preview['host_permissions'],original['host_permissions'])
        self.assertEqual(preview['content_scripts'],original['content_scripts'])
        self.assertEqual(preview['background'],{'scripts':list(FIREFOX_BACKGROUND)})
        self.assertNotIn('sidePanel',preview['permissions'])
        self.assertNotIn('firefox-smoke-launch.js',preview['background']['scripts'])
        original['permissions'].append('userScripts')
        with self.assertRaisesRegex(ValueError,'permission or manifest change'):
            firefox_workshop_manifest(json.dumps(original))

    def test_instruments_the_held_firefox_artifact_without_mutating_it(self):
        manifest_file = Path(__file__).resolve().parents[1] / 'manifest.chromium.json'
        with TemporaryDirectory() as temp:
            root = Path(temp)
            candidate = root / 'MediaForge-GX-v0.5.71-WorkshopTest-Firefox.xpi'
            target = root / 'instrumented.xpi'
            original = b'<!doctype html><html><body>original panel</body></html>'
            with ZipFile(candidate,'x') as archive:
                archive.writestr('manifest.json',firefox_workshop_manifest(manifest_file.read_bytes()))
                archive.writestr('sidepanel.html',original)
            before = candidate.read_bytes()
            temporary_xpi(candidate,target,'http://127.0.0.1:1/fixture')
            self.assertEqual(candidate.read_bytes(),before)
            with ZipFile(target) as fixture:
                self.assertIn(b'firefox-smoke-download.mjs',fixture.read('sidepanel.html'))
                self.assertIn('firefox-smoke-launch.js',fixture.namelist())
