# RAGtron Baseline Architecture & Codebase Audit

Date: 2026-12-27  
Repository: `D:\oracle-game`  
Branch: `integrate/ragtron-r3-r4`  
Integration checkpoint: `883f68b61b7f1c12155c0435796aaf10fea599ac` (parents: `cd38a76` R2 hardening, `cc6ed24` R3/R4)

## 1. System Architecture
Single-host LAN Node.js (`>= 22.5`) HTTP server (`dev-server.js`) using built-in `node:sqlite` (WAL mode), static ESM browser workspaces (`public/`), and isolated Python `>= 3.10` / Docker graders (`ragtron/`). No React/bundler step and no PostgreSQL dependency are used in this branch.

## 2. Four-Round Entry Points & Traceability

| Round | Backend Module | API Route | Worker / Grader | Participant UI / CLI | Key Tests |
| --- | --- | --- | --- | --- | --- |
| R1 Rebuild the Memory | `events/ragtron/round-one.js` | `POST /api/ragtron` | `events/ragtron/worker.js` → `ragtron/grade.py` | `arena.py` (`pull`/`run`/`submit`/`status r1`) | `tests/ragtron-round-one.test.mjs` |
| R2 Find the Sabotage | `events/ragtron/r2/*` | `POST /api/ragtron`, `POST /api/ragtron-r2` | `events/ragtron/r2/grader.js` → `ragtron/r2/trusted_evaluator.py` + `sandbox_worker.py` | `arena.py` (`login`, `pull`, `check`, `hint`, `submit`, `status r2`) | `tests/r2-*.test.mjs`, `tests/test_r2_*.py`, `scripts/test-r2-grader.ps1` |
| R3 Hallucination Court | `events/ragtron/round-three.js`, `events/ragtron/r3-artifacts.js` | `POST /api/ragtron`, `POST /api/ragtron-r3` | `events/ragtron/r3-worker.js` → `ragtron/grade_r3.py` → `ragtron/r3/container_runner.py` | `/ragtron-workspace.html` + `public/r3-compiler.js` (CLI fallback) | `tests/r3-*.test.mjs`, `tests/test_r3_*.py`, `scripts/verify-r3-r4-docker.mjs` |
| R4 Red (Evidence Note) | `events/ragtron/round-four-evidence.js`, `events/ragtron/round-four.js` | `POST /api/ragtron` (`submitEvidence`, `archive`) | Unscored evidence store (`ragtron_r4_evidence_submissions`) | `/ragtron-workspace.html` + `public/r4-compiler.js` (`arena.py submit r4 --red`) | `tests/r4-cli-e2e.test.mjs`, `tests/ragtron-r4-red-edge-cases.test.mjs` |
| R4 Blue (Defence Guard) | `events/ragtron/round-four.js` | `POST /api/ragtron` (`submit`, `practice`, `receipt`, `board`, `finish`, `publish`) | `events/ragtron/worker.js` → `ragtron/grade_r4.py` → `ragtron/r4/harness.py` | `/ragtron-workspace.html` + `public/r4-compiler.js` (`arena.py submit r4`) | `tests/r4-cli-e2e.test.mjs`, `tests/test_r4_grader.py`, `scripts/verify-r3-r4-docker.mjs` |

## 3. Authentication Boundaries
- **Public:** `GET /api/health`, `GET /api/events`, static assets under `public/`, `POST /api/room` (`get` metadata, `create`, `join`).
- **Team-authenticated (`room`, `player`, `teamToken` SHA-256 hash verified):** starter downloads, practice reads, submissions, hints, receipts, R4 Red evidence notes.
- **Host-authenticated (`hostToken` SHA-256 hash verified):** room start/close/unlock, recovery token issuance, round start/finish/publish, host boards, `/api/scores`.
- **Internal server-to-server (`COMPETITION_EVALUATION_SECRET`):** `/api/evaluation`.

## 4. Persistence Schema (`core/persistence/sqlite.js`)
Tables: `game_rooms`, `game_players`, `game_stage_unlocks`, `game_scores`, `game_activity_log`, `competition_round_releases`, `competition_resource_ledger`, `competition_submissions`, `ragtron_r2_rounds`, `ragtron_r2_artifacts`, `ragtron_r2_hints`, `ragtron_r2_worker_slots`, `ragtron_r3_rounds`, `ragtron_r3_submissions`, `ragtron_r4_evidence_submissions`.

## 5. Identified Gaps & Actions Taken
- **Gap:** `dev-server.js` lacked baseline HTTP security headers → **Fixed** (`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Cache-Control: no-store` on `/api/*`).
- **Gap:** Unscored R4 Red entries lacked an explicit typed state → **Fixed** (`scoringStatus: "awaiting_official_rubric"` in `round-four-evidence.js`, `round-four.js`, and UI).
- **Gap:** No unified 4-round preflight or dataset mode gate → **Added** `scripts/validate-datasets.mjs` and `scripts/ragtron-preflight.mjs`.
- **Gap:** No WAL-safe SQLite backup/restore CLI → **Added** `scripts/backup-db.mjs` (`VACUUM INTO` + `PRAGMA integrity_check`).
- **Gap:** No CI workflow → **Added** `.github/workflows/ci.yml`.
- **External gaps (blocked by organizer decisions/inputs):** R4 Red 8-point scoring rubric, R4 Red 1-vs-5 attack cardinality confirmation, and official production datasets replacing synthetic `prepare.py` fixtures.
