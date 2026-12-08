import copy
import importlib.util
import json
from pathlib import Path
import unittest

root = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("workshop_release_gate", root / "tools/workshop_release_gate.py")
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)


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

    def test_ready_cannot_ignore_candidate_only_rows(self):
        self.policy["state"] = "ready"
        self.policy["requirements"][-1]["status"] = "candidate"
        with self.assertRaisesRegex(ValueError, "acceptance is unfinished"):
            gate.evaluate(self.policy, "0.5.72", public=True)


if __name__ == "__main__":
    unittest.main()
