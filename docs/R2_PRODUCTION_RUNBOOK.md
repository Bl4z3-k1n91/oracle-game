# RAGtron Round 2 Production Runbook

This runbook documents the verified single-host production setup for RAGtron Round 2 on branch `round2-hardening`.

> **Deployment target:** Self-hosted Node.js + Docker host (Windows Docker Desktop or native Linux Docker daemon). Serverless targets (Vercel) are **not** used for Docker grading; `vercel.json` excludes `data/private/**` on all RAGtron API routes to prevent accidental private-data bundling.

---

## 1. Prerequisites
- **Node.js** `>= 22.5` (uses built-in `node:sqlite`)
- **Python** `>= 3.10` (`ragtron/r2/reference_pipeline.py` uses `zip(..., strict=True)`)
- **Docker** daemon running locally with preloaded images (no online pull during event)
- Minimum **500 MiB** free disk (recommend >= 5 GiB for competition artifacts + logs)
- Private hidden-test directory stored **outside Git** (never inside the participant starter or sandbox image)

## 2. Required Environment Variables

```bash
NODE_ENV=production
RAGTRON_R2_PRODUCTION=1
RAGTRON_R2_GRADER_MODE=separated
RAGTRON_R2_SANDBOX_MODE=per-check
RAGTRON_R2_SANDBOX_IMAGE=ragtron-r2-sandbox:1.0.0
RAGTRON_R2_HIDDEN_TESTS_DIR=/secure/path/to/ragtron/r2/hidden_tests
RAGTRON_R2_VARIANT_SECRET=<at-least-32-random-bytes>
RAGTRON_R2_ARTIFACT_DIR=/secure/path/to/artifacts
RAGTRON_R2_STAGING_DIR=/secure/path/to/staging
RAGTRON_PYTHON=/path/to/python3.12

# Concurrency & bounded queue (defaults shown)
RAGTRON_R2_MAX_CONCURRENT_GRADING_JOBS=2
RAGTRON_R2_MAX_QUEUE_DEPTH=330
RAGTRON_R2_MAX_RETRIES=3

# Separate timeout controls (defaults shown)
RAGTRON_R2_SANDBOX_START_TIMEOUT_MS=20000
RAGTRON_R2_SANDBOX_READY_TIMEOUT_MS=15000
RAGTRON_R2_RPC_WALL_TIMEOUT_MS=8000
RAGTRON_R2_RPC_CPU_SECONDS=4
RAGTRON_R2_JOB_TIMEOUT_MS=120000
```

> **Queue capacity policy:** Capacity defaults to `330` pending jobs (sized for `33 teams × (8 checks + 1 final) = 297` submissions with headroom for retries and synchronized 60-second check bursts). Queueing remains strictly bounded (`503` backpressure above capacity). Accepted jobs are never discarded due to queue wait time.
>
> **Fail-closed guarantee:** In production mode (`NODE_ENV=production` or `RAGTRON_R2_PRODUCTION=1`), `per-job` mode, custom/legacy image overrides, and legacy single-container fallback are explicitly rejected (`PER_JOB_FORBIDDEN_IN_PRODUCTION` / `LEGACY_MODE_FORBIDDEN_IN_PRODUCTION`).

## 3. Docker Image Build & Preload
Build the minimal untrusted sandbox image **before** the event (contains only `archive.py` and `sandbox_worker.py`):

```bash
docker build --pull=false -f ragtron/r2/Dockerfile.sandbox -t ragtron-r2-sandbox:1.0.0 .
docker image inspect --format "{{.Id}}" ragtron-r2-sandbox:1.0.0
```

The smoke image (`ragtron-r2-sandbox:smoke`) is strictly for verification tests and must **not** be used in production without explicit approval.

Verify no `hidden_tests`, `mutations.py`, `variants.py`, `reference_pipeline.py`, `grader_runner.py`, `docker.sock`, or secrets exist in the sandbox image.

## 4. Preflight Command
Run before opening any Round 2 room:

```bash
node scripts/r2-preflight.mjs
node scripts/r2-preflight.mjs --smoke   # also runs real separated Docker smoke grade & cleanup
```

Exits non-zero if any mandatory check fails (Node >= 22.5, Python >= 3.10, Docker daemon, local sandbox image, production config, hidden-test dir, variant secret >= 16 bytes, DB/artifact/staging writability, free disk >= 500 MiB, smoke cleanup).

## 5. Production Sandbox Mode & Isolation
- Always run `RAGTRON_R2_GRADER_MODE=separated` with `RAGTRON_R2_SANDBOX_MODE=per-check`.
- Each submission spawns 9 fresh ephemeral containers (8 independent bug checks + 1 `recall@5` container).
- Container flags: `--rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges --user 65534:65534 --cpus 1 --memory 768m --pids-limit 64`, restricted `noexec,nosuid` tmpfs mounts, default Docker seccomp profile, and read-only single-file bind mount at `/input/submission.zip`.
- `docker.sock` and `RAGTRON_R2_VARIANT_SECRET` are **never** mounted or passed into any container.

## 6. Hidden-Test Directory Configuration
- Place the official organizer hidden test suite outside the repository (e.g. `/secure/path/to/hidden_tests`).
- It must export `evaluate(submission, baseline, manifest)` and, for `per-check` isolation, `CHECKS` (tuple of `(bug_id, fn)`) plus `evaluate_recall(module)`.
- `tests/fixtures/r2-hidden-tests/test_smoke.py` is a **synthetic smoke fixture only** and must not be used as the official competition dataset.

## 7. Database Startup & Worker Startup
- `core/persistence/sqlite.js` enables `PRAGMA busy_timeout = 5000`, `journal_mode = WAL`, and `foreign_keys = ON`, and applies idempotent `ALTER TABLE` migrations on startup.
- Start the server (`npm run dev` / `node dev-server.js`); `startR2Worker()` runs `cleanupStaleR2Containers()` on startup and polls SQLite every second while enforcing the global concurrency limit (`RAGTRON_R2_MAX_CONCURRENT_GRADING_JOBS`) across processes via `BEGIN IMMEDIATE`.

## 8. Room Preparation & R2 Lifecycle
1. Host creates a `ragtron` room via `http://localhost:<PORT>/host.html` and runs Round 1.
2. Host closes and publishes Round 1.
3. Host unlocks/starts Round 2 (`r2Start`).
4. Participants run `python arena.py login --server <URL> --room <PIN> --team <TEAM>` (browser handoff over `127.0.0.1` ephemeral port) and `python arena.py pull r2`.
5. Participants edit `r2/pipeline/retriever.py`, test locally with `arena.py run r2` (0 server calls / 0 containers), optionally request hints (`arena.py hint r2 <bug>` — 3 raw pts once per bug), optionally run `arena.py check r2` (max 8 checks, 60s cooldown), and submit their final archive (`arena.py submit r2`, max 1 final).

## 9. Submission Handling & Queue Monitoring
- `arena.py check r2` and `arena.py submit r2` upload multipart ZIPs to `POST /api/ragtron-r2`.
- Inspect live queue depth via `getR2QueueStats()` (`active`, `maxConcurrent`, `queued`, `retryable`, `blocked`, `graded`, `failed`) and the host dashboard `r2Board`.
- If a team loses its token or browser tab, the host uses **Issue recovery** on `host.html` to generate a single-use 10-minute recovery token (`issueRecovery` -> `recover`), rotating `team_sessions.token_hash` atomically and revoking the old token.

## 10. Timeout & Failure Classification
- **Participant failures** (`failed`, `participant-runtime` / `participant-archive`): syntax/runtime exception, corrupt ZIP, `RLIMIT_CPU` exceeded (`SIGXCPU`/exit `152`), or single RPC wall timeout after worker readiness.
- **Transient infrastructure failures** (`retryable` → `blocked`, `organizer-infrastructure` / `organizer-infrastructure-exhausted`): Docker daemon unavailable, image unavailable, container startup/readiness timeout, or host deadline overrun. Temporary grader-unavailable blocks resume automatically when readiness returns; transient runtime errors retry up to `RAGTRON_R2_MAX_RETRIES` with exponential backoff (`1s, 2s, 4s, ...` capped at `30s`) and **never** become zero scores.
- **Permanent blocked failures** (`blocked`, `organizer-artifact-missing` / `organizer-config-error` / `organizer-infrastructure-exhausted`): missing/unreadable archives, invalid production config, or exhausted retries. These **never** auto-requeue in a loop; after repairing the underlying issue, an administrator must explicitly call `requeueBlockedR2Job(submissionId, { actor: "host" })`.

## 11. Failed Worker & Docker Recovery
- If Node.js or Python crashes mid-job, the job's SQLite lease expires (`150s`), `claimNextR2Job()` re-acquires the same immutable submission, and `completeR2Job()` fences completion with `lease_token`.
- On restart, `startR2Worker()` runs **lease-aware** `cleanupStaleR2Containers()`, skipping any `ragtron-r2-*` / `ragtron-r2-sbx-*` container matching an active unexpired lease owned by another worker, removing only orphaned containers.
- If Docker Desktop stalls: restart Docker Desktop, verify `node scripts/r2-preflight.mjs`, and confirm `blocked` jobs resume automatically once `isR2GraderReady()` returns `true`.

## 12. Staging & Artifact Retention
- Canonical participant archives stay permanently in `RAGTRON_R2_ARTIFACT_DIR/<uuid>.zip` until post-event archival.
- Staged Docker copies under `RAGTRON_R2_STAGING_DIR/<uuid>/submission.zip` are deleted automatically on terminal `graded` or `failed` status and retained while `blocked` / `retryable`.

## 13. Score Verification & Host Publication
- `scoreGraderResult()` formula: `bugRaw` (`4×6 + 3×10 + 1×16 = 70`) + `gainRaw` (`30`, clamped) − `hintPenalty` (`3` per distinct hint), `points = max(0, raw) / 5` (max `20.00`).
- Verify `check` receipts show pass/fail `bugs` only (never recall/score), and `final` scores remain hidden until the host executes `r2Finish` and `r2Publish`.

## 14. Backup Restoration
- Back up `COMPETITION_DB_PATH` (using SQLite online backup or clean stop copy of `.sqlite` + `-wal`/`-shm`) and `RAGTRON_R2_ARTIFACT_DIR` before each round.
- If `competition.sqlite` is completely lost or reset, browser handoff and recovery tokens **cannot** recreate deleted rooms or scores — restore the backup files before restarting the server.

## 15. Post-Event Shutdown
1. Confirm `getR2QueueStats()` shows `active=0, queued=0, retryable=0, blocked=0`.
2. Export final scoreboard & audit log and back up `competition.sqlite` + `RAGTRON_R2_ARTIFACT_DIR`.
3. Stop Node.js server (`stopR2Worker()` stops scheduling cleanly) and verify `docker ps -a --filter "name=ragtron-r2-"` is empty.

## 16. External Event-Day Gates
- [ ] Organizer's official private hidden test suite installed at `RAGTRON_R2_HIDDEN_TESTS_DIR` and verified with `node scripts/r2-preflight.mjs --smoke`.
- [ ] Two independent teams complete a physical LAN rehearsal from `arena.py login` through `r2Publish`.
- [ ] Native Linux host Docker daemon tested if deploying off Windows Docker Desktop.
- [ ] Target event hardware passes load benchmark at the chosen `RAGTRON_R2_MAX_CONCURRENT_GRADING_JOBS`.

## 17. Next Infrastructure Phase (Out of Scope for PR #13)
- Migrating persistence from single-node SQLite to **PostgreSQL**
- Moving private archives to object storage (S3/R2/GCS)
- Distributed multi-host worker fleet & failover
- New React/browser-based participant workspace
