"""Entrypoint executed inside the isolated Round 2 Docker grader image.

Untrusted participant code is imported and executed ONLY inside a separate
restricted child subprocess (``python -I -B`` with an empty environment and
piped stdio). The trusted parent process holds real fd 1 exclusively, runs
the hidden harness and trusted baseline locally, and emits the canonical
versioned grading-result schema (``schemaVersion: 1``):

    {
      "schemaVersion": 1,
      "ok": bool,
      "bugs": { "<bug-id>": bool, ... },  # all 8 canonical BUG_IDS
      "baselineRecall": float,            # [0.0, 1.0]
      "submissionRecall": float,          # [0.0, 1.0]
      "failures": int,
      "errors": int
    }
"""

from __future__ import annotations

from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path
import queue
import secrets
import subprocess
import sys
import threading
from types import ModuleType
from typing import Any

from ragtron.r2.archive import ArchiveError, extract_archive
from ragtron.r2.mutations import BUG_IDS, build_broken_pipeline


SCHEMA_VERSION = 1
SUBMISSION = Path("/input/submission.zip")
WORKSPACE = Path("/workspace/submission")
HIDDEN_TESTS = Path("/opt/ragtron-r2/hidden_tests")
PIPELINE_FILE = WORKSPACE / "pipeline" / "retriever.py"
MANIFEST_FILE = WORKSPACE / "kit-manifest.json"
BASELINE_FILE = Path("/workspace/baseline_retriever.py")
WORKER_CALL_TIMEOUT_SECONDS = 5.0
MAX_RPC_LINE_BYTES = 256 * 1024

# Isolated worker script executed in a separate subprocess. It never imports
# the hidden harness, baseline, or grader_runner. All participant stdout and
# OS fd 1 writes are redirected to stderr so they cannot corrupt RPC framing.
_WORKER_SCRIPT = r"""
from importlib.util import module_from_spec, spec_from_file_location
import json
import os
import sys

def _main():
    pipeline_path = sys.argv[1]
    nonce = sys.argv[2]
    prefix = f"__RPC_{nonce}__:"

    # Save the real RPC write fd and point OS fd 1 + Python stdout to stderr.
    rpc_fd = os.dup(1)
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    rpc_out = os.fdopen(rpc_fd, "w", encoding="utf-8", buffering=1)

    def send(payload):
        rpc_out.write(prefix + json.dumps(payload, separators=(",", ":")) + "\n")
        rpc_out.flush()

    try:
        spec = spec_from_file_location("ragtron_r2_submission_retriever", pipeline_path)
        if spec is None or spec.loader is None:
            raise ImportError("cannot load submission retriever")
        mod = module_from_spec(spec)
        spec.loader.exec_module(mod)
        send({"ok": True, "value": "ready"})
    except Exception as exc:
        send({"ok": False, "error": type(exc).__name__, "message": str(exc)[:256]})
        return

    instances = {}
    next_id = 1
    for raw in sys.stdin:
        try:
            req = json.loads(raw)
            op = req.get("op")
            args = req.get("args", [])
            kwargs = req.get("kwargs", {})
            if op == "new_pipeline":
                inst = mod.RetrievalPipeline(*args, **kwargs)
                inst_id = str(next_id)
                next_id += 1
                instances[inst_id] = inst
                send({"ok": True, "value": inst_id})
            elif op == "call_module":
                name = req.get("name")
                if name not in ("validate_chunking", "similarity"):
                    raise ValueError("disallowed module call")
                result = getattr(mod, name)(*args, **kwargs)
                send({"ok": True, "value": result})
            elif op == "call_instance":
                inst_id = req.get("instanceId")
                name = req.get("name")
                if name not in ("index_documents", "filter_documents", "embed_text", "embed_query", "embed_passage", "search"):
                    raise ValueError("disallowed instance call")
                inst = instances[inst_id]
                result = getattr(inst, name)(*args, **kwargs)
                send({"ok": True, "value": result})
            elif op == "shutdown":
                send({"ok": True, "value": None})
                return
            else:
                raise ValueError("unknown rpc op")
        except ValueError as exc:
            send({"ok": False, "error": "ValueError", "message": str(exc)[:256]})
        except Exception as exc:
            send({"ok": False, "error": type(exc).__name__, "message": str(exc)[:256]})

if __name__ == "__main__":
    _main()
"""


class GraderConfigError(RuntimeError):
    """Raised when the organizer grader image does not provide a valid harness."""


class _SubprocessParticipantClient:
    """RPC client communicating with an isolated participant Python subprocess."""

    def __init__(self, pipeline_path: Path, timeout: float = WORKER_CALL_TIMEOUT_SECONDS) -> None:
        self._timeout = timeout
        self._nonce = secrets.token_hex(16)
        self._prefix = f"__RPC_{self._nonce}__:"
        self._lines: queue.Queue[str | None] = queue.Queue()
        self._proc = subprocess.Popen(
            [sys.executable, "-I", "-B", "-c", _WORKER_SCRIPT, str(pipeline_path), self._nonce],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env={},
            cwd=str(pipeline_path.parent),
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            close_fds=True,
        )
        assert self._proc.stdout is not None
        self._reader = threading.Thread(target=self._pump_stdout, daemon=True)
        self._reader.start()
        self._ready_error: str | None = None
        try:
            self._wait_response()
        except Exception as exc:
            self._ready_error = str(exc)

    def _pump_stdout(self) -> None:
        assert self._proc.stdout is not None
        try:
            for line in self._proc.stdout:
                if len(line) > MAX_RPC_LINE_BYTES:
                    continue
                if line.startswith(self._prefix):
                    self._lines.put(line[len(self._prefix):])
        finally:
            self._lines.put(None)

    def _wait_response(self) -> Any:
        try:
            raw = self._lines.get(timeout=self._timeout)
        except queue.Empty as exc:
            self.close()
            raise RuntimeError("participant worker timed out") from exc
        if raw is None:
            raise RuntimeError("participant worker exited unexpectedly")
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise RuntimeError("participant worker returned invalid JSON") from exc
        if not isinstance(payload, dict):
            raise RuntimeError("participant worker returned malformed response")
        if payload.get("ok") is True:
            return payload.get("value")
        error_type = payload.get("error")
        message = str(payload.get("message") or "participant error")
        if error_type == "ValueError":
            raise ValueError(message)
        raise RuntimeError(f"{error_type}: {message}")

    def request(self, payload: dict[str, Any]) -> Any:
        if self._ready_error is not None:
            raise RuntimeError(self._ready_error)
        if self._proc.poll() is not None or self._proc.stdin is None:
            raise RuntimeError("participant worker is not running")
        try:
            self._proc.stdin.write(json.dumps(payload, separators=(",", ":")) + "\n")
            self._proc.stdin.flush()
        except OSError as exc:
            raise RuntimeError("participant worker pipe closed") from exc
        return self._wait_response()

    def close(self) -> None:
        if self._proc.poll() is None:
            try:
                if self._proc.stdin is not None:
                    self._proc.stdin.write(json.dumps({"op": "shutdown"}) + "\n")
                    self._proc.stdin.flush()
            except OSError:
                pass
            try:
                self._proc.wait(timeout=1.0)
            except subprocess.TimeoutExpired:
                self._proc.kill()
                self._proc.wait(timeout=2.0)
        for stream in (self._proc.stdin, self._proc.stdout):
            if stream is not None:
                try:
                    stream.close()
                except OSError:
                    pass


class _RemotePipelineProxy:
    def __init__(self, client: _SubprocessParticipantClient, instance_id: str) -> None:
        self._client = client
        self._instance_id = instance_id

    def _call(self, name: str, *args: Any, **kwargs: Any) -> Any:
        return self._client.request({"op": "call_instance", "instanceId": self._instance_id, "name": name, "args": args, "kwargs": kwargs})

    def index_documents(self, documents: list[dict[str, Any]]) -> Any:
        return self._call("index_documents", documents)

    def filter_documents(self, department: str) -> Any:
        return self._call("filter_documents", department)

    def embed_text(self, text: str) -> Any:
        return self._call("embed_text", text)

    def embed_query(self, query: str) -> Any:
        return self._call("embed_query", query)

    def embed_passage(self, passage: str, *, max_tokens: int | None = None) -> Any:
        kwargs = {} if max_tokens is None else {"max_tokens": max_tokens}
        return self._call("embed_passage", passage, **kwargs)

    def search(self, query: str, *, limit: int = 5, department: str | None = None) -> Any:
        kwargs: dict[str, Any] = {"limit": limit}
        if department is not None:
            kwargs["department"] = department
        return self._call("search", query, **kwargs)


class _RemoteSubmissionModule:
    def __init__(self, client: _SubprocessParticipantClient) -> None:
        self._client = client

    def RetrievalPipeline(self, *args: Any, **kwargs: Any) -> _RemotePipelineProxy:  # noqa: N802
        inst_id = self._client.request({"op": "new_pipeline", "args": args, "kwargs": kwargs})
        return _RemotePipelineProxy(self._client, inst_id)

    def validate_chunking(self, chunk_size: int, overlap: int) -> Any:
        return self._client.request({"op": "call_module", "name": "validate_chunking", "args": [chunk_size, overlap]})

    def similarity(self, left: list[float], right: list[float]) -> Any:
        return self._client.request({"op": "call_module", "name": "similarity", "args": [left, right]})


def _emit(payload: dict[str, Any]) -> None:
    stream = sys.__stdout__ or sys.stdout
    stream.write(json.dumps(payload, sort_keys=True) + "\n")
    stream.flush()


def _verify_submission_mount(path: Path) -> None:
    try:
        if not path.exists() or not path.is_file():
            raise ArchiveError("archive mount is unavailable at /input/submission.zip")
        with path.open("rb") as stream:
            stream.read(1)
    except ArchiveError:
        raise
    except OSError as error:
        raise ArchiveError(f"archive mount is unreadable at /input/submission.zip: {error.strerror or error}") from error


def _load_module(name: str, path: Path) -> ModuleType:
    spec = spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load module from {path}")
    module = module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def _load_manifest() -> dict[str, Any]:
    try:
        manifest = json.loads(MANIFEST_FILE.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ArchiveError("kit manifest is unreadable or invalid JSON") from error
    variant_id = manifest.get("variantId")
    if not isinstance(variant_id, str) or not variant_id or any(ch not in "0123456789abcdef" for ch in variant_id.lower()):
        raise ArchiveError("kit manifest has an invalid variantId")
    return manifest


def _load_hidden_harness() -> ModuleType:
    if not HIDDEN_TESTS.is_dir():
        raise GraderConfigError("hidden test directory is missing")
    candidates = sorted(HIDDEN_TESTS.glob("*.py"))
    for candidate in candidates:
        if candidate.name.startswith("_"):
            continue
        module = _load_module(f"ragtron_r2_hidden_{candidate.stem}", candidate)
        if callable(getattr(module, "evaluate", None)):
            return module
    raise GraderConfigError("hidden test harness must export evaluate(submission, baseline, manifest)")


def _normalize_result(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise GraderConfigError("hidden harness evaluate() must return a dict")
    bugs = raw.get("bugs")
    if not isinstance(bugs, dict) or set(bugs.keys()) != set(BUG_IDS) or not all(isinstance(v, bool) for v in bugs.values()):
        raise GraderConfigError("hidden harness must report all eight canonical bug IDs as booleans")
    baseline_recall = raw.get("baselineRecall")
    submission_recall = raw.get("submissionRecall")
    for name, value in (("baselineRecall", baseline_recall), ("submissionRecall", submission_recall)):
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not (0.0 <= float(value) <= 1.0):
            raise GraderConfigError(f"hidden harness returned invalid {name}")
    failures = raw.get("failures", sum(1 for passed in bugs.values() if not passed))
    errors = raw.get("errors", 0)
    if isinstance(failures, bool) or not isinstance(failures, int) or failures < 0:
        raise GraderConfigError("hidden harness returned invalid failures count")
    if isinstance(errors, bool) or not isinstance(errors, int) or errors < 0:
        raise GraderConfigError("hidden harness returned invalid errors count")
    ok = all(bugs.values()) and failures == 0 and errors == 0
    return {
        "schemaVersion": SCHEMA_VERSION,
        "ok": ok,
        "bugs": {bug_id: bugs[bug_id] for bug_id in BUG_IDS},
        "baselineRecall": float(baseline_recall),
        "submissionRecall": float(submission_recall),
        "failures": failures,
        "errors": errors,
    }


def evaluate_in_isolation(pipeline_file: Path, baseline_module: ModuleType, harness: ModuleType, manifest: dict[str, Any], *, timeout: float = WORKER_CALL_TIMEOUT_SECONDS) -> dict[str, Any]:
    """Run the hidden harness against untrusted participant code in a separate subprocess."""
    client = _SubprocessParticipantClient(pipeline_file, timeout=timeout)
    try:
        submission_proxy = _RemoteSubmissionModule(client)
        raw_result = harness.evaluate(submission_proxy, baseline_module, manifest)
    finally:
        client.close()
    return _normalize_result(raw_result)


def main() -> None:
    try:
        _verify_submission_mount(SUBMISSION)
        extract_archive(SUBMISSION, WORKSPACE)
        if not PIPELINE_FILE.is_file():
            raise ArchiveError("archive must include pipeline/retriever.py")
        manifest = _load_manifest()
        harness = _load_hidden_harness()

        baseline_source = build_broken_pipeline(variant_id=manifest["variantId"])
        BASELINE_FILE.write_text(baseline_source, encoding="utf-8")
        baseline_module = _load_module("ragtron_r2_baseline_retriever", BASELINE_FILE)

        result = evaluate_in_isolation(PIPELINE_FILE, baseline_module, harness, manifest)
        _emit(result)
        raise SystemExit(0 if result["ok"] else 10)
    except ArchiveError as error:
        error_kind = "mount-unavailable" if "unavailable" in str(error) or "unreadable" in str(error) else "invalid-archive"
        _emit({"schemaVersion": SCHEMA_VERSION, "ok": False, "archiveError": str(error), "errorKind": error_kind})
        raise SystemExit(20) from error
    except GraderConfigError as error:
        _emit({"schemaVersion": SCHEMA_VERSION, "ok": False, "archiveError": str(error), "errorKind": "grader-misconfigured"})
        raise SystemExit(30) from error
    except Exception as error:  # pragma: no cover - defensive runtime guard
        print(f"ragtron-r2-grader runtime error: {type(error).__name__}: {error}", file=sys.stderr)
        _emit({
            "schemaVersion": SCHEMA_VERSION,
            "ok": False,
            "bugs": {bug_id: False for bug_id in BUG_IDS},
            "baselineRecall": 0.0,
            "submissionRecall": 0.0,
            "failures": 0,
            "errors": 1,
        })
        raise SystemExit(10) from error


if __name__ == "__main__":
    main()
