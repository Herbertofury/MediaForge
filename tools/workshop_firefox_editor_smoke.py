"""Verify draft bytes in a fresh Firefox profile; not a public package."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread
import argparse, os, socket, subprocess, time, json, runpy, re, hashlib

p=argparse.ArgumentParser()
for name in ('zip','out','driver','firefox'):
    p.add_argument(name,type=lambda s:Path(s).resolve())
p.add_argument("--manager-backup", nargs=3, action="append", default=[],
               metavar=("MANAGER", "ZIP", "EXPECTED_JSON"),
               help="test an independently verified manager archive instead of editor download")
p.add_argument("--source-zip", action="store_true", help="test exact source-only ZIP from Workshop")
a=p.parse_args()
if a.source_zip and a.manager_backup:
    p.error("Choose either --source-zip or --manager-backup")
a.out.mkdir()
source_fixtures=[
    ('\ufeff// ==UserScript==\r\n// @name CON／é\r\n// ==/UserScript==\r\n// Ω\r\n').encode(),
    ('// ==UserScript==\n// @name CON／é\n// ==/UserScript==\n// 雨\n').encode(),
]
sources={}
for manager, zip_path, expected_path in a.manager_backup:
    if manager not in ("ScriptCat", "Violentmonkey") or manager in sources:
        p.error("Choose unique ScriptCat or Violentmonkey test archives")
    archive=Path(zip_path)
    expected=Path(expected_path)
    if archive.stat().st_size>4*1024*1024 or expected.stat().st_size>4*1024*1024:
        p.error("Test archive or its expected receipt exceeds the limit")
    hashes=sorted(row["sha256"] for row in json.loads(expected.read_bytes())["files"])
    if not 1<=len(hashes)<=120 or len(hashes)!=len(set(hashes)) or not all(re.fullmatch(r"[a-f0-9]{64}",item) for item in hashes):
        p.error("Provide 1 to 120 expected distinct script hashes")
    sources[manager]=(archive,hashes)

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
    receiver_thread=Thread(target=receiver.serve_forever,daemon=True)
    receiver_thread.start()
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
        probe='workshop-firefox-editor-probe.mjs'
        prefix='const RECEIPT='+json.dumps(address)+';\n'
        if sources:
            fixtures=[]
            for manager,(archive,hashes) in sources.items():
                name='proof-archives/'+manager.lower()+'.zip'
                out.writestr(name,archive.read_bytes())
                fixtures.append({'label':manager,'file':name,'hashes':hashes})
            probe='workshop-firefox-backup-probe.mjs'
            prefix+='const FIXTURES='+json.dumps(fixtures)+';\n'
        elif a.source_zip:
            fixture_names=[]
            for index, blob in enumerate(source_fixtures):
                name=f'proof-archives/source-{index}.user.js'
                out.writestr(name,blob)
                fixture_names.append(name)
            probe='workshop-firefox-source-zip-probe.mjs'
            prefix+='const FIXTURES='+json.dumps(fixture_names)+';\n'
        out.writestr('editor-proof.mjs',prefix+Path(__file__).with_name(probe).read_text(encoding='utf-8'))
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
            for _ in range(450 if any(len(value[1])>12 for value in sources.values()) else 250):
                if any(r.get('stage')=='failed' for r in receipts):
                    raise AssertionError(receipts)
                if sources and {r['info'] for r in receipts if r.get('stage')=='archive-verified'}==set(sources):
                    print(f"Firefox {launch['capabilities']['browserVersion']}: real {', '.join(sources)} archives restored exact originals; read-only audit found the missing source, explicit recovery preserved all metadata, and mismatched counts made no writes.",flush=True)
                    break
                if a.source_zip and any(r.get('stage')=='source-zip-saved' for r in receipts):
                    archives=list(downloads.glob('*.zip'))
                    assert len(archives)==1
                    with ZipFile(archives[0]) as written:
                        expected={'script-CON-'+hashlib.sha256(b).hexdigest()+'.user.js':b for b in source_fixtures}
                        assert len(written.namelist())==len(expected)
                        assert {name:written.read(name) for name in written.namelist()}==expected
                    print(f"Firefox {launch['capabilities']['browserVersion']}: source ZIP preserved both exact originals under distinct flat filenames.",flush=True)
                    break
                files=list(downloads.glob('*.js'))
                if not sources and any(f.read_bytes()==expected for f in files):
                    assert any(r.get('stage')=='performance-verified' for r in receipts), receipts
                    print(f"Firefox {launch['capabilities']['browserVersion']}: source performance hint cleared on edit and saved draft kept exact BOM and CRLF bytes.",flush=True)
                    break
                time.sleep(.1)
            else: raise AssertionError(f'No exact browser result. Receipts: {receipts}; files: {list(downloads.iterdir())}')
        finally:
            if session:
                try: raw(base,'DELETE',session)
                except Exception: pass
            if driver.poll() is None: driver.terminate()
            receiver.shutdown()
            receiver_thread.join(timeout=3)
