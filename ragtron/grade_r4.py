"""Score Round 4 guards in the offline grading container."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from uuid import uuid4

from .r4.harness import read_cases, score
from .r4.starter import jsonl

IMAGE = "ragtron-r4-grader:local"
MAX_GUARD_BYTES = 32 * 1024
MAX_RESULT_BYTES = 256 * 1024


def _mount_source(path):
    resolved = str(Path(path).resolve())
    return resolved.replace("\\", "/") if "\\" in resolved else resolved


def docker_arguments(guard, cases, image=IMAGE, *, container):
    return [
        "docker", "run", "--rm", "--name", container, "--pull", "never",
        "--log-driver", "none", "--network", "none", "--read-only",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
        "--user", "65534:65534", "--cpus", "1", "--memory", "256m", "--pids-limit", "32",
        "--tmpfs", "/tmp:rw,noexec,nosuid,size=16m,mode=1777",
        "--mount", f"type=bind,src={_mount_source(guard)},dst=/input/guard.py,readonly",
        "--mount", f"type=bind,src={_mount_source(cases)},dst=/input/cases.jsonl,readonly",
        image,
    ]


def read_bounded(stream):
    output = stream.read(MAX_RESULT_BYTES + 1)
    if len(output) > MAX_RESULT_BYTES:
        raise ValueError("Round 4 grading container returned too much output.")
    return output


def run_container(guard, cases, image):
    container = f"ragtron-r4-{uuid4().hex}"
    try:
        with subprocess.Popen(docker_arguments(guard, cases, image, container=container),
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as process:
            with ThreadPoolExecutor(max_workers=1) as thread:
                output = thread.submit(read_bounded, process.stdout)
                try:
                    payload = output.result(timeout=30)
                    if process.wait(timeout=2):
                        raise ValueError("Round 4 grading container failed.")
                    return payload
                finally:
                    if process.poll() is None:
                        process.kill()
    except (OSError, TimeoutError, subprocess.TimeoutExpired) as error:
        raise ValueError("Round 4 grading container could not run within its limits.") from error
    finally:
        try:
            subprocess.run(["docker", "rm", "-f", container], stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, timeout=5, check=False)
        except (OSError, subprocess.TimeoutExpired):
            pass


def grade(data, submission, *, image=IMAGE):
    with Path(submission).open("rb") as source:
        return grade_guard(data, source.read(MAX_GUARD_BYTES + 1), image=image)


def grade_guard(data, guard, *, image=IMAGE):
    if not guard or len(guard) > MAX_GUARD_BYTES:
        raise ValueError("Submit a nonempty guard.py no larger than 32 KiB.")
    cases = read_cases(Path(data) / "hidden.jsonl")
    with TemporaryDirectory(prefix="ragtron-r4-grade-") as directory:
        workspace = Path(directory)
        guard_file, case_file = workspace / "guard.py", workspace / "cases.jsonl"
        guard_file.write_bytes(guard)
        case_file.write_text(jsonl({key: value for key, value in case.items() if key != "expected"}
                                  for case in cases), encoding="utf-8")
        guard_file.chmod(0o644)
        case_file.chmod(0o644)
        payload = run_container(guard_file, case_file, image)
        try:
            result = json.loads(payload)
            predictions = result["predictions"]
        except (KeyError, ValueError, TypeError) as error:
            raise ValueError("Round 4 grading container returned invalid JSON.") from error
        if not isinstance(predictions, list):
            raise ValueError("Round 4 grader requires a list of predictions.")
        return score(cases, predictions)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", required=True, type=Path)
    parser.add_argument("--submission", required=True, type=Path)
    parser.add_argument("--image", default=IMAGE)
    args = parser.parse_args()
    try:
        if args.submission == Path("-"):
            result = grade_guard(args.data, sys.stdin.buffer.read(MAX_GUARD_BYTES + 1), image=args.image)
        else:
            result = grade(args.data, args.submission, image=args.image)
    except (ValueError, OSError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
