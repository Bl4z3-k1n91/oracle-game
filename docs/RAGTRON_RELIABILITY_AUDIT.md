# RAGtron Reliability, Database & Worker Audit

Date: 2026-12-27  
Repository: `D:\oracle-game` (`883f68b` + current working tree)

## 1. Persistence & Single-Host SQLite Architecture
- Uses built-in `node:sqlite` (`DatabaseSync`) with WAL mode enabled in `core/persistence/sqlite.js`.
- **Operating constraint:** Intended for **single-host** LAN execution (one Node server process owning the SQLite file). Multi-instance serverless deployment is not supported for stateful live RAGtron grading without migrating off SQLite.
- Atomic transactions (`transaction()`) wrap room state transitions, submission queueing, worker claims, score persistence, and publication.

## 2. Worker Lifecycle & Restart Recovery
- **R1 & R4 (`events/ragtron/worker.js`):** resets interrupted `status='grading'` rows back to `'queued'` on startup; polls every 1s.
- **R2 (`events/ragtron/r2/grader.js`):** uses SQLite global lease slots (`ragtron_r2_worker_slots`), lease expiration, heartbeats, bounded retries for transient infrastructure failures, permanent blocking for `ARCHIVE_*` errors (requiring explicit admin requeue), and lease-aware stale container cleanup.
- **R3 (`events/ragtron/r3-worker.js`):** resets interrupted `status='grading'` rows back to `'queued'` on startup; sequential claim inside `transaction()`; forwards `RAGTRON_R3_IMAGE`.

## 3. Idempotency Guarantees
- R1/R2/R3/R4 Blue require UUIDv4 `submissionId`; duplicate requests with matching SHA-256 return the existing receipt without creating a second grading job. Mismatched hashes return `409`.
- R4 Red upserts per `(room_pin, player_name)` while R4 is `open` (prevents duplicate rows for one team).
- Host close/publish actions are idempotent.

## 4. Backup & Restore Verification
- Added `scripts/backup-db.mjs` using SQLite `VACUUM INTO` (WAL-safe consistent online snapshot) + `PRAGMA integrity_check` + SHA-256 verification.
- Verified by automated test in `tests/ragtron-r4-red-edge-cases.test.mjs`.

## 5. Failure Scenarios Tested
- Interrupted `'grading'` rows recovered on startup (R3 & R4) — `tests/r3-r4-security-audit.test.mjs`.
- Stale/concurrent R2 worker lease fencing — `tests/r2-lease.test.mjs`, `tests/r2-worker.test.mjs`.
- Permanent missing-archive R2 jobs stay blocked (no infinite retry loop) — `tests/r2-worker.test.mjs`.
- Lost HTTP response retry reuses `submissionId` — `tests/test_arena_cli.py`.
- Cross-worker lease-aware Docker cleanup — `tests/r2-worker.test.mjs`.
