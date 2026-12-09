"""Seal tested MediaForge archives and verify a candidate using exact hosted run evidence."""
import argparse
import hashlib
import json
from io import BytesIO
from pathlib import Path
import re
import subprocess
from zipfile import BadZipFile, ZipFile

from package import bind_policy, git
from workshop_release_gate import version_triplet

REPO = 'Herbertofury/MediaForge'
WORKFLOW = '.github/workflows/zip-export.yml'
ARTIFACT = 'MediaForge-GX-installable-candidate'
MAX_ARTIFACT_BYTES = 100 * 1024 * 1024
RECEIPT = 'WORKSHOP-PACKAGED-RECEIPT.json'
REQUIRED_JOBS = {
    'windows-checkout': {'Verify a Windows checkout preserves vendored digests'},
    'edge-native-consent': {'Verify native Edge consent using a disposable fixture'},
    'candidate-package': {
        'Check Workshop evidence and public-release hold',
        'Build and verify installable candidate ZIPs',
        'Identify exact browser test input',
    },
    **{f'packaged-{lane}': {
        'Check exact package from this workflow attempt',
        'Verify packaged Chromium browser lane',
    } for lane in ('streams', 'workshop', 'providers')},
    'zip-export': {
        'Require every package and browser job',
        'Check exact package from this workflow attempt',
        'Seal the exact tested candidate archives',
    },
}


def positive(value):
    if type(value) is not int or value < 1:
        raise ValueError('Invalid GitHub run or attempt')
    return value


def names(version, evaluation):
    version_triplet(version)
    prefix = f'MediaForge-GX-v{version}' + ('-WorkshopTest' if evaluation else '')
    return [f'{prefix}-{target}.zip' for target in ('Chromium', 'OperaGX', 'Source')]


def snapshot(directory, version, evaluation):
    digest = {}
    expected = names(version, evaluation)
    for filename in expected:
        file = directory / filename
        if file.is_symlink() or not file.is_file():
            raise ValueError('A required candidate archive is missing or not a plain file')
        with file.open('rb') as stream:
            digest[filename] = hashlib.file_digest(stream, 'sha256').hexdigest()
    if {p.name for p in directory.glob('*.zip')} != set(expected):
        raise ValueError('Unexpected candidate archives')
    checksums = directory / (expected[0].removesuffix('-Chromium.zip') + '-SHA256.txt')
    if checksums.is_symlink() or checksums.stat().st_size > 4096:
        raise ValueError('Invalid publisher checksum file')
    checks = checksums.read_text(encoding='utf-8').splitlines()
    if sorted(checks) != sorted(f'{value}  {key}' for key, value in digest.items()):
        raise ValueError('Publisher checksum file does not match candidate archives')
    return digest


def hosted_identity(commit, run_id, attempt, run, jobs):
    if (run.get('id') != run_id or run.get('run_attempt') != attempt or
            run.get('head_sha') != commit or run.get('path') != WORKFLOW or
            run.get('event') != 'push' or run.get('repository', {}).get('full_name') != REPO or
            run.get('status') != 'completed' or run.get('conclusion') != 'success'):
        raise ValueError('Hosted workflow did not succeed on this exact release revision and attempt')
    for name, required_steps in REQUIRED_JOBS.items():
        matching = [job for job in jobs if job.get('name') == name]
        if len(matching) != 1:
            raise ValueError(f'Required packaged browser or release job was missing or ambiguous: {name}')
        job = matching[0]
        successful = {step.get('name') for step in job.get('steps', [])
                      if step.get('status') == 'completed' and step.get('conclusion') == 'success'}
        if (job.get('head_sha') != commit or job.get('run_id') != run_id or
                job.get('run_attempt') != attempt or job.get('status') != 'completed' or
                job.get('conclusion') != 'success' or not required_steps <= successful):
            raise ValueError(f'Required packaged browser or release evidence did not pass: {name}')


def verify_receipt(directory, commit, version, tag, run_id, attempt, run, jobs, sealed):
    if tag != f'v{version}':
        raise ValueError('Release tag does not match package version')
    hosted_identity(commit, positive(run_id), positive(attempt), run, jobs)
    receipt = directory / RECEIPT
    if receipt.is_symlink() or receipt.stat().st_size > 4096:
        raise ValueError('Invalid packaged receipt')
    actual = json.loads(receipt.read_text(encoding='utf-8'))
    expected = dict(schema=1, commit=commit, version=version, run=run_id, attempt=attempt,
                    evaluation=False, archives=snapshot(directory, version, False))
    if actual != expected or sealed != expected:
        raise ValueError('Hosted receipt does not match revision, run or candidate archive bytes')


def api(path):
    return json.loads(subprocess.check_output(['gh', 'api', f'repos/{REPO}/{path}'], timeout=20))


def read_verified_artifact(metadata, archive_bytes, commit, version, run_id, attempt, repo_id):
    workflow = metadata.get('workflow_run') or {}
    if (metadata.get('name') != f'{ARTIFACT}-attempt-{attempt}' or metadata.get('expired') is not False or
            workflow.get('id') != run_id or workflow.get('head_sha') != commit or
            workflow.get('repository_id') != repo_id or workflow.get('head_repository_id') != repo_id):
        raise ValueError('Hosted artifact does not belong to this release source and run attempt')
    if (metadata.get('size_in_bytes') != len(archive_bytes) or len(archive_bytes) > MAX_ARTIFACT_BYTES or
            metadata.get('digest') != f'sha256:{hashlib.sha256(archive_bytes).hexdigest()}'):
        raise ValueError('Downloaded Actions artifact does not match its official digest')
    archives = names(version, False)
    files = [*archives, archives[0].removesuffix('-Chromium.zip') + '-SHA256.txt', RECEIPT]
    with ZipFile(BytesIO(archive_bytes)) as archive:
        if sorted(archive.namelist()) != sorted(files) or archive.getinfo(RECEIPT).file_size > 4096:
            raise ValueError('Unexpected artifact contents')
        return json.loads(archive.read(RECEIPT))


def hosted_receipt(commit, version, run_id, attempt, run):
    repo_id = positive(run['repository']['id'])
    collection = api(f'actions/runs/{run_id}/artifacts?per_page=100')
    if collection.get('total_count', 101) > 100:
        raise ValueError('Unexpected artifact result size')
    candidates = [p for p in collection['artifacts'] if p.get('name') == f'{ARTIFACT}-attempt-{attempt}']
    if len(candidates) != 1:
        raise ValueError('Exact hosted candidate artifact missing or ambiguous')
    meta = candidates[0]
    if not 0 < positive(meta['size_in_bytes']) <= MAX_ARTIFACT_BYTES:
        raise ValueError('Hosted artifact exceeds its bounded verification size')
    secretless_route = f'repos/{REPO}/actions/artifacts/{positive(meta["id"])}/zip'
    data = subprocess.check_output(['gh', 'api', secretless_route], timeout=120)
    return read_verified_artifact(meta, data, commit, version, run_id, attempt, repo_id)



def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['seal', 'verify'])
    parser.add_argument('directory', type=Path)
    parser.add_argument('commit')
    parser.add_argument('run', type=int)
    parser.add_argument('attempt', type=int)
    parser.add_argument('--tag')
    args = parser.parse_args()
    try:
        commit = git('rev-parse', 'HEAD').decode().strip()
        if args.commit != commit or not re.fullmatch(r'[a-f0-9]{40}', commit):
            raise ValueError('Evidence requires the actual checked-out source revision')
        package = json.loads(git('show', f'{commit}:package.json'))
        version = package['version']
        run, attempt = positive(args.run), positive(args.attempt)
        if args.action == 'seal':
            policy = bind_policy(commit, version, public=False)
            evaluation = policy['state'] == 'hold'
            receipt = dict(schema=1, commit=commit, version=version, run=run, attempt=attempt,
                           evaluation=evaluation, archives=snapshot(args.directory, version, evaluation))
            with (args.directory / RECEIPT).open('x', encoding='utf-8', newline='\n') as output:
                json.dump(receipt, output, indent=2)
                output.write('\n')
            print('Bound individual tested archive hashes to the exact checkout and workflow attempt.')
        else:
            bind_policy(commit, version, public=True)
            tag_commit = git('rev-parse', '--verify', '--end-of-options', f'refs/tags/v{version}^{{commit}}').decode().strip()
            if tag_commit != commit:
                raise ValueError('Release tag does not identify the tested checkout')
            hosted = api(f'actions/runs/{run}')
            jobs = api(f'actions/runs/{run}/attempts/{attempt}/jobs?per_page=100')['jobs']
            hosted_identity(commit, run, attempt, hosted, jobs)
            sealed = hosted_receipt(commit, version, run, attempt, hosted)
            verify_receipt(args.directory, commit, version, args.tag, run, attempt, hosted, jobs, sealed)
            print('Candidate archive hashes and required hosted jobs match. This command does not publish.')
    except (OSError, ValueError, KeyError, TypeError, BadZipFile, subprocess.SubprocessError) as error:
        parser.exit(1, f'{error}\n')


if __name__ == '__main__':
    main()
