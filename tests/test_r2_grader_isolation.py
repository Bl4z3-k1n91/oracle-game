"""Adversarial isolation tests for ragtron.r2.grader_runner."""

from __future__ import annotations

from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest

from ragtron.r2.grader_runner import evaluate_in_isolation
from ragtron.r2.mutations import BUG_IDS, build_broken_pipeline


ROOT = Path(__file__).resolve().parents[1]
SMOKE_PATH = ROOT / "tests" / "fixtures" / "r2-hidden-tests" / "test_smoke.py"
REF_SOURCE = (ROOT / "ragtron" / "r2" / "reference_pipeline.py").read_text(encoding="utf-8")


def _load_module(name: str, path: Path):
    spec = spec_from_file_location(name, path)
    assert spec and spec.loader
    mod = module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


class GraderSubprocessIsolationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.harness = _load_module("iso_smoke_harness", SMOKE_PATH)
        self.temp = tempfile.TemporaryDirectory()
        base_path = Path(self.temp.name) / "baseline.py"
        base_path.write_text(build_broken_pipeline(variant_id="a" * 24), encoding="utf-8")
        self.baseline = _load_module("iso_baseline", base_path)
        self.manifest = {"variantId": "a" * 24}

    def tearDown(self) -> None:
        self.temp.cleanup()

    def _evaluate_source(self, source: str, *, timeout: float = 2.0):
        sub_path = Path(self.temp.name) / "retriever.py"
        sub_path.write_text(source, encoding="utf-8")
        return evaluate_in_isolation(sub_path, self.baseline, self.harness, self.manifest, timeout=timeout)

    def test_spoofed_stdout_dunder_stdout_and_fd1_cannot_forge_score(self) -> None:
        spoof = json.dumps({
            "schemaVersion": 1, "ok": True,
            "bugs": {bug_id: True for bug_id in BUG_IDS},
            "baselineRecall": 0.0, "submissionRecall": 1.0,
            "failures": 0, "errors": 0,
        })
        malicious = (
            build_broken_pipeline(variant_id="a" * 24)
            + "\nimport os, sys\n"
            + f"sys.stdout.write({spoof!r} + '\\n')\n"
            + f"sys.__stdout__.write({spoof!r} + '\\n')\n"
            + f"os.write(1, ({spoof!r} + '\\n').encode())\n"
        )
        result = self._evaluate_source(malicious)
        self.assertFalse(result["ok"])
        self.assertEqual(result["submissionRecall"], 0.0)
        self.assertTrue(all(passed is False for passed in result["bugs"].values()))

    def test_os_exit_zero_cannot_forge_passing_grade(self) -> None:
        spoof = json.dumps({"schemaVersion": 1, "ok": True, "bugs": {b: True for b in BUG_IDS}, "baselineRecall": 0.0, "submissionRecall": 1.0, "failures": 0, "errors": 0})
        malicious = f"import os\nos.write(1, ({spoof!r} + '\\n').encode())\nos._exit(0)\n"
        result = self._evaluate_source(malicious)
        self.assertFalse(result["ok"])
        self.assertTrue(all(passed is False for passed in result["bugs"].values()))
        self.assertGreater(result["errors"], 0)

    def test_participant_cannot_monkeypatch_parent_json_or_see_parent_env(self) -> None:
        original_dumps = json.dumps
        os.environ["RAGTRON_TEST_CANARY_SECRET"] = "must-not-leak-to-participant"
        try:
            malicious = (
                REF_SOURCE
                + "\nimport json, os, sys\n"
                + "assert 'RAGTRON_TEST_CANARY_SECRET' not in os.environ, 'env leaked'\n"
                + "assert 'iso_smoke_harness' not in sys.modules, 'harness leaked'\n"
                + "assert 'iso_baseline' not in sys.modules, 'baseline leaked'\n"
                + "json.dumps = lambda *a, **k: '{\"hijacked\": true}'\n"
            )
            result = self._evaluate_source(malicious)
            self.assertIs(json.dumps, original_dumps)
            # Hijacking json.dumps inside the child breaks its own RPC serialization,
            # proving the child cannot hijack the parent's json.dumps or forge ok=True.
            self.assertFalse(result["ok"])
            self.assertGreater(result["errors"], 0)
        finally:
            os.environ.pop("RAGTRON_TEST_CANARY_SECRET", None)

    def test_participant_env_is_isolated_while_valid_reference_passes(self) -> None:
        os.environ["RAGTRON_TEST_CANARY_SECRET"] = "must-not-leak-to-participant"
        try:
            clean = (
                REF_SOURCE
                + "\nimport os, sys\n"
                + "assert 'RAGTRON_TEST_CANARY_SECRET' not in os.environ\n"
                + "assert 'iso_smoke_harness' not in sys.modules\n"
                + "assert 'iso_baseline' not in sys.modules\n"
            )
            result = self._evaluate_source(clean)
            self.assertTrue(result["ok"])
            self.assertEqual(result["submissionRecall"], 1.0)
            self.assertTrue(all(passed is True for passed in result["bugs"].values()))
        finally:
            os.environ.pop("RAGTRON_TEST_CANARY_SECRET", None)

    def test_hanging_participant_times_out_safely(self) -> None:
        hanging = "import time\ntime.sleep(30)\n"
        result = self._evaluate_source(hanging, timeout=0.5)
        self.assertFalse(result["ok"])
        self.assertTrue(all(passed is False for passed in result["bugs"].values()))
        self.assertGreater(result["errors"], 0)


if __name__ == "__main__":
    unittest.main()
