
"""Exercise a Firefox companion's default-off state in a disposable profile."""
import argparse
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import socket
import subprocess
from threading import Thread
import time
from uuid import uuid4
from zipfile import ZipFile, ZIP_DEFLATED

from package_workshop_companion import package
from workshop_firefox_smoke import webdriver


SITE = "https://docs.example.com"
CHECK = """
const frame=document.createElement('iframe');
document.body.append(frame);
await new Promise(resolve=>{
  frame.addEventListener('load',resolve,{once:true});
  frame.src=browser.runtime.getURL('preview.html');
});
const ui=id=>frame.contentDocument.getElementById(id);
const request={permissions:['userScripts'],origins:['https://docs.example.com/*']};
async function isOff() {
  return ui('activate').disabled && !(await browser.permissions.contains(request)) &&
    !(await browser.permissions.contains({permissions:request.permissions})) &&
    !(await browser.permissions.contains({origins:request.origins}));
}
const fresh=await isOff() && ui('grant').disabled && ui('scope-site').textContent==='https://docs.example.com'
  && !ui('scope-detail').hidden && ui('scope-detail').textContent.includes('any HTTPS port');
const lines=['// ==UserScript==','// @name Gecko proof','// @grant none',
  '// @match https://docs.example.com/allowed/*','// ==/UserScript==','void 0;'];
const realm=frame.contentWindow;
function show(rows) {
  const transfer=new realm.DataTransfer();
  transfer.items.add(new realm.File([rows.join(String.fromCharCode(10))],'gecko.user.js'));
  ui('source').files=transfer.files;
  ui('source').dispatchEvent(new realm.Event('change',{bubbles:true}));
}
show([...lines,'const broken = ;']);
for(let count=0;count<100&&!ui('review-status').textContent.includes('syntax error');count++)
  await new Promise(r=>setTimeout(r,30));
const refused=ui('review-status').textContent.includes('syntax error')&&ui('grant').disabled&&ui('receipt').hidden&&await isOff();
show(lines);
for(let count=0;count<50&&ui('grant').disabled;count++)await new Promise(r=>setTimeout(r,30));
const readyToAsk=!ui('grant').disabled && !ui('receipt').hidden && await isOff();
await fetch(RECEIPT,{method:'POST',credentials:'omit',body:JSON.stringify({fresh,refused,readyToAsk,...(readyToAsk?{}:{status:ui('review-status').textContent,grant:ui('grant').disabled,receipt:ui('receipt').hidden})})});
"""


def fixture(root, receipt):
    source = root / "companion"
    package(source, SITE, browser="firefox")
    manifest = json.loads((source / "manifest.json").read_text(encoding="utf-8"))
    assert "permissions" not in manifest and "host_permissions" not in manifest
    # The only required host is for this one test receipt, not for the script.
    manifest["host_permissions"] = ["http://127.0.0.1/*"]
    manifest["background"]["scripts"].append("fixture-start.js")
    with ZipFile(root / "companion-test.xpi", "x", ZIP_DEFLATED) as out:
        for file in sorted(p for p in source.rglob("*") if p.is_file()):
            relative = file.relative_to(source).as_posix()
            out.writestr(relative, json.dumps(manifest) if relative == "manifest.json" else file.read_bytes())
        out.writestr("fixture-start.js", "browser.runtime.onInstalled.addListener(() => browser.tabs.create({url:browser.runtime.getURL('fixture.html')}));")
        out.writestr("fixture.html", '<!doctype html><meta charset="utf-8"><script type="module" src="fixture.mjs"></script>')
        out.writestr("fixture.mjs", "const RECEIPT="+json.dumps(receipt)+";\n"+CHECK)
    return manifest["browser_specific_settings"]["gecko"]["id"]


def qualify(args):
    args.output.mkdir()
    path = "/" + uuid4().hex
    result = []

    class Result(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            if self.path != path or not 1 <= length <= 450:
                self.send_error(404)
                return
            result.append(json.loads(self.rfile.read(length)))
            self.send_response(200)
            self.end_headers()

    with HTTPServer(("127.0.0.1", 0), Result) as server, socket.socket() as reserve:
        addon_id = fixture(args.output, f"http://127.0.0.1:{server.server_port}" + path)
        reserve.bind(("127.0.0.1",0))
        port = reserve.getsockname()[1]
        reserve.close()
        url = f"http://127.0.0.1:{port}"
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        with (args.output/"geckodriver.log").open("xb") as log, subprocess.Popen(
            [str(args.geckodriver), "--host", "127.0.0.1", "--port", str(port)],
            stdout=log, stderr=log, env={**os.environ,"TMP":str(args.output),"TEMP":str(args.output),"TMPDIR":str(args.output)},
            creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0)
        ) as driver:
            session = None
            try:
                for _ in range(50):
                    if driver.poll() is not None:
                        raise RuntimeError("Geckodriver exited")
                    try:
                        webdriver(url,"GET","/status")
                        break
                    except OSError:
                        time.sleep(.1)
                launch = webdriver(url,"POST","/session",{"capabilities":{"alwaysMatch":{"browserName":"firefox","moz:firefoxOptions":{
                    "binary":str(args.firefox),"args":["-headless"]+(["-wait-for-browser"] if os.name=="nt" else [])
                }}}})
                profile = Path(launch["capabilities"]["moz:profile"]).resolve()
                assert profile.is_relative_to(args.output) and profile != args.output, "Expected disposable profile"
                session = "/session/"+launch["sessionId"]
                assert webdriver(url,"POST",session+"/moz/addon/install",{"path":str(args.output/"companion-test.xpi"),"temporary":True})==addon_id
                for _ in range(120):
                    if result:
                        break
                    time.sleep(.1)
                assert result==[{"fresh":True,"refused":True,"readyToAsk":True}],result
                print("Firefox companion: named HTTPS host and all-port scope disclosed; invalid syntax refused; both permissions absent after installation and valid review; registration disabled.")
            finally:
                try:
                    if session:
                        webdriver(url,"DELETE",session)
                finally:
                    if driver.poll() is None:
                        driver.terminate()
                    try:
                        driver.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        driver.kill()
                        driver.wait(timeout=5)
                    server.shutdown()
                    thread.join()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("output","geckodriver","firefox"):
        parser.add_argument(name,type=lambda value:Path(value).resolve())
    qualify(parser.parse_args())
