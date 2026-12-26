"""Minimal untrusted sandbox entrypoint for RAGtron Round 2.

This module runs INSIDE the isolated ephemeral Docker sandbox container
(``ragtron-r2-sandbox``). It has NO access to hidden tests, mutation rules,
baseline pipelines, organizer secrets, database credentials, Docker sockets,
or external networks.

Protocol (stdin/stdout, newline-delimited JSON):
  1. Host sends ``{"op": "init", "nonce": "<hex>"}`` on stdin.
  2. Sandbox extracts ``/input/submission.zip`` safely into ``/workspace/submission``,
     redirects OS fd 1 -> fd 2 and ``sys.stdout = sys.stderr`` BEFORE importing
     participant code, imports ``pipeline/retriever.py``, and replies with
     ``__RPC_<nonce>__:{"ok":true,"value":"ready"}`` on its private RPC fd.
  3. Host sends individual bounded RPC calls (``new_pipeline``, ``call_module``,
     ``call_instance``, ``shutdown``). Only return values of individual calls are
     returned; this container NEVER produces an authoritative grading result.
"""

from __future__ import annotations

from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path
import sys
import time
from typing import Any

try:
    import resource as _resource
except ImportError:  # pragma: no cover - Windows host unit tests
    _resource = None

# Ensure /opt/ragtron-r2-sandbox is importable even under `python -I`.
_HERE = str(Path(__file__).resolve().parent)
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

from archive import ArchiveError, extract_archive


SUBMISSION = Path("/input/submission.zip")
WORKSPACE = Path("/workspace/submission")
PIPELINE_FILE = WORKSPACE / "pipeline" / "retriever.py"
ALLOWED_MODULE_CALLS = frozenset({"validate_chunking", "similarity"})
ALLOWED_INSTANCE_CALLS = frozenset({
    "index_documents",
    "filter_documents",
    "embed_text",
    "embed_query",
    "embed_passage",
    "search",
})
MAX_REQUEST_BYTES = 256 * 1024
MAX_RESPONSE_BYTES = 256 * 1024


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


def main() -> None:
    # Read initialization handshake before redirecting fd 1 / importing untrusted code.
    init_line = sys.stdin.readline(MAX_REQUEST_BYTES + 1)
    if not init_line or len(init_line) > MAX_REQUEST_BYTES:
        raise SystemExit(21)
    try:
        init = json.loads(init_line)
    except json.JSONDecodeError as error:
        raise SystemExit(21) from error
    nonce = init.get("nonce")
    if init.get("op") != "init" or not isinstance(nonce, str) or len(nonce) < 16 or not nonce.isalnum():
        raise SystemExit(21)
    prefix = f"__RPC_{nonce}__:"

    # Detach real RPC fd from OS fd 1 before any participant code runs so
    # print(), sys.__stdout__.write(), and os.write(1, ...) cannot corrupt framing.
    rpc_fd = os.dup(1)
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    rpc_out = os.fdopen(rpc_fd, "w", encoding="utf-8", buffering=1)

    def send(payload: dict[str, Any]) -> None:
        encoded = json.dumps(payload, separators=(",", ":"))
        if len(encoded) > MAX_RESPONSE_BYTES:
            encoded = json.dumps({"ok": False, "error": "ResponseTooLarge", "message": "response exceeded limit"}, separators=(",", ":"))
        rpc_out.write(prefix + encoded + "\n")
        rpc_out.flush()

    try:
        _verify_submission_mount(SUBMISSION)
        extract_archive(SUBMISSION, WORKSPACE)
        if not PIPELINE_FILE.is_file():
            raise ArchiveError("archive must include pipeline/retriever.py")
    except ArchiveError as error:
        error_kind = "mount-unavailable" if "unavailable" in str(error) or "unreadable" in str(error) else "invalid-archive"
        send({"ok": False, "error": "ArchiveError", "errorKind": error_kind, "message": str(error)[:256]})
        raise SystemExit(20) from error

    # Enforce hard POSIX CPU-time limit before importing untrusted participant code.
    cpu_limit = init.get("cpuLimitSeconds")
    if _resource is not None and isinstance(cpu_limit, (int, float)) and not isinstance(cpu_limit, bool) and cpu_limit > 0:
        hard_limit = max(1, int(cpu_limit))
        try:
            _resource.setrlimit(_resource.RLIMIT_CPU, (hard_limit, hard_limit))
        except (ValueError, OSError):
            pass

    try:
        t0 = time.process_time()
        spec = spec_from_file_location("ragtron_r2_submission_retriever", PIPELINE_FILE)
        if spec is None or spec.loader is None:
            raise ImportError("cannot load submission retriever")
        mod = module_from_spec(spec)
        spec.loader.exec_module(mod)
        send({"ok": True, "value": "ready", "cpuSeconds": round(time.process_time() - t0, 6)})
    except Exception as exc:
        send({"ok": False, "error": type(exc).__name__, "message": str(exc)[:256]})
        raise SystemExit(0)

    instances: dict[str, Any] = {}
    next_id = 1
    while True:
        raw = sys.stdin.readline(MAX_REQUEST_BYTES + 1)
        if not raw:
            break
        if len(raw) > MAX_REQUEST_BYTES:
            send({"ok": False, "error": "RequestTooLarge", "message": "request exceeded limit"})
            break
        call_cpu_start = time.process_time()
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
                send({"ok": True, "value": inst_id, "cpuSeconds": round(time.process_time() - call_cpu_start, 6)})
            elif op == "call_module":
                name = req.get("name")
                if name not in ALLOWED_MODULE_CALLS:
                    raise ValueError("disallowed module call")
                result = getattr(mod, name)(*args, **kwargs)
                send({"ok": True, "value": result, "cpuSeconds": round(time.process_time() - call_cpu_start, 6)})
            elif op == "call_instance":
                inst_id = req.get("instanceId")
                name = req.get("name")
                if name not in ALLOWED_INSTANCE_CALLS:
                    raise ValueError("disallowed instance call")
                inst = instances[inst_id]
                result = getattr(inst, name)(*args, **kwargs)
                send({"ok": True, "value": result, "cpuSeconds": round(time.process_time() - call_cpu_start, 6)})
            elif op == "shutdown":
                send({"ok": True, "value": None, "cpuSeconds": round(time.process_time() - call_cpu_start, 6)})
                return
            else:
                raise ValueError("unknown rpc op")
        except ValueError as exc:
            send({"ok": False, "error": "ValueError", "message": str(exc)[:256], "cpuSeconds": round(time.process_time() - call_cpu_start, 6)})
        except Exception as exc:
            send({"ok": False, "error": type(exc).__name__, "message": str(exc)[:256], "cpuSeconds": round(time.process_time() - call_cpu_start, 6)})


if __name__ == "__main__":
    main()
