"""Build and qualify a disposable Firefox Workshop candidate, never a public XPI."""
import argparse
import base64
import hashlib
from io import BytesIO
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import re
import socket
import subprocess
from threading import Thread
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import uuid4
from xml.etree import ElementTree
from zipfile import ZipFile, ZIP_DEFLATED, ZIP_STORED

from package import FIREFOX_BACKGROUND, FIREFOX_WORKSHOP_ID, firefox_workshop_manifest

ADDON = FIREFOX_WORKSHOP_ID
IMAGE = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9S0AAAAASUVORK5CYII=')


def greasemonkey_fixture():
    buffer = BytesIO()
    expected = []
    with ZipFile(buffer, 'w', ZIP_DEFLATED) as archive:
        for number in (1, 2):
            name = f'Firefox Greasemonkey {number}'
            source = f'// ==UserScript==\r\n// @name {name}\r\n// @namespace example.invalid/fixture\r\n// ==/UserScript==\r\n// caf\u00e9\r\n'.encode()
            archive.mkdir(name)
            filename = name + '.user.js'
            url = None
            if number == 2:
                filename = filename.replace(' ', '%20')
                url = 'https://example.invalid/'+filename+'?version=2'
                companion = name+'/dependency.user.js'
                archive.writestr(companion, 'This is not an original.')
                archive.writestr(name+'/.files.json', json.dumps({'https://example.invalid/dependency.user.js':companion}))
            archive.writestr(name+'/'+filename, source)
            archive.writestr(name+'/.gm.json', json.dumps({'downloadUrl':url,'enabled':False,'iconFilename':None}))
            archive.writestr(name+'/.stored.json', 'not parsed')
            expected.append({'sha256':hashlib.sha256(source).hexdigest(),'base64':base64.b64encode(source).decode('ascii')})
    return {'archive':base64.b64encode(buffer.getvalue()).decode('ascii'),'expected':expected}


def temporary_xpi(chromium_zip, xpi, receipt, candidate_version=None, manager_zip=None, full_library=False):
    chromium = bool(re.fullmatch(r'MediaForge-GX-v[0-9.]+-WorkshopTest-Chromium\.zip', chromium_zip.name))
    gecko = bool(re.fullmatch(r'MediaForge-GX-v[0-9.]+-WorkshopTest-Firefox\.xpi', chromium_zip.name))
    if not chromium and not gecko:
        raise ValueError('Expected the held Workshop Chromium ZIP or unsigned Workshop Firefox XPI')
    with ZipFile(chromium_zip) as source:
        original=source.read('manifest.json')
        manifest=json.loads(firefox_workshop_manifest(original) if chromium else original)
        if (manifest.get('manifest_version')!=3 or
            manifest.get('browser_specific_settings',{}).get('gecko',{}).get('id')!=ADDON or
            manifest.get('background')!={'scripts':list(FIREFOX_BACKGROUND)} or
            set(manifest.get('permissions',[]))!={'downloads','storage','tabs','scripting'} or
            manifest.get('sidebar_action',{}).get('default_panel')!='sidepanel.html'):
            raise ValueError('Unexpected Firefox Workshop manifest')
        if candidate_version:
            if not re.fullmatch(r'\d+\.\d+\.\d+', candidate_version):
                raise ValueError('Invalid test candidate version')
            manifest['version'] = candidate_version
        manifest['background']['scripts'].append('firefox-smoke-launch.js')
        with ZipFile(xpi, 'x', ZIP_DEFLATED) as out:
            for name in source.namelist():
                payload = json.dumps(manifest) if name == 'manifest.json' else source.read(name)
                if name == 'sidepanel.html':
                    payload = payload.replace(b'</body>', b'<script type="module" src="firefox-smoke-download.mjs"></script></body>')
                out.writestr(name, payload)
            # Open the real top-level sidebar document, not a different
            # privileged sender and not an exception to its origin checks.
            out.writestr('firefox-smoke-launch.js', '''
browser.runtime.onInstalled.addListener(async event=>{
  const key='mfgx:firefox-upgrade-control';
  if(event.reason==='install') await browser.storage.local.set({[key]:'initial fixture data',folder:'Firefox proof output'});
  const data=await browser.storage.local.get([key,'folder']);
  await fetch(RECEIPT,{method:'POST',headers:{'Content-Type':'text/plain'},credentials:'omit',
    body:JSON.stringify({verified:true,event:event.reason,previous:event.previousVersion??null,
      version:browser.runtime.getManifest().version,retained:data[key]==='initial fixture data' && data.folder==='Firefox proof output'})});
  const source=await browser.tabs.create({url:RECEIPT+'/fixture-start'});
  await browser.tabs.create({url:browser.runtime.getURL('firefox-smoke.html')+'?phase='+encodeURIComponent(event.reason)+'&sourceTab='+source.id});
  await browser.tabs.create({url:browser.runtime.getURL('sidepanel.html')});
});
'''.replace('RECEIPT',json.dumps(receipt)))
            out.writestr('firefox-smoke.html', '<!doctype html><html><body><script type="module" src="firefox-smoke-run.mjs"></script></body></html>')
            harness = Path(__file__).with_name('workshop-firefox-harness.mjs').read_text(encoding='utf-8')
            out.writestr('firefox-smoke-run.mjs', 'const RECEIPT='+json.dumps(receipt)+';\nconst MANAGER_ZIP='+json.dumps(manager_zip)+';\nconst FULL_LIBRARY='+json.dumps(full_library)+';\n'+harness)
            download = Path(__file__).with_name('workshop-firefox-download-probe.mjs').read_text(encoding='utf-8')
            out.writestr('firefox-smoke-download.mjs','const RECEIPT='+json.dumps(receipt)+';\n'+download)



def webdriver(base, method, path, payload=None):
    data = None if payload is None else json.dumps(payload).encode('utf-8')
    req = Request(base+path, data=data, method=method, headers={'Content-Type': 'application/json'})
    try:
        with urlopen(req, timeout=18) as result:
            return json.load(result)['value']
    except HTTPError as err:
        raise RuntimeError(err.read(3000).decode('utf-8', errors='replace')) from None


def qualify(args):
    xpi = args.output / 'MediaForge-Workshop-Firefox-Test.xpi'
    replies = []
    token = '/'+uuid4().hex

    class Receipt(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path in (token+'/fixture-start', token+'/fixture-next'):
                self.send_response(200)
                self.send_header('Content-Type','text/html; charset=utf-8')
                self.end_headers()
                body = b'<!doctype html><title>Navigation test</title><link rel="next" href="fixture-next"><article><h1>Firefox reader fixture</h1><p>Keep &amp; preserve &lt;img src=https://never-load.invalid/.&gt; as text.</p></article><a class="fixture-next" href="fixture-next">Next fixture page</a>' if self.path.endswith('/fixture-start') else b'<!doctype html><title>Reviewed landing</title><main><h1>Reviewed next page</h1><p>Exact text from the new document.</p></main>'
                self.wfile.write(body)
                return
            if self.path != token+'/original.png':
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header('Content-Type','image/png')
            self.send_header('Content-Length',str(len(IMAGE)))
            self.end_headers()
            self.wfile.write(IMAGE)

        def do_POST(self):
            size = int(self.headers.get('content-length', '0'))
            if self.path != token or not 1 <= size <= 1000:
                self.send_error(404)
                return
            try:
                result = json.loads(self.rfile.read(size))
            except (ValueError, UnicodeError):
                self.send_error(400)
                return
            if not isinstance(result, dict) or not isinstance(result.get('verified'), bool):
                self.send_error(400)
                return
            replies.append(result)
            self.send_response(200)
            self.end_headers()

    with HTTPServer(('127.0.0.1', 0), Receipt) as receipt_server:
        manager = greasemonkey_fixture() if args.verify_greasemonkey else None
        temporary_xpi(args.chromium_zip, xpi, f'http://127.0.0.1:{receipt_server.server_port}'+token, manager_zip=manager, full_library=args.verify_full_library)
        upgrade = None
        with ZipFile(xpi) as initial:
            version = json.loads(initial.read('manifest.json'))['version']
        if args.verify_upgrade:
            major,minor,patch=map(int,version.split('.'))
            upgrade=(args.output/'MediaForge-Workshop-Firefox-Upgrade-Test.xpi',f'{major}.{minor}.{patch+1}')
            temporary_xpi(args.chromium_zip,upgrade[0],f'http://127.0.0.1:{receipt_server.server_port}'+token,upgrade[1],manager_zip=manager)
        serving = Thread(target=receipt_server.serve_forever, daemon=True)
        serving.start()
        try:
            return browser_check(args, xpi, replies, version, upgrade)
        finally:
            receipt_server.shutdown()
            serving.join()


def browser_check(args, xpi, replies, initial_version, upgrade):
    with socket.socket() as reserve:
        reserve.bind(('127.0.0.1', 0))
        port = reserve.getsockname()[1]
    base = f'http://127.0.0.1:{port}'
    downloads = args.output / 'fixture-downloads'
    downloads.mkdir()
    session = None
    with (args.output/'geckodriver.log').open('xb') as log, subprocess.Popen(
        [str(args.geckodriver), '--host', '127.0.0.1', '--port', str(port)],
        stdout=log, stderr=log, env={**os.environ,'TMP':str(args.output),'TEMP':str(args.output),'TMPDIR':str(args.output)},
        creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0)
    ) as driver:
        try:
            for _ in range(50):
                if driver.poll() is not None:
                    raise RuntimeError('Geckodriver exited before listening')
                try:
                    webdriver(base,'GET','/status')
                    break
                except OSError:
                    time.sleep(.1)
            else:
                raise RuntimeError('Geckodriver did not become ready')
            launch = webdriver(base,'POST','/session', {'capabilities': {'alwaysMatch': {'browserName':'firefox','moz:firefoxOptions': {
                'binary':str(args.firefox), 'args':['-headless'] + (['-wait-for-browser'] if os.name=='nt' else []),
                'prefs':{'browser.download.folderList':2,'browser.download.dir':str(downloads),'browser.download.useDownloadDir':True}
            }}}})
            session = '/session/'+launch['sessionId']
            version = launch['capabilities']['browserVersion']
            profile = Path(launch['capabilities']['moz:profile']).resolve()
            if not profile.is_relative_to(args.output) or profile == args.output:
                raise RuntimeError('Expected a new fixture-owned Firefox profile')
            if args.chromium_zip.suffix=='.xpi':
                # Try the exact uninstrumented candidate first, without
                # injecting a launch hook or entering a privileged context.
                windows=webdriver(base,'GET',session+'/window/handles')
                addon=webdriver(base,'POST',session+'/moz/addon/install',
                                 {'path':str(args.chromium_zip),'temporary':True})
                if addon!=ADDON:
                    raise RuntimeError('Unexpected uninstrumented Firefox add-on identity')
                try:
                    assert webdriver(base,'GET',session+'/window/handles')==windows, 'Install opened an unsolicited tab'
                finally:
                    webdriver(base,'POST',session+'/moz/addon/uninstall',{'id':addon})
                print('Firefox uninstrumented candidate: exact held XPI installed and uninstalled without opening a tab.')
            def install(candidate, version, reason, previous):
                offset=len(replies)
                assert webdriver(base,'POST',session+'/moz/addon/install',{'path':str(candidate),'temporary':True}) == ADDON
                for _ in range(400 if args.verify_full_library else 160):
                    rows=replies[offset:]
                    if len(rows)>=3 or any(not result['verified'] for result in rows):
                        break
                    time.sleep(.1)
                assert len(rows)==3,rows
                expected = {'verified':True,'settings':True,'catalog':7,'presetRows':3,
                    'inactiveBackup':'retained' if reason=='update' else 'restored','reviewedNext':True,
                    'offlineReader':True,'managerZip':args.verify_greasemonkey,'textReflow':[320,1120]}
                if args.verify_full_library and reason=='install':
                    expected['fullLibrary']=True
                with ZipFile(candidate) as packaged:
                    workshop_html = packaged.read('workshop.html')
                    if args.verify_greasemonkey and b'id="backup-restore-choices"' in workshop_html:
                        expected['selectiveManagerRestore']=True
                    if 'src/workshop/catalog-saved.mjs' in packaged.namelist():
                        expected['savedListings']='retained-and-removed' if reason=='update' else 'reviewed'
                    if 'src/workshop/chapter-project.mjs' in packaged.namelist():
                        expected['chapterProject']=True
                    if b'id="chapter-next-selector"' in workshop_html:
                        expected['customNext']=True
                    if b'id="saved-catalog-search"' in workshop_html and b'id="saved-catalog-import"' in workshop_html:
                        expected['savedListingReview']=True
                    if b'id="chapter-discard"' in workshop_html:
                        expected['chapterPreviewProtection']=True
                    if 'src/workshop/chapters-epub.mjs' in packaged.namelist():
                        expected['offlineEpub']=True
                assert expected in rows,rows
                print('Firefox Workshop: 200% text reflow at 320 and 1120 pixels verified during '+reason+'.')
                if 'fullLibrary' in expected:
                    print('Firefox full library: corrupt tail wrote nothing; valid backup restored 119 originals and retained the earlier draft. All 120 digests matched.')
                if 'selectiveManagerRestore' in expected:
                    print('Firefox selective restore: exact chosen original, whole archive count, and retained earlier draft during '+reason+'.')
                if 'savedListings' in expected:
                    print('Firefox saved listing: canonical local provenance verified during '+reason+'.')
                if 'savedListingReview' in expected:
                    print('Firefox saved listings: local filtering retained exact links; preview and discard did not modify storage during '+reason+'.')
                if 'chapterPreviewProtection' in expected:
                    print('Firefox chapter preview: repeated read retained edited title and text; discard added nothing during '+reason+'.')
                assert {'verified':True,'saved':True,'rejected':True} in rows,rows
                assert {'verified':True,'event':reason,'previous':previous,'version':version,'retained':True} in rows,rows
                if 'customNext' in expected:
                    print('Firefox Workshop: manually selected same-origin link previewed only after confirmation during '+reason+'.')
                if 'chapterProject' in expected:
                    print('Firefox Workshop: local chapter project reviewed and explicitly merged during '+reason+'.')
                return 'offlineEpub' in expected, 'chapterProject' in expected
            support=install(xpi,initial_version,'install',None)
            supports_epub,supports_project=support
            if upgrade:
                assert install(upgrade[0],upgrade[1],'update',initial_version)==support

            expected_count = 2 if upgrade else 1
            for _ in range(100):
                completed = [item for item in downloads.rglob('*') if item.is_file()]
                pngs = [item for item in completed if item.suffix == '.png']
                projects = [item for item in completed if item.suffix=='.json' and item.name.startswith('mediaforge-chapter-project')]
                jsons = [item for item in completed if item.suffix=='.json' and item not in projects]
                htmls = [item for item in completed if item.suffix == '.html']
                epubs = [item for item in completed if item.suffix == '.epub']
                if (len(pngs) == len(jsons) == len(htmls) == expected_count and
                        len(epubs) == (expected_count if supports_epub else 0) and
                        len(projects) == (expected_count if supports_project else 0) and
                        len(completed) == (3 + supports_epub + supports_project) * expected_count):
                    break
                time.sleep(.1)
            assert len(pngs)==expected_count and all(item.parent.name=='Firefox proof output' and item.read_bytes()==IMAGE for item in pngs)
            expected = '// ==UserScript==\r\n// @name Firefox receipt \u2603\r\n// ==/UserScript==\r\nwindow.workshopBackupExecuted=true;\r\n'.encode()
            manifest = {"format":"mediaforge-inactive-library","version":1,"files":[{
                "sha256":hashlib.sha256(expected).hexdigest(),"base64":base64.b64encode(expected).decode("ascii")}]}
            assert len(jsons)==expected_count and all(json.loads(item.read_text(encoding='utf-8'))==manifest for item in jsons)
            assert len(htmls)==expected_count
            for item in htmls:
                page=item.read_text(encoding='utf-8')
                assert 'Firefox reader fixture' in page and 'Keep &amp; preserve &lt;img src=https://never-load.invalid/.&gt; as text.' in page
                assert '<img ' not in page and '<script' not in page and 'Content-Security-Policy' in page
            assert len(projects)==(expected_count if supports_project else 0)
            for item in projects:
                project=json.loads(item.read_text(encoding='utf-8'))
                assert project['format']=='mediaforge-chapter-project' and project['version']==1
                assert len(project['chapters'])==1
                assert project['chapters'][0]['host']=='127.0.0.1'
                assert project['chapters'][0]['text']=='Firefox reader fixture\n\nKeep & preserve <img src=https://never-load.invalid/.> as text.'
            assert len(epubs)==(expected_count if supports_epub else 0)
            for item in epubs:
                with ZipFile(item) as book:
                    assert book.testzip() is None
                    mime=book.infolist()[0]
                    assert mime.filename=='mimetype' and mime.compress_type==ZIP_STORED and not mime.extra
                    assert book.read(mime)==b'application/epub+zip'
                    ns={'x':'http://www.w3.org/1999/xhtml'}
                    first=ElementTree.fromstring(book.read('EPUB/chapter-1.xhtml'))
                    assert first.find('.//x:pre',ns).text=='Firefox reader fixture\n\nKeep & preserve <img src=https://never-load.invalid/.> as text.'
                    assert first.find('.//x:img',ns) is None and first.find('.//x:script',ns) is None
                    contents=ElementTree.fromstring(book.read('EPUB/nav.xhtml'))
                    assert contents.find('.//x:a',ns).get('href')=='chapter-1.xhtml'
            if epubs:
                print('Firefox EPUB export: actual files preserved reviewed text, ordered contents and inert source markup.')
            print('Firefox offline chapter export: actual saved HTML retained reviewed text and blocked source markup.')
            print('Firefox real reviewed next page: local fixture opened only on confirmation, previewed exact text, and left the chapter draft unchanged.')
            print('Firefox real local backup download: exact UTF-8 bytes per candidate.')
            print(f'Firefox {version}: temporary test XPI loaded; actual sidebar preferences and local Workshop review passed.')
            print('Firefox inactive backup: corrupt bytes refused; explicit restore preserved exact inactive originals.')
            if args.verify_greasemonkey:
                print('Firefox Greasemonkey 4 direct ZIP: two exact inactive originals, no companion import or preview writes.')
            print('Firefox direct download: one complete, byte-exact PNG per candidate; unusable input refused.')
            if upgrade:
                print('Firefox inactive backup upgrade: exact draft retained and duplicate skipped.')
                print(f'Firefox same-ID temporary package upgrade: browser-reported update {initial_version} -> {upgrade[1]}, saved settings retained, and media bytes identical.')

        finally:
            try:
                if session:
                    webdriver(base,'DELETE',session)
            finally:
                if driver.poll() is None:
                    driver.terminate()
                try:
                    driver.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    driver.kill()
                    driver.wait(timeout=5)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('chromium_zip','output','geckodriver','firefox'):
        parser.add_argument(name,type=lambda value:Path(value).resolve())
    parser.add_argument('--verify-upgrade',action='store_true')
    parser.add_argument('--verify-greasemonkey',action='store_true')
    parser.add_argument('--verify-full-library',action='store_true')
    args = parser.parse_args()
    args.output.mkdir()
    qualify(args)
