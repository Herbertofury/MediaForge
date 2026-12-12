"""Package exact Git objects, never the checkout, its untracked files or .git."""
import hashlib
import json
import os
import posixpath
import re
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from workshop_release_gate import evaluate

ROOT = Path(__file__).resolve().parent.parent
RUNTIME = (
    'sidepanel.html', 'sidepanel.css', 'sidepanel.js', 'converter.html', 'converter.js',
    'zipper.html', 'zipper.js', 'LICENSE', 'README.md', 'THIRD_PARTY_NOTICES.md', 'CHANGELOG.md',
    'src/background.js', 'src/content.js', 'src/content.css', 'src/x-media.js',
    'src/x-interceptor.js', 'src/x-media-page.js', 'src/quantize.mjs', 'src/gif-utils.mjs', 'src/media-classifier.js',
    'src/gif-dither-wasm.mjs', 'src/gif-dither.wasm', 'src/gif-clean-palette.wasm',
    'src/zip-core.js', 'src/zip-stream.js', 'src/clear-hls.js', 'src/download-path.js', 'src/browser-save.js', 'vendor/gifenc/gifenc.mjs',
    'vendor/zipjs/LICENSE', 'vendor/zipjs/zip-core.min.js',
    'src/stream-mux.js', 'src/stream-mux-worker.mjs', 'src/stream-disk-mux-worker.mjs',
    'vendor/hls-mux/mediaforge_hls_browser_mux.mjs', 'vendor/hls-mux/mediaforge_hls_browser_mux_bg.wasm',
    'vendor/hls-mux/DEPENDENCY-LICENSES.txt', 'vendor/hls-mux/SHA256.txt',
    'vendor/dash-plan/mediaforge_dash_browser_plan.mjs', 'vendor/dash-plan/mediaforge_dash_browser_plan_bg.wasm',
    'vendor/dash-plan/DEPENDENCY-LICENSES.txt', 'vendor/dash-plan/SHA256.txt',
    *(f'icons/icon{i}.png' for i in (16, 32, 48, 128)),
)


def git(*args):
    return subprocess.check_output(['git', '-C', str(ROOT), *args])


GATE_POLICY = 'docs/workshop-release-gate.json'

def bind_policy(revision, version, *, public):
    # The running policy may make historical packaging stricter, never looser.
    # Do not use a ready checkout to override a held explicit source revision.
    checked = json.loads((ROOT / GATE_POLICY).read_text(encoding='utf-8'))
    evaluate(checked, version, public=public)
    present = git('ls-tree', '--name-only', revision, '--', GATE_POLICY)
    committed = json.loads(git('show', f'{revision}:{GATE_POLICY}')) if present else None
    if committed is not None:
        evaluate(committed, version, public=public)
    if public:
        head = git('rev-parse', 'HEAD').decode().strip()
        if committed is None or head != revision or checked != committed:
            raise ValueError('Public packaging requires the checked-out revision and its committed Workshop policy')
        if git('status', '--porcelain', '--untracked-files=no', '--ignore-submodules=none'):
            raise ValueError('Public packaging requires a clean tracked checkout')
    return committed or checked



# Current Workshop wiring uses direct ECMAScript imports and literal module
# workers. Check those forms in the exact Git blobs before creating any ZIP.
# This is deliberately not a JavaScript parser or a substitute for browser QA.
_MODULE_SPECIFIER = re.compile(
    rb"""(?m)^[ \t]*(?:import[ \t]+(?:[^\r\n;'"()]+?[ \t]+from[ \t]+)?|"""
    rb"""export[ \t]+[^\r\n;'"()]+?[ \t]+from[ \t]+)(['"])([^'"\r\n]+)\1"""
)
_DYNAMIC_SPECIFIER = re.compile(
    rb"""\bimport\s*\(\s*(['"])([^'"\r\n]+)\1\s*\)"""
)
_WORKER_SPECIFIER = re.compile(
    rb"""new\s+Worker\s*\(\s*new\s+URL\s*\(\s*(['"])([^'"\r\n]+)\1\s*,\s*import\.meta\.url\s*\)"""
)


def ensure_workshop_links(runtime, blob):
    available = set(runtime)
    for source in sorted(available):
        if source != 'workshop.js' and not (source.startswith('src/workshop/') and source.endswith(('.mjs', '.js'))):
            continue
        body = blob(source)
        for pattern in (_MODULE_SPECIFIER, _DYNAMIC_SPECIFIER, _WORKER_SPECIFIER):
            for match in pattern.finditer(body):
                specifier = match[2].decode('utf-8', errors='replace')
                path = posixpath.normpath(posixpath.join(posixpath.dirname(source), specifier))
                if (not specifier.startswith(('./', '../')) or not (path.startswith('src/workshop/') or path in ('vendor/acorn/acorn.mjs', 'src/zip-core.js'))
                        or not path.endswith(('.js', '.mjs')) or path not in available):
                    raise ValueError(f'Workshop package dependency in {source} is missing or not an allowed local module: {specifier}')


FIREFOX_WORKSHOP_ID = 'mediaforge-workshop-fixture@example.invalid'
FIREFOX_BACKGROUND = ('src/x-media.js', 'src/media-classifier.js', 'src/download-path.js', 'src/background.js')


def firefox_workshop_manifest(chromium_bytes):
    manifest = json.loads(chromium_bytes)
    if (manifest.get('manifest_version') != 3 or
        manifest.get('background') != {'service_worker': 'src/background.js'} or
        manifest.get('side_panel') != {'default_path': 'sidepanel.html'} or
        set(manifest.get('permissions', [])) != {'downloads','storage','tabs','sidePanel','scripting'} or
        any(key in manifest for key in ('browser_specific_settings','sidebar_action','optional_permissions','optional_host_permissions'))):
        raise ValueError('Unexpected Chromium permission or manifest change; review the Firefox recipe')
    manifest.pop('minimum_chrome_version', None)
    manifest.pop('side_panel')
    manifest['permissions'].remove('sidePanel')
    manifest['background'] = {'scripts': list(FIREFOX_BACKGROUND)}
    manifest['browser_specific_settings'] = {'gecko': {'id': FIREFOX_WORKSHOP_ID, 'strict_min_version': '128.0'}}
    manifest['sidebar_action'] = {'default_title': 'MediaForge GX', 'default_panel': 'sidepanel.html'}
    return (json.dumps(manifest, ensure_ascii=False, indent=2)+'\n').encode('utf-8')


def package(out, revision, *, public=False, firefox_workshop=False):
    sha = git('rev-parse', '--verify', '--end-of-options', revision + '^{commit}').decode().strip()
    def blob(name):
        return git('show', f'{sha}:{name}')
    version = json.loads(blob('package.json'))['version']
    manifests = {target: blob(f'manifest.{variant}.json')
                 for target, variant in [('OperaGX', 'opera-gx'), ('Chromium', 'chromium')]}
    for data in [blob('manifest.json'), *manifests.values()]:
        if json.loads(data)['version'] != version:
            raise ValueError('Package and extension manifest versions disagree')
    policy = bind_policy(sha, version, public=public)
    workshop = b'href="workshop.html"' in blob('sidepanel.html')
    runtime = (*RUNTIME, 'workshop.html', 'workshop.css', 'workshop.js',
               'src/workshop/script-metadata.js') if workshop else RUNTIME
    if workshop and b'id="listing-template"' in blob('workshop.html'):
        runtime += ('src/workshop/source-catalog.mjs',)
    if workshop and b'id="rule-form"' in blob('workshop.html'):
        runtime += ('src/workshop/pagetual-rule-review.mjs', 'src/workshop/pagetual-review-worker.mjs')
    if workshop and b'id="source-editor"' in blob('workshop.html'):
        runtime += ('src/workshop/source-editor.mjs', 'src/workshop/source-syntax-worker.mjs',
                    'vendor/acorn/acorn.mjs', 'vendor/acorn/LICENSE')

        for item, expected in (
            ('vendor/acorn/acorn.mjs','76254fc76529713b4dfd2532972d17a991ffd9aafeebb1f977445b5506b9fb0b'),
            ('vendor/acorn/LICENSE','76a876cf886ff9be2a8b5e2e86514fed06223c8c9f0c1e9ee9606e93841e00b7'),
        ):
            if hashlib.sha256(blob(item)).hexdigest() != expected:
                raise ValueError(f'Workshop syntax parser integrity mismatch: {item}')
    if workshop and b'id="workshop-appearance"' in blob('workshop.html'):
        runtime += ('src/workshop/appearance.mjs',)
    if workshop and b'id="view-profile"' in blob('workshop.html'):
        runtime += ('src/workshop/view-profile.mjs',)
    if workshop and b'id="saved-catalog"' in blob('workshop.html'):
        runtime += ('src/workshop/catalog-saved.mjs',)
    if workshop and b'id="source-performance"' in blob('workshop.html'):
        runtime += ('src/workshop/source-performance.mjs',)
    if workshop and b'id="source-diff-form"' in blob('workshop.html'):
        runtime += ('src/workshop/source-diff.mjs', 'src/workshop/source-diff-worker.mjs')
        if b'./source-class-review.mjs' in blob('src/workshop/source-diff-worker.mjs'):
            runtime += ('src/workshop/source-class-review.mjs',)
    if workshop and b'id="preset-preview"' in blob('workshop.html'):
        runtime += ('src/workshop/search-preset-preview.mjs', 'src/workshop/search-preset-preview-worker.mjs')
    if workshop and b'id="operation-timing-rows"' in blob('workshop.html'):
        runtime += ('src/workshop/operation-timing.mjs',)
    if workshop and b'./src/workshop/worker-budget.mjs' in blob('workshop.js'):
        runtime += ('src/workshop/worker-budget.mjs',)
    if workshop and b'id="local-library-form"' in blob('workshop.html'):
        runtime += ('src/workshop/local-library.mjs',)
        if b'./strict-json.mjs' in blob('src/workshop/local-library.mjs'):
            runtime += ('src/workshop/strict-json.mjs',)
        if b'./manager-backup-zip.mjs' in blob('src/workshop/local-library.mjs'):
            runtime += ('src/workshop/manager-backup-zip.mjs',)
    if workshop and b'id="backup-cancel"' in blob('workshop.html'):
        runtime += ('src/workshop/backup-preview-worker.mjs',)
    if workshop and b'id="catalog-remote-form"' in blob('workshop.html'):
        runtime += ('src/workshop/greasy-fork-catalog.mjs', 'src/workshop/catalog-search-worker.mjs')
        if b'./catalog-groups.mjs' in blob('src/workshop/catalog-search-worker.mjs'):
            runtime += ('src/workshop/catalog-groups.mjs',)
        if b'./codeberg-listing.mjs' in blob('src/workshop/greasy-fork-catalog.mjs'):
            runtime += ('src/workshop/codeberg-listing.mjs',)
    if workshop and b'id="workshop-permissions-check"' in blob('workshop.html'):
        runtime += ('src/workshop/permission-receipt.mjs',)
    if workshop and b'id="source-editor-companion-check"' in blob('workshop.html'):
        runtime += ('src/workshop/native-script-plan.mjs', 'src/workshop/native-compatibility-worker.mjs',
                    'src/workshop/native-classic-syntax.mjs')
    if workshop and b'id="chapter-project-file"' in blob('workshop.html'):
        runtime += ('src/workshop/chapter-project.mjs', 'src/workshop/chapter-project-worker.mjs')
        if 'src/workshop/strict-json.mjs' not in runtime and b'./strict-json.mjs' in blob('src/workshop/chapter-project.mjs'):
            runtime += ('src/workshop/strict-json.mjs',)
    if workshop and b'id="chapter-download-epub"' in blob('workshop.html'):
        runtime += ('src/workshop/chapters-epub.mjs',)
    if workshop and b'id="catalog-follows"' in blob('workshop.html'):
        runtime += ('src/workshop/catalog-follows.mjs',)
    if workshop:
        ensure_workshop_links(runtime, blob)
    if firefox_workshop and (public or not workshop or policy['state'] != 'hold'):
        raise ValueError('Firefox Workshop packaging is limited to an unsigned, held WorkshopTest artifact')
    suffix = '-WorkshopTest' if workshop and policy['state'] == 'hold' else ''
    prefix = f'MediaForge-GX-v{version}{suffix}'
    out.mkdir(parents=True, exist_ok=True)
    creates = []
    with TemporaryDirectory(prefix='.mfgx-package-', dir=out) as directory:
        stage = Path(directory)
        def zip_entry(archive, name, data):
            info = ZipInfo(name)
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)
        for target, manifest in manifests.items():
            with ZipFile(stage / f'{prefix}-{target}.zip', 'w') as archive:
                for name in sorted((*runtime, 'manifest.json')):
                    zip_entry(archive, name, manifest if name == 'manifest.json' else blob(name))
        if firefox_workshop:
            manifest = firefox_workshop_manifest(manifests['Chromium'])
            if not set(FIREFOX_BACKGROUND).issubset(runtime):
                raise ValueError('A Firefox background script is missing from the reviewed runtime')
            with ZipFile(stage / f'{prefix}-Firefox.xpi', 'w') as archive:
                for name in sorted((*runtime, 'manifest.json')):
                    zip_entry(archive, name, manifest if name == 'manifest.json' else blob(name))
        with (stage / f'{prefix}-Source.zip').open('xb') as dest:
            subprocess.run(['git', '-C', str(ROOT), 'archive', '--format=zip',
                            f'--prefix={prefix}/', sha], stdout=dest, check=True)
        names = sorted(p.name for p in stage.iterdir())
        with (stage / f'{prefix}-SHA256.txt').open('x', encoding='utf-8', newline='\n') as manifest:
            for name in names:
                with (stage / name).open('rb') as file:
                    manifest.write(f'{hashlib.file_digest(file, "sha256").hexdigest()}  {name}\n')
        try:
            for path in sorted(stage.iterdir()):
                dest = out / path.name
                os.link(path, dest)  # publish atomically without replacing existing releases
                creates.append(dest)
        except OSError:
            for dest in creates:
                dest.unlink()
            raise
    print(f'{sha} {prefix}: {len(creates)} artifacts')


if __name__ == '__main__':
    if len(sys.argv) not in (3, 4) or (len(sys.argv) == 4 and sys.argv[3] not in ('--public','--firefox-workshop')):
        sys.exit('Usage: package.py OUTPUT REVISION [--public | --firefox-workshop]')
    option = sys.argv[3] if len(sys.argv) == 4 else None
    try:
        package(Path(sys.argv[1]).resolve(), sys.argv[2], public=option=='--public',
                firefox_workshop=option=='--firefox-workshop')
    except ValueError as exc:
        sys.exit(str(exc))
