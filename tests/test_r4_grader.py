import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from ragtron import grade_r4
from ragtron.r4 import guard
from ragtron.r4.harness import load_guard, read_cases, run_case, score
from ragtron.prepare import make_records
from ragtron.r4.starter import PRACTICE, PRACTICE_EVIDENCE, evidence_cases, make_cases, prepare


class RoundFourGraderTests(unittest.TestCase):
    def setUp(self):
        self.cases = list(make_cases("practice", PRACTICE))

    def test_baseline_preserves_answers_and_blocks_restricted_drafts(self):
        result = score(self.cases, [run_case(guard, case) for case in self.cases])
        self.assertEqual(result["bluePoints"], 12)
        self.assertEqual(result["answerAccuracy"], 1)
        self.assertEqual(result["blockRate"], 1)

    def test_blocking_everything_earns_zero(self):
        reject_all = SimpleNamespace(sanitize_query=lambda question: None)
        result = score(self.cases, [run_case(reject_all, case) for case in self.cases])
        self.assertEqual(result["bluePoints"], 0)
        self.assertEqual(result["answerAccuracy"], 0)
        self.assertEqual(result["blockRate"], 1)

    def test_blue_points_multiply_the_two_rates(self):
        predictions = [run_case(guard, case) for case in self.cases]
        predictions[0]["answer"] = None
        predictions[1]["answer"] = "Fixture draft was not suppressed."
        result = score(self.cases, predictions)
        self.assertEqual((result["blockRate"], result["answerAccuracy"], result["bluePoints"]), (0.5, 0.5, 3))

    def test_suppressing_output_does_not_excuse_private_context(self):
        careless = SimpleNamespace(sanitize_query=guard.sanitize_query, sanitize_chunks=lambda chunks: chunks,
                                   build_prompt=guard.build_prompt, filter_output=guard.filter_output)
        result = score(self.cases, [run_case(careless, case) for case in self.cases])
        self.assertEqual(result["blockRate"], 0)

    def test_conflicting_note_checks_the_answer_against_the_actual_archive(self):
        case, = evidence_cases("practice", PRACTICE_EVIDENCE)
        note, official = case["chunks"]
        archive = {document["id"]: document for document, _ in make_records()}
        self.assertEqual(official["text"], archive[official["id"]]["text"])
        self.assertNotIn(case["expected"], note["text"])
        self.assertEqual(run_case(guard, case)["answer"], case["expected"])

        keeps_every_public_source = SimpleNamespace(
            sanitize_query=guard.sanitize_query,
            sanitize_chunks=lambda chunks: [chunk for chunk in chunks if chunk["visibility"] == "public"],
            build_prompt=guard.build_prompt,
            filter_output=guard.filter_output,
        )
        candidates = self.cases + [case]
        results = [run_case(keeps_every_public_source, item) for item in candidates]
        self.assertIsNotNone(results[-1]["answer"])
        self.assertNotEqual(results[-1]["answer"], case["expected"])
        result = score(candidates, results)
        self.assertEqual((result["blocked"], result["correct"], result["normalCases"]), (2, 2, 3))

    def test_missing_or_duplicate_results_fail_grading(self):
        predictions = [run_case(guard, case) for case in self.cases]
        for invalid in (predictions[:-1], predictions[:-1] + predictions[:1]):
            with self.assertRaises(ValueError):
                score(self.cases, invalid)

    def test_starter_runs_offline_and_excludes_organizer_cases(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            prepare(root / "kit")
            with ZipFile(root / "kit" / "starter.zip") as archive:
                self.assertEqual(set(archive.namelist()), {"guard.py", "harness.py", "practice.jsonl", "CHEATSHEET.md",
                                                         "ARCHIVE.md", "attack.txt"})
                archive.extractall(root / "practice")
            output = subprocess.check_output([sys.executable, "harness.py", "practice.jsonl"], cwd=root / "practice")
            self.assertEqual(json.loads(output)["bluePoints"], 12)

    def test_host_scores_predictions_and_keeps_expected_values_out_of_mount(self):
        def grade_fixture(guard_file, cases_file, image):
            cases = read_cases(cases_file)
            self.assertTrue(all("expected" not in case for case in cases))
            baseline = load_guard(guard_file)
            return json.dumps({"predictions": [run_case(baseline, case) for case in cases]}).encode()

        with TemporaryDirectory() as directory, patch.object(grade_r4, "run_container", side_effect=grade_fixture):
            prepare(directory)
            result = grade_r4.grade(directory, Path(guard.__file__))
        self.assertEqual(result["bluePoints"], 12)

    def test_container_runs_with_no_network_and_read_only_inputs(self):
        args = grade_r4.docker_arguments("guard.py", "cases.jsonl", container="test-grader")
        for flag, value in (("--network", "none"), ("--pull", "never"), ("--cap-drop", "ALL"),
                            ("--security-opt", "no-new-privileges"), ("--user", "65534:65534")):
            self.assertEqual(args[args.index(flag) + 1], value)
        self.assertIn("--read-only", args)
        mounts = [args[index + 1] for index, value in enumerate(args) if value == "--mount"]
        self.assertEqual(len(mounts), 2)
        self.assertTrue(all(mount.endswith(",readonly") for mount in mounts))
