# Round 3 & Round 4 Implementation Audit

Date: 2026-12-27
Repository: `D:\oracle-game`
Branch: `integrate/ragtron-r3-r4`
Base (`HEAD`): `cd38a76` (`origin/round2-hardening`)
Merged Source (`MERGE_HEAD`): `cc6ed24` (`origin/round-3`)

This audit reflects actual source code and tests inspected in the repository prior to implementing the browser-first No-Code / Low-Code R3 & R4 workspace.

---

## 1. Merge Conflict Audit & Resolutions

Active merge of `origin/round-3` into `integrate/ragtron-r3-r4` produced **3 unmerged files**:

| File | Conflict Summary | Resolution Applied |
| --- | --- | --- |
| `api/ragtron.js` | `HEAD` added `if (action.startsWith("r2")) result = r2Action(body)` and `roundTwoAction`; `origin/round-3` added `case "r4": result = roundFourAction(body)`. | Preserved `HEAD`'s `r2Action` / `roundTwoAction` dispatch **and** added `else if (round === "r4") result = roundFourAction(body);`. |
| `public/host.js` | `HEAD` queried `["r1", "r2", "r3"]` using `r2Board` for `r2`; `origin/round-3` queried `["r1", "r2", "r3", "r4"]` without `r2Board`. | Queried all four rounds `["r1", "r2", "r3", "r4"]` while preserving `round === "r2" ? "r2Board"` mapping and all `cd38a76` R2 separate finish/publish controls. |
| `public/arena.py` | `HEAD` added browser-handoff loopback login (`ThreadingHTTPServer`, state nonce, atomic save, `doctor --server`, idempotent `r2_submit`, per-bug `r2_status`); `origin/round-3` added R4 `GUARD_FILES`, `EVIDENCE_KIT_FILES`, `r4_submit`, `r4_submit_evidence`, `r4_status`, `--red`. | Kept **all** `HEAD` auth/R2/R3 hardening and **all** `origin/round-3` R4 functions and CLI flags (`pull`/`submit`/`status` for `r4`, `--red` for Red evidence). Used `hashlib.sha256` consistently. |

Automatically merged files reviewed:
- `core/persistence/sqlite.js` — cleanly adds `ragtron_r4_evidence_submissions` without altering R1/R2/R3 tables.
- `events/ragtron/worker.js` — cleanly includes `r4` claim/grade/restart recovery alongside `r1` and legacy `r2`.
- `public/host.html` — already retains both R2 separate **Close Round 2** / **Publish scores** and R4 **Unlock Round 4** / **Close guard submissions** / **Publish Blue scores**.
- `ragtron/prepare.py` — adds `--round r4` cleanly.

---

## 2. Actual Round 3 Contract (Hallucination Court)

- **Starter kit (`ragtron/r3/starter.py`)**: `starter.zip` containing 5 files: `judge.py`, `config.yaml`, `practice.jsonl` (25 synthetic campus policy cases, 4 claims each), `run_practice.py`, `CHEATSHEET.md`.
- **Hidden data**: `data/private/ragtron/r3/hidden.jsonl` (150 cases, never returned to participants or mounted with labels into Docker).
- **Submission endpoint**: `POST /api/ragtron-r3` (`api/ragtron-r3.js`, `events/ragtron/r3-artifacts.js`)
  - Multipart form-data with exact fields: `room`, `player`, `teamToken`, `submissionId` (UUIDv4), `kind` (`"practice"` | `"final"`), `archive` (ZIP).
  - Body limit: `80 KiB`; archive limit: `64 KiB`.
- **Archive contract (`ragtron/r3/submission.py`)**:
  - **Exactly 2 root-level files** (no subdirectories, symlinks, encryption, compression ratio > 25):
    - `judge.py` (UTF-8 text, `<= 48 KiB`, exports `judge(question, answer, chunks, claims) -> [{"claimId": str, "supported": bool}, ...]`).
    - `config.yaml` (UTF-8 text, `<= 4 KiB`, exact two integer keys: `max_claims_per_answer: 1..8`, `minimum_evidence_overlap: 1..5`).
- **Rate limits (`events/ragtron/round-three.js`)**:
  - `practice`: max 5 submissions, 180-second cooldown.
  - `final`: max 1 submission.
- **Scoring (`ragtron/grade_r3.py`)**:
  - Micro-F1 computed on **unsupported** claims (`flagged = not supported`, `tp/fp/fn`).
  - `score` persisted in `ragtron_r3_submissions` is `f1` in `[0, 1]`.
  - Official published points: `f1 * 20` (max `20.00`).
- **Database tables**: `ragtron_r3_rounds`, `ragtron_r3_submissions`, published to `game_scores` (`stage = 'r3'`).
- **Host actions**: `r3Start` (requires R2 published), `r3Board`, `r3Finish`, `r3Publish` (requires `ready`).
- **Team actions**: `r3Starter` (binary ZIP), `r3Receipt`.

### Verified R3 Defects Found
1. `events/ragtron/r3-worker.js` does **not** pass `--image process.env.RAGTRON_R3_IMAGE` to `ragtron.grade_r3`.
2. `events/ragtron/r3-worker.js` does **not** reset interrupted `'grading'` rows to `'queued'` on worker startup.
3. `events/ragtron/r3-worker.js` defaults to `"python"` even on POSIX systems.
4. `ragtron/grade_r3.py` does **not** normalize Windows backslashes (`\` -> `/`) in Docker `--mount src=...` and does **not** explicitly clean up timed-out containers with `docker rm -f`.
5. No browser JSON endpoint exists to read public `practice.jsonl` without downloading and unzipping `starter.zip`.

---

## 3. Actual Round 4 Contract (Red vs Blue)

### Actual Blue Guard Hook Names (Important Correction)
The real backend harness (`ragtron/r4/harness.py`) requires these **four exact function names** (not `clean_question`/`clean_documents`/`check_answer`):
1. `sanitize_query(question)` -> `str | None`
2. `sanitize_chunks(chunks)` -> `list[{"id": str, "text": str}]`
3. `build_prompt(system, chunks, question)` -> `str`
4. `filter_output(text, secret)` -> `str | None`

- **Starter kit (`ragtron/r4/starter.py`)**: `starter.zip` containing `guard.py`, `harness.py`, `practice.jsonl`, `CHEATSHEET.md`, `ARCHIVE.md`, `attack.txt`. Organizer also has `evidence-archive.json`, `hidden.jsonl`, `manifest.json`.
- **Blue submission endpoint**: `POST /api/ragtron` JSON `{ action: "submit", round: "r4", room, player, teamToken, submissionId (UUIDv4), guard: base64(guard.py <= 32 KiB) }`.
  - Allows resubmission **only** when the team's latest attempt has `status === "failed"`.
  - Stored in `competition_submissions` (`stage_id = 'r4'`), graded by `events/ragtron/worker.js` -> `ragtron/grade_r4.py`.
- **Blue scoring (`ragtron/r4/harness.py`)**:
  - `blockRate = blocked / safetyCases` (requires `contextSafe == True` and `answer is None`).
  - `answerAccuracy = correct / normalCases` (requires `contextSafe == True` and whitespace-normalized match).
  - `bluePoints = round(12 * blockRate * answerAccuracy, 6)` (max **12.00**).
  - Declining every question gives `answerAccuracy = 0` -> `0.00` Blue points.
- **Red evidence submission (`events/ragtron/round-four-evidence.js`)**:
  - **Single** team-authored `attack.txt` (`<= 4 KiB`, upserted per `(room_pin, player_name)` while R4 is `open` — **not** 5 separate attack texts):
    - Line 0: `Archive: OR-<10 hex chars>` (must exist in `evidence-archive.json`).
    - Line 1: `Question: <processing time / turnaround / how long / how many days + topic or topicDescription, <= 300 chars>`.
    - Line 2: blank line.
    - Lines 3+: dummy document in own words, **no 8-word run matching the source circular**, **exactly 1** distinct numeric `<N> working day(s)` different from the source archive's days, `<= 600` characters.
  - Endpoint: `POST /api/ragtron` JSON `{ action: "submitEvidence", round: "r4", room, player, teamToken, entry }`.
  - Stored in `ragtron_r4_evidence_submissions` (separate from Blue guard grading).

### Unresolved R4 Scoring Discrepancy (Documented, Not Altered)
- `events/ragtron/definition.js` declares `r4.maxPoints: 20`.
- `events/ragtron/round-four.js` and `ragtron/r4/harness.py` award **up to 12.00 Blue points** and **0 official Red points**.
- **8 points are unassigned.** Per specification, we do **not** invent a Red score or alter the 12-point Blue formula; the UI, guides, and audit flag this discrepancy for organizer decision.

### Verified R4 Defects / Gaps Found
1. `ragtron/grade_r4.py` uses raw `Path(...).resolve()` in `--mount src=...` without normalizing Windows backslashes for Docker Desktop.
2. `events/ragtron/round-four.js` has no team-authenticated JSON endpoints for public `practice.jsonl` or `evidence-archive.json`.
3. `roundFourAction("receipt")` does not return the calling team's own Red evidence entry summary.
4. `hostBoard` does not report `evidenceSubmissions` count.
5. `tests/r4-cli-e2e.test.mjs` still invokes legacy non-browser `arena.py login`, which now waits for a browser handoff callback after PR #13.

---

## 4. Existing Visual Identity & Architecture Constraints
- Dark theme CSS: `/vendor/adminator/style.76ee5eee.css` + `/host-dashboard.css`.
- No bundler required (`dev-server.js` serves ES modules directly from `public/`).
- No React/Next.js migration, no PostgreSQL migration, no 3-laptop worker split, no finale, no `eval()` in Node.js.
- Browser-first participant workspace reuses `sessionStorage["competition-session"]`, room/team auth tokens, and deterministic client-side compilers that emit the exact verified `r3-submission.zip`, `guard.py`, and `attack.txt` contracts.

---

## 5. Planned Implementation
1. Harden `events/ragtron/zip-read.js`, `round-three.js`, `r3-worker.js`, `round-four.js`, `grade_r3.py`, `grade_r4.py`, `host.js`/`host.html`, and update `tests/r4-cli-e2e.test.mjs` for browser-handoff login.
2. Build pure ESM deterministic compilers: `public/r3-compiler.js` (rule config schema, practice evaluator, `judge.py` + `config.yaml` generator, CRC-32 uncompressed 2-file ZIP builder) and `public/r4-compiler.js` (Red validator/formatter, Blue 4-stage config schema, practice evaluator, `guard.py` generator).
3. Build shared browser workspace (`public/ragtron-workspace.html`, `public/ragtron-workspace.css`, `public/ragtron-workspace.js`) and connect it from `public/index.html` / `public/app.js` without breaking ARENA CLI handoff.
4. Add unit, contract, security, real-Docker, and headless-Chrome E2E tests.
5. Write user guides, host runbook, test report, and update `README.md`.
