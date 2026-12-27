"""Regression coverage for the shared diagnostic download layouts."""
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / ".github/actions/quality-common"))
from quality_support import aggregate, verified_manifest


class SharedAggregationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.workspace = Path(self.temp.name)
        self.directory = self.workspace / "summary"
        self.directory.mkdir()
        self.output_file = self.workspace / "output"
        env = patch.dict(os.environ, GITHUB_RUN_ID="123", GITHUB_RUN_ATTEMPT="1",
                         GITHUB_OUTPUT=str(self.output_file))
        env.start()
        self.addCleanup(env.stop)

    def stage_path(self, stage):
        return self.directory / f"test-ci-{stage}-123-1"

    def write_stage(self, stage, flat=False, passed=True, commit="a" * 40):
        destination = self.directory if flat else self.stage_path(stage)
        payload = json.dumps({"stage": stage, "passed": passed}).encode("utf-8")
        report = destination / "report"
        report.mkdir(parents=True)
        (report / "quality.json").write_bytes(payload)
        (report / "index.html").write_bytes(b"report")
        files = []
        for path in sorted(report.iterdir()):
            data = path.read_bytes()
            files.append({"path": path.relative_to(destination).as_posix(),
                          "size": len(data), "sha256": hashlib.sha256(data).hexdigest()})
        manifest = dict(schema=1, commit=commit, runId="123", attempt="1", files=files)
        (destination / "shared-ci-manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        return destination

    def aggregate(self, stages):
        options = dict(artifact_prefix="test-ci", source_commit="a" * 40,
                       required_stages=json.dumps(stages))
        return aggregate(self.workspace, options, ("linux", "windows", "windows-smoke"),
                         "summary", "Diagnostics", lambda _: None)

    def assert_stage(self, stage):
        destination = self.stage_path(stage)
        verified_manifest(destination, "a" * 40, "123", "1")
        report = json.loads((self.directory / "aggregate.json").read_text(encoding="utf-8"))
        row = next(r for r in report["stages"] if r["stage"] == stage)
        self.assertTrue(row["passed"])
        self.assertTrue((self.directory / row["report"]).is_file())
        self.assertFalse((self.directory / "shared-ci-manifest.json").exists())
        self.assertIn("diagnostics_dir=summary", self.output_file.read_text(encoding="utf-8"))

    def test_flat_linux(self):
        self.write_stage("linux", flat=True)
        self.assertEqual(self.aggregate(["linux"]), 0)
        self.assert_stage("linux")

    def test_flat_windows(self):
        self.write_stage("windows", flat=True)
        self.assertEqual(self.aggregate(["windows"]), 0)
        self.assert_stage("windows")

    def test_named_single_stage(self):
        self.write_stage("linux")
        self.assertEqual(self.aggregate(["linux"]), 0)
        self.assert_stage("linux")

    def test_named_multiple_stages(self):
        for stage in ("linux", "windows", "windows-smoke"):
            self.write_stage(stage)
        self.assertEqual(self.aggregate(["linux", "windows", "windows-smoke"]), 0)
        for stage in ("linux", "windows", "windows-smoke"):
            self.assert_stage(stage)

    def test_flat_missing_required_stage_is_rejected(self):
        self.write_stage("linux", flat=True)
        with self.assertRaisesRegex(ValueError, "exactly one planned stage"):
            self.aggregate(["linux", "windows"])
        self.assertFalse(self.output_file.exists())

    def test_flat_tampered_payload_is_rejected(self):
        self.write_stage("linux", flat=True)
        (self.directory / "report/quality.json").write_text("tampered", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "inventory/digest mismatch"):
            self.aggregate(["linux"])
        self.assertFalse(self.stage_path("linux").exists())

    def test_flat_wrong_commit_is_rejected(self):
        self.write_stage("linux", flat=True, commit="b" * 40)
        with self.assertRaisesRegex(ValueError, "identity mismatch"):
            self.aggregate(["linux"])

    def test_flat_mixed_layout_is_rejected(self):
        self.write_stage("linux", flat=True)
        self.stage_path("linux").mkdir()
        with self.assertRaisesRegex(ValueError, "Mixed flat and named"):
            self.aggregate(["linux"])

    def test_flat_wrong_stage_fails_gate(self):
        self.write_stage("windows", flat=True)
        self.assertEqual(self.aggregate(["linux"]), 1)
        self.assertIn("Stage report mismatch", (self.directory / "aggregate.json").read_text(encoding="utf-8"))

    def test_flat_failed_quality_fails_gate(self):
        self.write_stage("linux", flat=True, passed=False)
        self.assertEqual(self.aggregate(["linux"]), 1)
        self.assertIn("reported failed quality", (self.directory / "aggregate.json").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
