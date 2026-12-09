"""Verify draft bytes in a fresh Firefox profile; not a public package."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread
import argparse, os, socket, subprocess, time, json, runpy

p=argparse.ArgumentParser()
for name in ('zip','out','driver','firefox'):
    p.add_argument(name,type=lambda s:Path(s).resolve())
a=p.parse_args();a.out.mkdir()
receipts=[]
class Readback(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_error(404)

    def do_POST(self):
        n=int(self.headers.get('Content-Length','0'))
        if self.path!='/report' or n<1 or n>2000:
            self.send_error(404);return
        receipts.append(json.loads(self.rfile.read(n)))
        print(receipts[-1],flush=True)
        self.send_response(204)
        self.end_headers()
with HTTPServer(('127.0.0.1',0),Readback) as receiver:
    Thread(target=receiver.serve_forever,daemon=True).start()
    address='http://127.0.0.1:'+str(receiver.server_port)+'/report'
    helper=runpy.run_path(str(Path(__file__).with_name('workshop_firefox_smoke.py')))
    base_xpi=a.out/'base.xpi'
    helper['temporary_xpi'](a.zip,base_xpi,address)
    xpi=a.out/'editor-test.xpi'
    with ZipFile(base_xpi) as src, ZipFile(xpi,'x',ZIP_DEFLATED) as out:
        for name in src.namelist():
            blob=src.read(name)
            if name=='firefox-smoke-launch.js':
                blob=b"browser.runtime.onInstalled.addListener(()=>browser.tabs.create({url:browser.runtime.getURL('workshop.html')}));"
            if name=='sidepanel.html':
                blob=blob.replace(b'<script type="module" src="firefox-smoke-download.mjs"></script>',b'')
            if name=='workshop.html':
                blob=blob.replace(b'</body>',b'<script type="module" src="editor-proof.mjs"></script></body>')
            out.writestr(name,blob)
        out.writestr('editor-proof.mjs','const RECEIPT='+json.dumps(address)+';\n'+Path(__file__).with_name('workshop-firefox-editor-probe.mjs').read_text(encoding='utf-8'))
    with socket.socket() as s:
        s.bind(('127.0.0.1',0));port=s.getsockname()[1]
    base=f'http://127.0.0.1:{port}'
    raw=helper['webdriver']
    downloads=a.out/'downloads';downloads.mkdir()
    fixture_env={**os.environ,'TMP':str(a.out),'TEMP':str(a.out),'TMPDIR':str(a.out)}
    session=None
    with (a.out/'driver.log').open('xb') as log, subprocess.Popen([str(a.driver),'--host','127.0.0.1','--port',str(port)],
        stdout=log,stderr=log,env=fixture_env,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0)) as driver:
        try:
            for _ in range(60):
                try: raw(base,'GET','/status');break
                except OSError: time.sleep(.1)
            launch=raw(base,'POST','/session',{'capabilities':{'alwaysMatch':{'browserName':'firefox','moz:firefoxOptions':{
                'binary':str(a.firefox),'args':['-headless'] + (['-wait-for-browser'] if os.name=='nt' else []),
                'prefs':{'browser.download.folderList':2,'browser.download.dir':str(downloads),'browser.download.useDownloadDir':True}
            }}}})
            assert Path(launch['capabilities']['moz:profile']).resolve().is_relative_to(a.out)
            session='/session/'+launch['sessionId']
            assert raw(base,'POST',session+'/moz/addon/install',{'path':str(xpi),'temporary':True})==helper['ADDON']
            expected=b'\xef\xbb\xbf// ==UserScript==\r\n// @name Firefox editor\r\n// ==/UserScript==\r\nconst val=2;\r\n'
            for _ in range(150):
                files=list(downloads.glob('*.js'))
                if any(f.read_bytes()==expected for f in files):
                    assert any(r.get('stage')=='performance-verified' for r in receipts), receipts
                    print(f"Firefox {launch['capabilities']['browserVersion']}: source performance hint cleared on edit and saved draft kept exact BOM and CRLF bytes.",flush=True)
                    break
                time.sleep(.1)
            else: raise AssertionError(f'No exact saved draft. Receipts: {receipts}; files: {list(downloads.iterdir())}')
        finally:
            if session:
                try: raw(base,'DELETE',session)
                except Exception: pass
            if driver.poll() is None: driver.terminate()
