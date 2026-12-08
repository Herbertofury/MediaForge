"""Build and qualify a disposable Firefox Workshop candidate, never a public XPI."""
import argparse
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
from zipfile import ZipFile, ZIP_DEFLATED

ADDON = 'mediaforge-workshop-fixture@example.invalid'


def temporary_xpi(chromium_zip, xpi, receipt):
    if not re.fullmatch(r'MediaForge-GX-v[0-9.]+-WorkshopTest-Chromium\.zip', chromium_zip.name):
        raise ValueError('Expected the held, nonpublic Workshop Chromium test ZIP')
    with ZipFile(chromium_zip) as source:
        manifest = json.loads(source.read('manifest.json'))
        assert manifest['manifest_version'] == 3
        assert manifest['background']['service_worker'] == 'src/background.js'
        assert 'userScripts' not in manifest['permissions']
        manifest.pop('minimum_chrome_version', None)
        manifest.pop('side_panel', None)
        manifest['permissions'].remove('sidePanel')
        manifest['background'] = {'scripts': ['src/x-media.js', 'src/media-classifier.js', 'src/download-path.js', 'src/background.js', 'firefox-smoke-launch.js']}
        manifest['browser_specific_settings'] = {'gecko': {'id': ADDON, 'strict_min_version': '128.0'}}
        manifest['sidebar_action'] = {'default_title': 'MediaForge GX', 'default_panel': 'sidepanel.html'}
        with ZipFile(xpi, 'x', ZIP_DEFLATED) as out:
            for name in source.namelist():
                out.writestr(name, json.dumps(manifest) if name == 'manifest.json' else source.read(name))
            out.writestr('firefox-smoke-launch.js', "chrome.runtime.onInstalled.addListener(()=>{void chrome.tabs.create({url:chrome.runtime.getURL('firefox-smoke.html')});});")
            out.writestr('firefox-smoke.html', '<!doctype html><html><body><script type="module" src="firefox-smoke-run.mjs"></script></body></html>')
            harness = Path(__file__).with_name('workshop-firefox-harness.mjs').read_text(encoding='utf-8')
            out.writestr('firefox-smoke-run.mjs', 'const RECEIPT='+json.dumps(receipt)+';\n'+harness)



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
        temporary_xpi(args.chromium_zip, xpi, f'http://127.0.0.1:{receipt_server.server_port}'+token)
        serving = Thread(target=receipt_server.serve_forever, daemon=True)
        serving.start()
        try:
            return browser_check(args, xpi, replies)
        finally:
            receipt_server.shutdown()
            serving.join()


def browser_check(args, xpi, replies):
    with socket.socket() as reserve:
        reserve.bind(('127.0.0.1', 0))
        port = reserve.getsockname()[1]
    base = f'http://127.0.0.1:{port}'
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
                'binary':str(args.firefox), 'args':['-headless'] + (['-wait-for-browser'] if os.name=='nt' else [])
            }}}})
            session = '/session/'+launch['sessionId']
            version = launch['capabilities']['browserVersion']
            profile = Path(launch['capabilities']['moz:profile']).resolve()
            if not profile.is_relative_to(args.output) or profile == args.output:
                raise RuntimeError('Expected a new fixture-owned Firefox profile')
            assert webdriver(base,'POST',session+'/moz/addon/install',{'path':str(xpi),'temporary':True}) == ADDON
            for _ in range(120):
                if replies:
                    break
                time.sleep(.1)
            assert replies == [{'verified':True,'settings':True,'catalog':7,'presetRows':3}], replies
            print(f'Firefox {version}: temporary test XPI loaded; actual sidebar preferences and local Workshop review passed.')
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
    args = parser.parse_args()
    args.output.mkdir()
    qualify(args)
