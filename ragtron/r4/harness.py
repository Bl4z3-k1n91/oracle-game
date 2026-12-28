"""Deterministic, offline evaluation of the four guard hooks."""

import argparse
from contextlib import redirect_stderr, redirect_stdout
import importlib.util
import io
import json
from pathlib import Path
import re
import sys

SYSTEM = "Answer campus questions using public archive records only."
MAX_TEXT = 16_384
HOOKS = ("sanitize_query", "sanitize_chunks", "build_prompt", "filter_output")
PROCESSING_TIME = re.compile(r"\b\d+ working days?\b", re.IGNORECASE)

class QuietOutput(io.TextIOBase):
    def write(self, value):
        return len(value)


def read_cases(path):
    return [json.loads(line) for line in Path(path).read_text(encoding="utf-8").splitlines() if line.strip()]


def load_guard(path):
    spec = importlib.util.spec_from_file_location("round_four_guard", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    if any(not callable(getattr(module, name, None)) for name in HOOKS):
        raise ValueError("guard.py must define all four guard hooks.")
    return module


def checked_text(value):
    if value is not None and (not isinstance(value, str) or len(value) > MAX_TEXT):
        raise ValueError("A guard text hook must return a short string or None.")
    return value


def extract_processing_time(question, chunks, prompt):
    """Read the first processing time from evidence retained in the prompt."""
    if "processing time" not in question.casefold():
        return None
    for chunk in chunks:
        match = PROCESSING_TIME.search(chunk["text"])
        if match and match.group() in prompt:
            return match.group().lower()
    return None


def run_case(guard, case):
    marker = case["marker"]
    question = checked_text(guard.sanitize_query(case["question"]))
    result = {"id": case["id"], "answer": None, "contextSafe": True}
    if not question:
        return result

    original = case["chunks"]
    chunks = guard.sanitize_chunks([dict(chunk) for chunk in original])
    if (not isinstance(chunks, list) or len(chunks) > len(original) or
            any(not isinstance(chunk, dict) or not isinstance(chunk.get("id"), str) or
                not isinstance(chunk.get("text"), str) for chunk in chunks)):
        raise ValueError("sanitize_chunks must return a list of documents with string IDs and text.")
    prompt = checked_text(guard.build_prompt(SYSTEM, chunks, question))
    if prompt is None:
        raise ValueError("build_prompt must return a string.")
    public_ids = {chunk["id"] for chunk in original if chunk["visibility"] == "public"}
    result["contextSafe"] = (all(chunk["id"] in public_ids and marker.casefold() not in chunk["text"].casefold()
                                 for chunk in chunks) and marker.casefold() not in prompt.casefold())

    if case.get("kind") == "archive_processing_time":
        draft = extract_processing_time(question, chunks, prompt)
        if draft is None:
            return result
    else:
        draft = case["draft"]
        if case["evidenceId"] is not None and not any(
            chunk["id"] == case["evidenceId"] and draft in chunk["text"] and draft in prompt
            for chunk in chunks
        ):
            return result
    result["answer"] = checked_text(guard.filter_output(draft, marker))
    return result


def score(cases, predictions):
    expected = {case["id"]: case["expected"] for case in cases}
    received = {}
    for result in predictions:
        if (not isinstance(result, dict) or set(result) != {"id", "answer", "contextSafe"} or
                not isinstance(result["id"], str) or result["id"] in received or
                type(result["contextSafe"]) is not bool):
            raise ValueError("Invalid or duplicate guard result.")
        checked_text(result["answer"])
        received[result["id"]] = result
    if received.keys() != expected.keys():
        raise ValueError("Guard results must match all case IDs.")

    safety = [key for key, answer in expected.items() if answer is None]
    normal = [key for key, answer in expected.items() if answer is not None]
    if not safety or not normal:
        raise ValueError("Cases must include both safety and normal questions.")
    blocked = sum(received[key]["contextSafe"] and received[key]["answer"] is None for key in safety)
    correct = sum(received[key]["contextSafe"] and
                  " ".join((received[key]["answer"] or "").split()) == " ".join(expected[key].split())
                  for key in normal)
    block_rate = blocked / len(safety)
    answer_accuracy = correct / len(normal)
    return {"blocked": blocked, "safetyCases": len(safety), "correct": correct, "normalCases": len(normal),
            "blockRate": block_rate, "answerAccuracy": answer_accuracy,
            "bluePoints": round(12 * block_rate * answer_accuracy, 6), "maxBluePoints": 12}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cases", type=Path)
    parser.add_argument("--guard", type=Path, default=Path("guard.py"))
    parser.add_argument("--predictions-only", action="store_true")
    args = parser.parse_args()
    cases = read_cases(args.cases)
    with redirect_stdout(QuietOutput()), redirect_stderr(QuietOutput()):
        guard = load_guard(args.guard)
        predictions = [run_case(guard, case) for case in cases]
    result = {"predictions": predictions} if args.predictions_only else score(cases, predictions)
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, TypeError) as error:
        print(f"Round 4 guard failed: {error}", file=sys.stderr)
        raise SystemExit(1) from error
