
"""Create a local developer build for one reviewed host, never a public release."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
from shutil import copyfile

ROOT = Path(__file__).resolve().parent.parent
LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
DNS = re.compile(rf"(?:{LABEL}\.)+{LABEL}", re.ASCII)


def validated_site(site, *, fixture_loopback=False):
    if fixture_loopback and site == "http://127.0.0.1":
        return site
    host = site.removeprefix("https://")
    if (not site.startswith("https://") or len(host) > 253 or
            not DNS.fullmatch(host) or not any(c.isalpha() for c in host.rsplit(".", 1)[-1])):
        raise ValueError("Choose one exact HTTPS DNS origin, with no path, credentials, port, or wildcard.")
    return site


def package(output, site, *, browser="chromium", fixture_loopback=False):
    site = validated_site(site, fixture_loopback=fixture_loopback)
    if browser not in ("chromium", "firefox"):
        raise ValueError("Choose Chromium or Firefox.")
    output.mkdir(parents=False, exist_ok=False)
    manifest = {
        "name": "MediaForge Reviewed Scripts (developer build)",
        "version": "0.1.0",
        "manifest_version": 3,
        "minimum_chrome_version": "138",
        "description": "Review and deliberately register local scripts on one optional site.",
        "permissions": ["userScripts"],
        "optional_host_permissions": [site + "/*"],
        "background": {"service_worker": "companion.js"},
        "options_ui": {"page": "preview.html", "open_in_tab": True},
        "action": {"default_title": "Review local scripts"},
    }
    if browser == "firefox":
        identity = sha256(site.encode("ascii")).hexdigest()[:24]
        manifest.pop("minimum_chrome_version")
        manifest.pop("permissions")
        manifest["optional_permissions"] = ["userScripts"]
        manifest["background"] = {"scripts": ["companion.js"]}
        manifest["browser_specific_settings"] = {"gecko": {
            "id": f"reviewed-scripts-{identity}@mediaforge.invalid",
            "strict_min_version": "136.0",
        }}
    (output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    (output / "companion-site.mjs").write_text("export const site = " + json.dumps(site) + ";\nexport const target = " + json.dumps(browser) + ";\n", encoding="utf-8")
    (output / "companion.js").write_text(
        "chrome.action.onClicked.addListener(() => void chrome.runtime.openOptionsPage());\n", encoding="utf-8")
    for source, dest in {
        "tools/workshop-native-preview/control.html": "preview.html",
        "tools/workshop-native-preview/preview.css": "preview.css",
        "tools/workshop-native-preview/preview.mjs": "preview.mjs",
        "src/workshop/script-metadata.js": "script-metadata.js",
        "tools/workshop-native-preview/syntax-worker.mjs": "syntax-worker.mjs",
        "src/workshop/worker-budget.mjs": "worker-budget.mjs",
        "src/workshop/native-classic-syntax.mjs": "src/workshop/native-classic-syntax.mjs",
        "vendor/acorn/acorn.mjs": "vendor/acorn/acorn.mjs",
        "vendor/acorn/LICENSE": "vendor/acorn/LICENSE",
        "src/workshop/native-script-runner.mjs": "runner.mjs",
        "src/workshop/native-script-plan.mjs": "native-script-plan.mjs",
        "LICENSE": "LICENSE",
    }.items():
        target = output / dest
        target.parent.mkdir(parents=True, exist_ok=True)
        copyfile(ROOT / source, target)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="a new local developer output folder")
    parser.add_argument("site", help="an exact HTTPS DNS origin")
    parser.add_argument("--browser", choices=("chromium", "firefox"), default="chromium")
    parser.add_argument("--fixture-loopback", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    try:
        package(args.output, args.site, browser=args.browser, fixture_loopback=args.fixture_loopback)
    except (OSError, ValueError) as error:
        parser.exit(2, str(error)+"\n")
    print("Built a local companion with no site access until the browser grants it.")
