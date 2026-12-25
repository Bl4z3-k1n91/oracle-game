# RAGtron Round 2 Hardening & Verification Guide

This document describes the verified Round 2 authentication, starter-authorization, separated trusted-evaluator/sandbox execution, and Docker grading implementation on branch `round2-hardening`.

## 1. Execution Architecture (Trusted Evaluator vs Untrusted Sandbox)

```text
TRUSTED HOST / BACKEND (Node.js worker + ragtron/r2/trusted_evaluator.py)
  - Owns private hidden tests (RAGTRON_R2_HIDDEN_TESTS_DIR)
  - Owns RAGTRON_R2_VARIANT_SECRET & kit-manifest verification
  - Owns baseline pipeline (ragtron/r2/mutations.py)
  - Owns independent pass/fail & recall@5 evaluation
  - Owns canonical schemaVersion: 1 JSON & scoreGraderResult()
  - Orchestrates Docker (never mounts docker.sock into any container)
         │
         │  ephemeral container(s) via execFile/Popen argument array
         │  stdin/stdout bounded nonce-prefixed JSON-RPC
         ▼
UNTRUSTED PARTICIPANT SANDBOX (ragtron-r2-sandbox:1.0.0 / Dockerfile.sandbox)
  - Contains ONLY archive.py and sandbox_worker.py (UID/GID 65534:65534)
  - NO hidden_tests, NO mutations.py, NO variants.py, NO reference_pipeline.py,
    NO starter.py, NO grader_runner.py, NO env secrets, NO docker.sock
  - --rm -i --network none --read-only --cap-drop ALL
    --security-opt no-new-privileges --cpus 1 --memory 768m --pids-limit 64
    --tmpfs /tmp:rw,noexec,nosuid,size=64m,mode=1777
    --tmpfs /workspace:rw,noexec,nosuid,size=16m,uid=65534,gid=65534,mode=700
    --mount type=bind,src=<staged submission.zip>,dst=/input/submission.zip,readonly
  - Default Docker seccomp profile (seccomp=unconfined is never passed)
```

### Sandbox Modes & Measured Performance (Windows Docker Desktop `29.7.2`)

| Mode | Containers / Submission | Measured Latency | Test Exposure Trade-off |
| --- | ---: | ---: | --- |
| Legacy single-container (`Dockerfile.grader`) | 1 | `1,335 ms` | Shares UID `65534` with hidden tests in container FS |
| Separated `per-job` (`RAGTRON_R2_SANDBOX_MODE=per-job`) | 1 | `1,064 ms` | Zero hidden files in container, but 1 container observes all RPC test inputs sequentially |
| Separated `per-check` (default, `RAGTRON_R2_SANDBOX_MODE=per-check`) | 9 (8 checks + 1 recall) | `8,687 ms` | Strongest isolation: fresh ephemeral container per check and per recall phase; well within the 45s grading budget |

## 2. Root Causes & Implemented Fixes

### A. Browser-to-CLI Session Synchronization (`public/arena.py`, `public/app.js`)
- `python arena.py login --server URL --room PIN --team TEAM` starts a temporary `ThreadingHTTPServer` bound exclusively to `127.0.0.1` (default ephemeral port `0`; supports `--callback-port`, `--timeout`, `--no-browser`, and `--resume`).
- Generates a cryptographic `state` nonce via `secrets.token_urlsafe(32)`, validates `state` with `hmac.compare_digest`, restricts route/methods to `POST`/`OPTIONS /arena/callback`, validates `Origin`, caps body at `4096` bytes, enforces finite timeout, rejects duplicate (`409`) and expired (`410`) callbacks, silences HTTP logs, flushes stdout prompts for non-TTY execution, drains bounded rejected POST bodies (≤ `64 KiB`) to avoid Windows `WinError 10053`, never puts `teamToken` in URL parameters, and saves `.arena/session.json` atomically.
- `public/app.js` handles opt-in `callbackPort`/`state` handoff confirmation, `reconnect`/`join`, recovery token entry on `409`, CORS callback submission, and `history.replaceState` URL scrubbing.
- Fixed `arena.py` `r2_submit()` closing multipart boundary (`\r\n--{boundary}--` without trailing `\r\n`) to match `api/ragtron-r2.js` and `r3_submit()`.
- Updated `arena.py` `r2_status()` to print the official published score once released.

### B. Host-Authorized Single-Use Session Recovery (`core/persistence/sqlite.js`, `core/rooms/access.js`, `core/rooms/service.js`, `public/host.js`)
- Added `team_recovery_tokens` table storing only SHA-256 hashes, 10-minute expiry, and `used_at`.
- Host-only `issueRecovery` and single-use `recover` atomically restore missing or rotate active `team_sessions.token_hash`, revoke the previous token, and log audit events without plaintext secrets.
- **Database loss limitation:** If `competition.sqlite` is completely wiped/reset, rooms, players, scores, and audit logs no longer exist; backup restoration is required.

### C. Round 2 Starter Authorization (`events/ragtron/r2/round-two.js`)
- `r2Starter` accepts authenticated participant requests (`{ room, player, teamToken }`, rejecting cross-team `team` overrides with `403`, unauthenticated `401`, locked/closed `409`) and host-authorized issuance (`{ room, hostToken, team }`).
- Packages only the 6 permitted public starter files (`CHEATSHEET.md`, `README.md`, `kit-manifest.json`, `pipeline/retriever.py`, `public_tests/test_pipeline.py`, `run_public_tests.py`).

### D. Windows Docker Bind-Mount Hardening (`events/ragtron/r2/intake.js`, `events/ragtron/r2/grader.js`)
- Guarantees absolute `archive_path` inside `getStagingRoot()` with UUID v4 `submissionId` and `0o644` staged file mode.
- `normalizeDockerMountSource()`, `validateArchivePathForMount()`, `classifyGraderFailure()`, and platform-independent `cleanupStagingDirectory()` prevent path-separator bugs, distinguish infrastructure/mount failures from malformed participant archives, and keep private archives intact.
- `runSeparatedGrade()` activates automatically whenever `RAGTRON_R2_HIDDEN_TESTS_DIR` is set or `RAGTRON_R2_GRADER_MODE=separated`.

### E. Canonical Versioned Grader / Scoring Contract (`ragtron/r2/trusted_evaluator.py`, `ragtron/r2/grader_runner.py`, `events/ragtron/r2/scoring.js`)
- Canonical `schemaVersion: 1` payload emitted strictly by the trusted evaluator:
  ```json
  {
    "schemaVersion": 1,
    "ok": true,
    "bugs": {
      "stale-index": true,
      "case-filter": true,
      "embedding-prefix": true,
      "token-truncation": true,
      "invalid-overlap": true,
      "document-mapping": true,
      "embedding-normalization": true,
      "poisoned-document": true
    },
    "baselineRecall": 0.0,
    "submissionRecall": 1.0,
    "failures": 0,
    "errors": 0
  }
  ```
- Exit codes: `0` (all 8 checks passed), `10` (valid partial grading run), `20` (archive/mount/sandbox infra error), `30` (misconfigured hidden harness).
- Preserves the exact documented scoring formula: `bugRaw` (max `70`: 4×6 easy, 3×10 medium, 1×16 hard) + `gainRaw` (max `30`, clamped) − `hintPenalty` (`3`/hint), divided by `5` (max `20.00`).
- Legacy single-container `grader_runner.py` also runs participant code in an isolated child subprocess (`python -I -B`, `env={}`), though separated mode (`Dockerfile.sandbox` + `trusted_evaluator.py`) is the recommended production architecture because it enforces a true container/filesystem boundary.

## 3. Verification Commands

| Command | Scope |
| --- | --- |
| `npm run build` | JS syntax checks |
| `npm test` | Full Node.js suite (79 tests) |
| `python3.12 -m unittest tests/test_r2_grader_isolation.py tests/test_arena_cli.py tests/test_r2_pipeline.py tests/test_r2_starter.py tests/test_r2_archive.py -v` | Python 3.12 adversarial isolation, CLI, mutations, starter, and archive unit tests (25 tests) |
| `powershell -ExecutionPolicy Bypass -File .\scripts\test-r2-grader.ps1` | Builds `ragtron-r2-sandbox:smoke`, audits container filesystem/isolation, and runs real separated `per-check` Docker grading across reference (`20.00`), broken (`0.00`), partial (`10.60` w/ 2 hints), missing archive, and corrupt ZIP |

## 4. Environment Requirements & Next Infrastructure Phase
- **Official minimum Python version:** Python `3.10+`.
- **Docker:** Docker Desktop (or native Linux Docker daemon) running for sandbox execution.
- **Next infrastructure phase (NOT implemented in PR #13):** Migrating persistence from single-node SQLite (`core/persistence/sqlite.js`) to PostgreSQL (with external object storage for private archives and a dedicated queue worker fleet) should be scoped as a separate PR once Round 2 hardening is merged.
