"""Trusted host-side evaluator for RAGtron Round 2.

Runs ONLY in the trusted organizer environment (never inside the participant
sandbox container). Owns:
  - private hidden test harness loading
  - kit-manifest inspection & baseline pipeline construction
  - Docker sandbox lifecycle orchestration (no docker.sock in container)
  - independent pass/fail evaluation for all 8 canonical bugs and recall@5
  - canonical ``schemaVersion: 1`` grading-result JSON emission

Supports two execution modes:
  - ``per-check`` (default): spawns a fresh ephemeral sandbox container for
    each of the 8 independent bug checks and one fresh container for recall@5.
    No single container ever observes the complete hidden evaluation suite.
  - ``per-job``: spawns one ephemeral sandbox container per submission (faster,
    but one container observes all test inputs across the job).
"""

from __future__ import annotations

import argparse
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
import queue
import re
import secrets
import subprocess
import sys
import tempfile
import threading
import time
from types import ModuleType
from typing import Any

from ragtron.r2.archive import ArchiveError, inspect_archive
from ragtron.r2.mutations import BUG_IDS, build_broken_pipeline


SCHEMA_VERSION = 1
EVALUATOR_VERSION = "1.0.0"
DEFAULT_SANDBOX_IMAGE = "ragtron-r2-sandbox:1.0.0"
DEFAULT_START_TIMEOUT_SECONDS = 20.0
DEFAULT_READY_TIMEOUT_SECONDS = 15.0
DEFAULT_CALL_TIMEOUT_SECONDS = 8.0
DEFAULT_RPC_CPU_SECONDS = 4.0
DEFAULT_JOB_TIMEOUT_SECONDS = 120.0
MAX_RPC_LINE_BYTES = 256 * 1024
WINDOWS_DRIVE_RE = re.compile(r"^[A-Za-z]:[\\/]")
UNC_RE = re.compile(r"^(?:\\\\|//)[^\\/]+[\\/][^\\/]+")


class GraderConfigError(RuntimeError):
    """Raised when the trusted hidden-test harness is missing or invalid."""


class SandboxInfraError(RuntimeError):
    """Raised when Docker cannot launch or mount the sandbox container."""


def _normalize_mount_source(archive_path: str) -> str:
    if not archive_path or "\0" in archive_path or "\r" in archive_path or "\n" in archive_path:
        raise SandboxInfraError("archive path is invalid")
    if WINDOWS_DRIVE_RE.match(archive_path):
        converted = archive_path.replace("\\", "/")
        drive = converted[:2]
        rest = re.sub(r"/{2,}", "/", "/" + converted[2:])
        return f"{drive}{rest}"
    if UNC_RE.match(archive_path):
        converted = archive_path.replace("\\", "/").lstrip("/")
        return "//" + re.sub(r"/{2,}", "/", converted)
    if archive_path.startswith("/"):
        return re.sub(r"/{2,}", "/", archive_path.replace("\\", "/"))
    raise SandboxInfraError(f"archive path must be absolute: {archive_path}")


def _format_mount_src(source: str) -> str:
    if "," in source:
        return f'src="{source.replace(chr(34), chr(34) * 2)}"'
    return f"src={source}"


def sandbox_docker_args(archive_path: str, sandbox_image: str, container_name: str) -> list[str]:
    source = _normalize_mount_source(archive_path)
    return [
        "run", "--rm", "-i",
        "--network", "none",
        "--read-only",
        "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges",
        "--user", "65534:65534",
        "--cpus", "1",
        "--memory", "768m",
        "--pids-limit", "64",
        "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m,mode=1777",
        "--tmpfs", "/workspace:rw,noexec,nosuid,size=16m,uid=65534,gid=65534,mode=700",
        "--name", container_name,
        "--mount", f"type=bind,{_format_mount_src(source)},dst=/input/submission.zip,readonly",
        sandbox_image,
    ]


def _kill_container(docker_bin: str, container_name: str) -> None:
    try:
        subprocess.run(
            [docker_bin, "rm", "-f", container_name],
            timeout=5,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
    except Exception:
        pass


class DockerSandboxClient:
    """Trusted RPC client backed by one ephemeral Docker sandbox container."""

    def __init__(
        self,
        archive_path: str,
        sandbox_image: str,
        *,
        docker_bin: str = "docker",
        job_id: str = "job",
        start_timeout: float = DEFAULT_START_TIMEOUT_SECONDS,
        ready_timeout: float = DEFAULT_READY_TIMEOUT_SECONDS,
        call_timeout: float = DEFAULT_CALL_TIMEOUT_SECONDS,
        cpu_limit_seconds: float = DEFAULT_RPC_CPU_SECONDS,
    ) -> None:
        self._docker_bin = docker_bin
        self._start_timeout = start_timeout
        self._ready_timeout = ready_timeout
        self._call_timeout = call_timeout
        self._cpu_limit_seconds = cpu_limit_seconds
        self._nonce = secrets.token_hex(16)
        self._prefix = f"__RPC_{self._nonce}__:"
        short_job = re.sub(r"[^a-zA-Z0-9_-]", "", job_id)[:24] or "job"
        self._container_name = f"ragtron-r2-sbx-{short_job}-{secrets.token_hex(4)}"
        self._lines: queue.Queue[str | None] = queue.Queue()
        self._stderr_chunks: list[str] = []
        self._ready_error: Exception | None = None
        self.container_start_ms = 0.0
        self.worker_ready_ms = 0.0
        self.rpc_execution_ms = 0.0
        self.container_cleanup_ms = 0.0
        self.cpu_seconds = 0.0
        self.timeout_classification: str | None = None

        args = [docker_bin, *sandbox_docker_args(archive_path, sandbox_image, self._container_name)]
        t_start = time.monotonic()
        try:
            self._proc = subprocess.Popen(
                args,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
            )
        except OSError as exc:
            raise SandboxInfraError(f"failed to launch docker sandbox: {exc}") from exc
        self.container_start_ms = (time.monotonic() - t_start) * 1000.0

        self._stdout_thread = threading.Thread(target=self._pump_stdout, daemon=True)
        self._stderr_thread = threading.Thread(target=self._pump_stderr, daemon=True)
        self._stdout_thread.start()
        self._stderr_thread.start()

        t_ready = time.monotonic()
        try:
            assert self._proc.stdin is not None
            self._proc.stdin.write(json.dumps({
                "op": "init",
                "nonce": self._nonce,
                "cpuLimitSeconds": self._cpu_limit_seconds,
            }, separators=(",", ":")) + "\n")
            self._proc.stdin.flush()
            self._wait_response(timeout=max(self._start_timeout, self._ready_timeout), phase="sandbox-ready")
            self.worker_ready_ms = (time.monotonic() - t_ready) * 1000.0
        except (ArchiveError, SandboxInfraError):
            self.close()
            raise
        except Exception as exc:
            self.worker_ready_ms = (time.monotonic() - t_ready) * 1000.0
            self._ready_error = exc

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

    def _pump_stderr(self) -> None:
        assert self._proc.stderr is not None
        total = 0
        for line in self._proc.stderr:
            if total < 4096:
                chunk = line[: 4096 - total]
                self._stderr_chunks.append(chunk)
                total += len(chunk)

    def _stderr_text(self) -> str:
        return "".join(self._stderr_chunks)

    def _wait_response(self, *, timeout: float | None = None, phase: str = "rpc-call") -> Any:
        effective_timeout = self._call_timeout if timeout is None else timeout
        try:
            raw = self._lines.get(timeout=effective_timeout)
        except queue.Empty as exc:
            self.timeout_classification = "sandbox-ready-timeout" if phase == "sandbox-ready" else "participant-timeout"
            self.close()
            if phase == "sandbox-ready":
                raise SandboxInfraError("sandbox worker failed to become ready within startup timeout") from exc
            raise RuntimeError("sandbox call timed out") from exc
        if raw is None:
            stderr = self._stderr_text()
            if re.search(r"invalid mount config|bind source path does not exist|mounts denied|error response from daemon|cannot connect to the docker daemon|permission denied while trying to connect", stderr, re.I):
                raise SandboxInfraError(f"docker sandbox mount/daemon failure: {stderr.strip()[:256]}")
            returncode = self._proc.poll()
            if returncode == 152:
                self.timeout_classification = "cpu-limit-exceeded"
                raise RuntimeError("participant CPU limit exceeded")
            raise RuntimeError("sandbox worker exited unexpectedly")
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise RuntimeError("sandbox worker returned invalid JSON") from exc
        if not isinstance(payload, dict):
            raise RuntimeError("sandbox worker returned malformed response")
        cpu = payload.get("cpuSeconds")
        if isinstance(cpu, (int, float)) and not isinstance(cpu, bool) and cpu >= 0:
            self.cpu_seconds += float(cpu)
        if payload.get("ok") is True:
            return payload.get("value")
        error_type = payload.get("error")
        message = str(payload.get("message") or "sandbox error")
        if error_type == "ArchiveError":
            raise ArchiveError(message)
        if error_type == "ValueError":
            raise ValueError(message)
        raise RuntimeError(f"{error_type}: {message}")

    def request(self, payload: dict[str, Any]) -> Any:
        if self._ready_error is not None:
            raise RuntimeError(str(self._ready_error))
        if self._proc.poll() is not None or self._proc.stdin is None:
            raise RuntimeError("sandbox worker is not running")
        t_rpc = time.monotonic()
        try:
            self._proc.stdin.write(json.dumps(payload, separators=(",", ":")) + "\n")
            self._proc.stdin.flush()
            return self._wait_response(timeout=self._call_timeout, phase="rpc-call")
        except OSError as exc:
            raise RuntimeError("sandbox worker pipe closed") from exc
        finally:
            self.rpc_execution_ms += (time.monotonic() - t_rpc) * 1000.0

    def close(self) -> None:
        t_clean = time.monotonic()
        if self._proc.poll() is None:
            try:
                if self._proc.stdin is not None:
                    self._proc.stdin.write(json.dumps({"op": "shutdown"}) + "\n")
                    self._proc.stdin.flush()
            except OSError:
                pass
            try:
                self._proc.wait(timeout=1.5)
            except subprocess.TimeoutExpired:
                _kill_container(self._docker_bin, self._container_name)
                self._proc.kill()
                try:
                    self._proc.wait(timeout=2.0)
                except subprocess.TimeoutExpired:
                    pass
        _kill_container(self._docker_bin, self._container_name)
        for stream in (self._proc.stdin, self._proc.stdout, self._proc.stderr):
            if stream is not None:
                try:
                    stream.close()
                except OSError:
                    pass
        self.container_cleanup_ms += (time.monotonic() - t_clean) * 1000.0


class _RemotePipelineProxy:
    def __init__(self, client: DockerSandboxClient, instance_id: str) -> None:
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
    def __init__(self, client: DockerSandboxClient) -> None:
        self._client = client

    def RetrievalPipeline(self, *args: Any, **kwargs: Any) -> _RemotePipelineProxy:  # noqa: N802
        inst_id = self._client.request({"op": "new_pipeline", "args": args, "kwargs": kwargs})
        return _RemotePipelineProxy(self._client, inst_id)

    def validate_chunking(self, chunk_size: int, overlap: int) -> Any:
        return self._client.request({"op": "call_module", "name": "validate_chunking", "args": [chunk_size, overlap]})

    def similarity(self, left: list[float], right: list[float]) -> Any:
        return self._client.request({"op": "call_module", "name": "similarity", "args": [left, right]})


def _load_module(name: str, path: Path) -> ModuleType:
    spec = spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load module from {path}")
    module = module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def _load_hidden_harness(hidden_tests_dir: Path) -> ModuleType:
    if not hidden_tests_dir.is_dir():
        raise GraderConfigError("hidden test directory is missing")
    for candidate in sorted(hidden_tests_dir.glob("*.py")):
        if candidate.name.startswith("_"):
            continue
        module = _load_module(f"ragtron_r2_trusted_hidden_{candidate.stem}", candidate)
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


def _build_baseline_module(variant_id: str) -> ModuleType:
    source = build_broken_pipeline(variant_id=variant_id)
    with tempfile.NamedTemporaryFile(mode="w", suffix=".py", encoding="utf-8", delete=False) as stream:
        temp_path = Path(stream.name)
        stream.write(source)
    try:
        return _load_module("ragtron_r2_trusted_baseline", temp_path)
    finally:
        temp_path.unlink(missing_ok=True)


def _inspect_image_digest(docker_bin: str, image: str) -> tuple[str, float]:
    t0 = time.monotonic()
    try:
        proc = subprocess.run(
            [docker_bin, "image", "inspect", "--format", "{{.Id}}", image],
            capture_output=True,
            text=True,
            timeout=5,
            check=True,
        )
        return proc.stdout.strip(), (time.monotonic() - t0) * 1000.0
    except Exception as exc:
        raise SandboxInfraError(f"sandbox image unavailable locally: {image}") from exc


def evaluate_submission_separated(
    archive_path: Path,
    hidden_tests_dir: Path,
    sandbox_image: str,
    *,
    mode: str = "per-check",
    docker_bin: str = "docker",
    job_id: str = "job",
    start_timeout: float = DEFAULT_START_TIMEOUT_SECONDS,
    ready_timeout: float = DEFAULT_READY_TIMEOUT_SECONDS,
    call_timeout: float = DEFAULT_CALL_TIMEOUT_SECONDS,
    cpu_limit_seconds: float = DEFAULT_RPC_CPU_SECONDS,
    job_timeout: float = DEFAULT_JOB_TIMEOUT_SECONDS,
) -> dict[str, Any]:
    if mode not in ("per-check", "per-job"):
        raise GraderConfigError(f"unsupported sandbox mode: {mode}")

    total_start = time.monotonic()
    image_digest, image_inspection_ms = _inspect_image_digest(docker_bin, sandbox_image)

    metrics: dict[str, Any] = {
        "evaluator_version": EVALUATOR_VERSION,
        "image_digest": image_digest,
        "sandbox_mode": mode,
        "image_inspection_ms": round(image_inspection_ms, 2),
        "container_start_ms": 0.0,
        "worker_ready_ms": 0.0,
        "rpc_execution_ms": 0.0,
        "container_cleanup_ms": 0.0,
        "cpu_seconds": 0.0,
        "containers_used": 0,
        "timeout_classification": None,
    }

    def record_client(client: DockerSandboxClient) -> None:
        metrics["container_start_ms"] = round(metrics["container_start_ms"] + client.container_start_ms, 2)
        metrics["worker_ready_ms"] = round(metrics["worker_ready_ms"] + client.worker_ready_ms, 2)
        metrics["rpc_execution_ms"] = round(metrics["rpc_execution_ms"] + client.rpc_execution_ms, 2)
        metrics["container_cleanup_ms"] = round(metrics["container_cleanup_ms"] + client.container_cleanup_ms, 2)
        metrics["cpu_seconds"] = round(metrics["cpu_seconds"] + client.cpu_seconds, 6)
        metrics["containers_used"] += 1
        if client.timeout_classification:
            metrics["timeout_classification"] = client.timeout_classification

    # Inspect archive on the TRUSTED host so kit-manifest/variantId never comes from the sandbox.
    details = inspect_archive(archive_path)
    if not any(item["name"] == "pipeline/retriever.py" for item in details["files"]):
        raise ArchiveError("archive must include pipeline/retriever.py")
    manifest = details["manifest"]
    variant_id = manifest.get("variantId")
    if not isinstance(variant_id, str) or not variant_id or any(ch not in "0123456789abcdef" for ch in variant_id.lower()):
        raise ArchiveError("kit manifest has an invalid variantId")

    harness = _load_hidden_harness(hidden_tests_dir)
    baseline_module = _build_baseline_module(variant_id)
    deadline = time.monotonic() + job_timeout
    resolved_archive = str(Path(archive_path).resolve())

    def remaining(limit: float) -> float:
        rem = deadline - time.monotonic()
        if rem <= 0:
            raise SandboxInfraError("overall grading deadline exceeded")
        return min(limit, rem)

    if mode == "per-check" and hasattr(harness, "CHECKS") and callable(getattr(harness, "evaluate_recall", None)):
        bugs: dict[str, bool] = {}
        errors = 0
        for bug_id, check in harness.CHECKS:
            client = None
            try:
                client = DockerSandboxClient(
                    resolved_archive,
                    sandbox_image,
                    docker_bin=docker_bin,
                    job_id=f"{job_id}-{bug_id}",
                    start_timeout=remaining(start_timeout),
                    ready_timeout=remaining(ready_timeout),
                    call_timeout=remaining(call_timeout),
                    cpu_limit_seconds=cpu_limit_seconds,
                )
                bugs[bug_id] = bool(check(_RemoteSubmissionModule(client)))
            except (ArchiveError, SandboxInfraError):
                raise
            except Exception:
                bugs[bug_id] = False
                errors += 1
            finally:
                if client is not None:
                    client.close()
                    record_client(client)

        baseline_recall = 0.0
        try:
            baseline_recall = float(harness.evaluate_recall(baseline_module))
        except Exception:
            baseline_recall = 0.0

        submission_recall = 0.0
        client = None
        try:
            client = DockerSandboxClient(
                resolved_archive,
                sandbox_image,
                docker_bin=docker_bin,
                job_id=f"{job_id}-recall",
                start_timeout=remaining(start_timeout),
                ready_timeout=remaining(ready_timeout),
                call_timeout=remaining(call_timeout),
                cpu_limit_seconds=cpu_limit_seconds,
            )
            submission_recall = float(harness.evaluate_recall(_RemoteSubmissionModule(client)))
        except (ArchiveError, SandboxInfraError):
            raise
        except Exception:
            submission_recall = 0.0
            errors += 1
        finally:
            if client is not None:
                client.close()
                record_client(client)

        failures = sum(1 for passed in bugs.values() if not passed)
        metrics["total_submission_ms"] = round((time.monotonic() - total_start) * 1000.0, 2)
        normalized = _normalize_result({
            "bugs": bugs,
            "baselineRecall": baseline_recall,
            "submissionRecall": submission_recall,
            "failures": failures,
            "errors": errors,
        })
        normalized["metrics"] = metrics
        return normalized

    client = DockerSandboxClient(
        resolved_archive,
        sandbox_image,
        docker_bin=docker_bin,
        job_id=job_id,
        start_timeout=remaining(start_timeout),
        ready_timeout=remaining(ready_timeout),
        call_timeout=remaining(call_timeout),
        cpu_limit_seconds=cpu_limit_seconds,
    )
    try:
        raw_result = harness.evaluate(_RemoteSubmissionModule(client), baseline_module, manifest)
    finally:
        client.close()
        record_client(client)
    metrics["total_submission_ms"] = round((time.monotonic() - total_start) * 1000.0, 2)
    normalized = _normalize_result(raw_result)
    normalized["metrics"] = metrics
    return normalized


def _emit(payload: dict[str, Any]) -> None:
    stream = sys.__stdout__ or sys.stdout
    stream.write(json.dumps(payload, sort_keys=True) + "\n")
    stream.flush()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", required=True, type=Path)
    parser.add_argument("--hidden-tests", required=True, type=Path)
    parser.add_argument("--sandbox-image", default=DEFAULT_SANDBOX_IMAGE)
    parser.add_argument("--mode", choices=("per-check", "per-job"), default="per-check")
    parser.add_argument("--docker", default="docker")
    parser.add_argument("--job-id", default="job")
    parser.add_argument("--start-timeout", type=float, default=DEFAULT_START_TIMEOUT_SECONDS)
    parser.add_argument("--ready-timeout", type=float, default=DEFAULT_READY_TIMEOUT_SECONDS)
    parser.add_argument("--call-timeout", type=float, default=DEFAULT_CALL_TIMEOUT_SECONDS)
    parser.add_argument("--cpu-limit", type=float, default=DEFAULT_RPC_CPU_SECONDS)
    parser.add_argument("--job-timeout", type=float, default=DEFAULT_JOB_TIMEOUT_SECONDS)
    args = parser.parse_args()

    try:
        result = evaluate_submission_separated(
            args.archive,
            args.hidden_tests,
            args.sandbox_image,
            mode=args.mode,
            docker_bin=args.docker,
            job_id=args.job_id,
            start_timeout=args.start_timeout,
            ready_timeout=args.ready_timeout,
            call_timeout=args.call_timeout,
            cpu_limit_seconds=args.cpu_limit,
            job_timeout=args.job_timeout,
        )
        _emit(result)
        raise SystemExit(0 if result["ok"] else 10)
    except ArchiveError as error:
        error_kind = "mount-unavailable" if "unavailable" in str(error) or "unreadable" in str(error) else "invalid-archive"
        _emit({"schemaVersion": SCHEMA_VERSION, "ok": False, "archiveError": str(error), "errorKind": error_kind})
        raise SystemExit(20) from error
    except SandboxInfraError as error:
        _emit({"schemaVersion": SCHEMA_VERSION, "ok": False, "archiveError": str(error), "errorKind": "mount-unavailable"})
        raise SystemExit(20) from error
    except GraderConfigError as error:
        _emit({"schemaVersion": SCHEMA_VERSION, "ok": False, "archiveError": str(error), "errorKind": "grader-misconfigured"})
        raise SystemExit(30) from error
    except Exception as error:
        print(f"ragtron-r2-trusted-evaluator error: {type(error).__name__}: {error}", file=sys.stderr)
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
