import copy
import importlib.util
import json
from pathlib import Path
import unittest
import hashlib
from io import BytesIO
import sys
import subprocess
from tempfile import TemporaryDirectory
from unittest.mock import patch
from zipfile import ZipFile

root = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(root / 'tools'))
import package as packager
import workshop_publication as proof

spec = importlib.util.spec_from_file_location("workshop_release_gate", root / "tools/workshop_release_gate.py")
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)



class WorkshopPackageDependencyTests(unittest.TestCase):
    def test_static_imports_reexports_and_literal_workers_must_be_packaged(self):
        sources = {
            'workshop.js': b"import { start } from './src/workshop/start.mjs';\n"
                           b"new Worker(new URL('./src/workshop/worker.mjs', import.meta.url), {type: 'module'});",
            'src/workshop/start.mjs': b"export { start } from './shared.mjs';",
            'src/workshop/worker.mjs': b"import './shared.mjs';",
            'src/workshop/shared.mjs': b"export const start=1;",
        }
        packager.ensure_workshop_links(sources.keys(), sources.__getitem__)
        for target in ('src/workshop/start.mjs', 'src/workshop/worker.mjs', 'src/workshop/shared.mjs'):
            with self.subTest(target=target), self.assertRaisesRegex(ValueError, 'missing or not an allowed local module'):
                packager.ensure_workshop_links(sources.keys() - {target}, sources.__getitem__)

    def test_unknown_or_remote_workshop_reference_is_never_packaged(self):
        for reference in ('https://user.example/file.js', './sidepanel.js', '../outside.mjs'):
            with self.subTest(reference=reference), self.assertRaisesRegex(ValueError, 'not an allowed local module'):
                packager.ensure_workshop_links(
                    ('workshop.js', 'sidepanel.js'),
                    lambda name: f"import '{reference}';".encode() if name == 'workshop.js' else b'',
                )


class ReleaseGateTests(unittest.TestCase):
    def setUp(self):
        self.policy = json.loads((root / "docs/workshop-release-gate.json").read_text(encoding="utf-8"))

    def test_hold_keeps_test_builds_and_blocks_public_package_or_bump(self):
        self.policy["state"] = "hold"
        for row in self.policy["requirements"]:
            row["status"] = "pending"
        self.assertEqual(gate.evaluate(self.policy, self.policy["baseline"]), 20)
        with self.assertRaisesRegex(ValueError, "publication is held"):
            gate.evaluate(self.policy, self.policy["baseline"], public=True)
        with self.assertRaisesRegex(ValueError, "publication is held"):
            gate.evaluate(self.policy, "1.0.0")

    def test_no_missing_or_duplicate_gates(self):
        self.policy["requirements"][-1] = copy.deepcopy(self.policy["requirements"][0])
        with self.assertRaisesRegex(ValueError, "exactly once"):
            gate.evaluate(self.policy, "0.5.71")

    def test_verified_needs_scoped_commit_and_run(self):
        row = self.policy["requirements"][0]
        row.update(status="verified", evidence=[])
        with self.assertRaisesRegex(ValueError, "No reviewed acceptance receipt"):
            gate.evaluate(self.policy, "0.5.71")
        row["evidence"] = [{"commit": "a" * 40, "run": "https://example.org/?not-proof", "scope": "Synthetic test"}]
        with self.assertRaisesRegex(ValueError, "Invalid commit, run or scope"):
            gate.evaluate(self.policy, "0.5.71")

    def test_partial_receipts_require_provenance_and_cannot_satisfy_the_gate(self):
        for requirement in self.policy["requirements"]:
            requirement.update(status="pending", evidence=[])
        row = self.policy["requirements"][0]
        row.update(status="candidate", evidence=[{"commit": "a" * 40,
            "run": "https://github.com/Herbertofury/MediaForge/actions/runs/12", "scope": "A tested fixture only."}])
        self.assertEqual(gate.evaluate(self.policy, "0.5.71"), 20)
        with self.assertRaisesRegex(ValueError, "20 acceptance rows open"):
            gate.evaluate(self.policy, "0.5.71", public=True)
        row["evidence"][0]["run"] = "https://example.invalid"
        with self.assertRaisesRegex(ValueError, "Invalid commit, run or scope"):
            gate.evaluate(self.policy, "0.5.71")

    def test_matrix_routes_each_requirement_without_altering_acceptance(self):
        before = copy.deepcopy(self.policy)
        rows = {key: (state, owner, dependencies, receipts)
                for key, state, owner, dependencies, receipts in gate.coverage_rows(self.policy)}
        self.assertEqual(len(rows), 20)
        self.assertEqual({owner for _, owner, _, _ in rows.values()}, {1, 98, *range(99, 106)})
        self.assertEqual(rows['media'][1:3], (1, []))
        self.assertEqual(rows['release-acceptance'][1:3], (98, [1, 105]))
        for row in before['requirements']:
            state, owner, dependencies, receipts = rows[row['key']]
            self.assertEqual((state, receipts), (row['status'], len(row['evidence'])))
            self.assertNotIn(owner, dependencies)
        self.assertEqual(self.policy, before)

    def test_ready_cannot_ignore_candidate_only_rows(self):
        self.policy["state"] = "ready"
        self.policy["requirements"][-1]["status"] = "candidate"
        with self.assertRaisesRegex(ValueError, "acceptance is unfinished"):
            gate.evaluate(self.policy, "0.5.72", public=True)



class AdmissionCommandTests(unittest.TestCase):
    def run_cli(self, *args, policy=None, package=None):
        # Isolate all inputs; run the real script as a subprocess.
        with TemporaryDirectory() as directory:
            tree = Path(directory)
            for name in ('tools/workshop_release_gate.py', 'docs/workshop-release-gate.json', 'package.json'):
                target = tree / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes((root / name).read_bytes())
            if policy is not None:
                (tree / 'docs/workshop-release-gate.json').write_text(policy, encoding='utf-8')
            if package is not None:
                (tree / 'package.json').write_text(package, encoding='utf-8')
            return subprocess.run([sys.executable, '-B', str(tree / 'tools/workshop_release_gate.py'), *args],
                                  cwd=tree, capture_output=True, text=True, encoding='utf-8', timeout=5)

    def synthetic_policy(self):
        policy = json.loads((root / 'docs/workshop-release-gate.json').read_text(encoding='utf-8'))
        for row in policy['requirements']:
            row.update(status='verified', evidence=[{'commit': 'a'*40,
                'run': 'https://github.com/Herbertofury/MediaForge/actions/runs/1', 'scope': 'Synthetic unit input only'}])
        return policy

    def test_machine_admission_fails_even_when_human_inventory_succeeds(self):
        policy = self.synthetic_policy()
        policy['state'] = 'hold'
        policy['requirements'][0].update(status='candidate', evidence=[])
        text = json.dumps(policy)
        inventory = self.run_cli('--matrix', policy=text)
        self.assertEqual(inventory.returncode, 0)
        held = self.run_cli('--admission-json', policy=text)
        self.assertEqual(held.returncode, 1)
        report = json.loads(held.stdout)
        self.assertEqual(report, {'schema': 1, 'scope': 'workshop-ledger-only', 'state': 'held',
            'admitted': False, 'version': json.loads((root / 'package.json').read_text(encoding='utf-8'))['version'],
            'openRequirements': [policy['requirements'][0]['key']]})
        self.assertEqual(held.stderr, '')

    def test_machine_admission_distinguishes_ready_ledger_and_invalid_input(self):
        policy = self.synthetic_policy()
        policy['state'] = 'ready'
        ready = self.run_cli('--admission-json', policy=json.dumps(policy))
        self.assertEqual(ready.returncode, 0)
        self.assertEqual({k:v for k,v in json.loads(ready.stdout).items() if k!='version'},
                         {'schema':1, 'scope':'workshop-ledger-only', 'state':'ready',
                          'admitted':True, 'openRequirements':[]})
        policy['requirements'][0]['status'] = 'candidate'
        for options in ({'policy': '{'}, {'policy': json.dumps(policy)}, {'package': '[0]'}, {'package': '{"version":"bad"}'}):
            with self.subTest(options=list(options)):
                invalid = self.run_cli('--admission-json', **options)
                self.assertEqual(invalid.returncode, 2)
                self.assertEqual(json.loads(invalid.stdout), {'schema':1, 'scope':'workshop-ledger-only',
                    'state':'invalid', 'admitted':False})
                self.assertEqual(invalid.stderr, '')
        mixed = self.run_cli('--admission-json','--matrix')
        self.assertEqual(mixed.returncode, 2)
        self.assertEqual(mixed.stdout, '')


class PackagedEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.commit = 'a' * 40
        self.version, self.run, self.attempt = '0.5.72', 17, 2
        self.hosted = dict(id=self.run, run_attempt=self.attempt, head_sha=self.commit,
                           path=proof.WORKFLOW, event='push',
                           repository={'full_name': proof.REPO, 'id': 42},
                           status='completed', conclusion='success')
        self.jobs = [
            dict(name=job, head_sha=self.commit, run_id=self.run,
                 run_attempt=self.attempt, status='completed', conclusion='success',
                 steps=[dict(name=name, status='completed', conclusion='success') for name in required])
            for job, required in proof.REQUIRED_JOBS.items()
        ]
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.out = Path(self.tmp.name)
        self.archives = proof.names(self.version, False)
        for name in self.archives:
            (self.out / name).write_bytes(('synthetic archive ' + name).encode())
        self.checks = self.out / ('MediaForge-GX-v' + self.version + '-SHA256.txt')
        self.receipt = self.out / proof.RECEIPT
        self.write_seal()
        self.hosted_seal = json.loads(self.receipt.read_text(encoding='utf-8'))

    def write_seal(self):
        archives = {name: hashlib.sha256((self.out / name).read_bytes()).hexdigest()
                    for name in self.archives}
        self.checks.write_text(''.join(f'{value}  {name}\n' for name, value in archives.items()), encoding='utf-8')
        self.receipt.write_text(json.dumps(dict(schema=1, commit=self.commit, version=self.version,
                                               run=self.run, attempt=self.attempt,
                                               evaluation=False, archives=archives)), encoding='utf-8')

    def verify(self, tag='v0.5.72'):
        proof.verify_receipt(self.out, self.commit, self.version, tag, self.run, self.attempt,
                             self.hosted, self.jobs, self.hosted_seal)

    def test_exact_receipt_accepts_and_tag_must_match(self):
        self.verify()
        with self.assertRaisesRegex(ValueError, 'tag'):
            self.verify('v0.5.71')

    def test_unrelated_sha_attempt_or_failed_step_cannot_attest(self):
        self.hosted['head_sha'] = 'b' * 40
        with self.assertRaisesRegex(ValueError, 'exact release revision'):
            self.verify()
        self.hosted['head_sha'] = self.commit
        self.jobs[0]['run_attempt'] = 1
        with self.assertRaisesRegex(ValueError, 'Required packaged browser'):
            self.verify()
        self.jobs[0]['run_attempt'] = self.attempt
        self.jobs[0]['steps'][0]['conclusion'] = 'skipped'
        with self.assertRaisesRegex(ValueError, 'Required packaged browser'):
            self.verify()

    def test_all_release_lanes_are_required_and_cannot_be_duplicated(self):
        for name in proof.REQUIRED_JOBS:
            jobs = [job for job in self.jobs if job['name'] != name]
            with self.subTest(name=name):
                with self.assertRaisesRegex(ValueError, name):
                    proof.hosted_identity(self.commit, self.run, self.attempt, self.hosted, jobs)
        with self.assertRaisesRegex(ValueError, 'packaged-workshop'):
            job = next(job for job in self.jobs if job['name'] == 'packaged-workshop')
            proof.hosted_identity(self.commit, self.run, self.attempt, self.hosted, self.jobs+[job])

    def test_local_reseal_cannot_override_hosted_archive_bytes(self):
        (self.out / self.archives[0]).write_bytes(b'altered')
        with self.assertRaisesRegex(ValueError, 'checksum'):
            self.verify()
        self.write_seal()
        with self.assertRaisesRegex(ValueError, 'Hosted receipt'):
            self.verify()

    def test_artifact_digest_identity_and_size_are_checked(self):
        data = BytesIO()
        with ZipFile(data, 'w') as zipout:
            for file in self.out.iterdir():
                zipout.write(file, file.name)
        archive = data.getvalue()
        metadata = dict(name=proof.ARTIFACT+'-attempt-2', expired=False, size_in_bytes=len(archive),
                        digest='sha256:'+hashlib.sha256(archive).hexdigest(),
                        workflow_run=dict(id=self.run,head_sha=self.commit,repository_id=42,head_repository_id=42))
        args = (self.commit, self.version, self.run, self.attempt, 42)
        self.assertEqual(proof.read_verified_artifact(metadata,archive,*args), self.hosted_seal)
        with self.assertRaisesRegex(ValueError, 'official digest'):
            proof.read_verified_artifact(metadata, b'x' + archive[1:], *args)
        with self.assertRaisesRegex(ValueError, 'does not belong'):
            proof.read_verified_artifact({**metadata, 'name':proof.ARTIFACT+'-attempt-1'}, archive, *args)


class TargetPolicyTests(unittest.TestCase):
    def test_both_sources_are_checked_and_public_requires_same_clean_revision(self):
        policy = json.loads((root / 'docs/workshop-release-gate.json').read_text(encoding='utf-8'))
        policy['state'] = 'hold'
        for row in policy['requirements']:
            row.update(status='pending',evidence=[])
        ready = copy.deepcopy(policy)
        ready['state'] = 'ready'
        for row in ready['requirements']:
            row.update(status='verified', evidence=[dict(commit='a'*40,
                run='https://github.com/Herbertofury/MediaForge/actions/runs/1', scope='Fixture only')])
        with TemporaryDirectory() as temp:
            workspace = Path(temp)
            policy_path = workspace / packager.GATE_POLICY
            policy_path.parent.mkdir()
            policy_path.write_text(json.dumps(ready),encoding='utf-8')
            revision = 'c' * 40
            target_policy, head, dirty = policy, revision, b''
            def mocked_git(*args):
                if args[0]=='ls-tree':
                    return b'policy'
                if args[0]=='show':
                    return json.dumps(target_policy).encode()
                if args[0]=='status':
                    return dirty
                return head.encode()
            with patch.object(packager, 'ROOT', workspace), patch.object(packager, 'git', mocked_git):
                self.assertEqual(packager.bind_policy(revision,'0.5.71',public=False)['state'],'hold')
                with self.assertRaisesRegex(ValueError,'publication is held'):
                    packager.bind_policy(revision,'0.5.71',public=True)
                target_policy, head = ready, 'd' * 40
                with self.assertRaisesRegex(ValueError,'checked-out revision'):
                    packager.bind_policy(revision,'0.5.72',public=True)
                head, dirty = revision,b' M tools/package.py'
                with self.assertRaisesRegex(ValueError,'clean tracked checkout'):
                    packager.bind_policy(revision,'0.5.72',public=True)
                dirty = b''
                self.assertEqual(packager.bind_policy(revision,'0.5.72',public=True)['state'],'ready')


if __name__ == "__main__":
    unittest.main()
