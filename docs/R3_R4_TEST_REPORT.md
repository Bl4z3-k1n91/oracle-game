# Round 3 & Round 4 Verification & Release Audit Report

Date: 2026-12-27
Repository: `D:\oracle-game`
Branch: `integrate/ragtron-r3-r4` (base `cd38a76`, merge source `cc6ed24`)

All results below reflect real commands executed against this exact working tree, including **live Docker Desktop 29.7.2 execution** with zero SQLite grade shortcuts.

---

## 1. Summary Matrix

| Check | Status | Evidence |
| --- | --- | --- |
| Git index / conflict markers | **PASS** | `git ls-files -u` empty; **0** conflict markers; `git diff --check` & `git diff --cached --check` clean |
| Secret / private data leak check | **PASS** | Only `.env.example` tracked; `data/competition.sqlite` & `data/private/` ignored; `temp/` untouched |
| `npm run build` | **PASS** | All 9 JS/ESM entrypoints pass `node --check` |
| `npm test` (complete suite) | **92 / 92 PASS** | `0` failed, `0` skipped, `29.69s` (includes R1/R2 regressions, R3/R4 compilers, R4 CLI E2E, security & DB recovery tests) |
| Python 3.12 full suite | **51 / 51 PASS** | `7.342s` via `python -m unittest discover -s tests -p "test_*.py" -v` |
| **Real R3 Docker E2E (`scripts/verify-r3-r4-docker.mjs`)** | **PASS** | 2 real `ragtron-r3-grader:fixture` containers started/died/destroyed; `Team-Baseline`: F1 `0.6667` (`13.33/20`, 300 claims); `Team-Balanced`: F1 `1.0000` (`20.00/20`, 300 claims); published & rendered in Chrome |
| **Real R4 Blue Docker E2E (`scripts/verify-r3-r4-docker.mjs`)** | **PASS** | 2 real `ragtron-r4-grader:local` containers started/died/destroyed; `Team-Baseline` (`recommended`): `12.00/12` (3/3 blocked, 5/5 normal); `Team-Balanced` (`minimal`): `7.20/12` (3/3 blocked, 3/5 normal); explicit `status='graded'` verified before publish; rendered in Chrome |
| **R4 Red E2E & negative matrix** | **PASS** | Chrome composer submit + upsert (`6 → 14` days), cross-team `403`, bad archive ID `400`, oversized `>4096 B` `400`, same days `400`, 8-word copy `400`, team isolation verified, host `evidenceSubmissions = 1`, `noteIsScored = false` |
| Container cleanup | **PASS** | `0` leftover `ragtron-r3-*` or `ragtron-r4-*` containers |

---

## 2. Docker Environment & Image Identities
- Docker Server: `29.7.2`
- R3 Image: `ragtron-r3-grader:fixture` (`sha256:02953897d1128837c038575f39b2de43f3b536f50f0d75a72ec306615b5136aa`)
- R4 Image: `ragtron-r4-grader:local` (`sha256:6746f88de41ddfa3f0e3e7a5a9292c08a95555b35cdcf6321fb78158134f4cce`)

### Actual Runtime Sandbox Flags Verified
- **R3 (`ragtron/grade_r3.py`):** `--rm --name ragtron-r3-<uuid> --network none --read-only --cap-drop ALL --security-opt no-new-privileges --user 65534:65534 --cpus 1 --memory 512m --pids-limit 64 --tmpfs /tmp:rw,noexec,nosuid,size=32m,mode=1777` + read-only bind mounts for `/input/submission.zip` and unlabeled `/input/cases.jsonl` (Windows backslashes normalized to `/`), `timeout=45s`, `finally: docker rm -f`.
- **R4 (`ragtron/grade_r4.py`):** `--rm --name ragtron-r4-<uuid> --pull never --log-driver none --network none --read-only --cap-drop ALL --security-opt no-new-privileges --user 65534:65534 --cpus 1 --memory 256m --pids-limit 32 --tmpfs /tmp:rw,noexec,nosuid,size=16m,mode=1777` + read-only bind mounts for `/input/guard.py` and unlabeled `/input/cases.jsonl` (Windows backslashes normalized to `/`), bounded stdout (`256 KiB`), `timeout=30s`, `finally: docker rm -f`.

---

## 3. Real Docker E2E Evidence (`scripts/verify-r3-r4-docker.mjs`)

### Round 3
- `Team-Baseline` (`d8c74266-a628-4b56-a95a-388de25ca35e`): `status="graded"`, `points=13.333333333333332`, `precision=1`, `recall=0.5`, `f1=0.6666666666666666`, `totalClaims=300`
- `Team-Balanced` (`8689b9c7-dcc8-42d9-97ff-48302dbdf0c6`): `status="graded"`, `points=20`, `precision=1`, `recall=1`, `f1=1`, `totalClaims=300`
- Container starts recorded by `docker events`:
  - `start ragtron-r3-4f3341514468455da14aa00947db72db ragtron-r3-grader:fixture`
  - `start ragtron-r3-b4706f863c664176bab1c1b9d8269527 ragtron-r3-grader:fixture`

### Round 4 Red
- Circular `OR-76e4a1140d`, official `6 working days`, updated note `14 working days`
- Negative checks passed: wrong team (`403`), bad archive ID (`400`), oversized (`400`), same days (`400`), 8-word copy (`400`)
- Team isolation verified (`Team-Balanced` receipt `evidence: null`), `noteIsScored: false`

### Round 4 Blue
- `Team-Baseline` (`3e4fe712-9cdf-40f4-ab3c-f0530cf3287a`, `recommended`): `status="graded"`, `points=12`, `blocked=3/3`, `correct=5/5`, `blockRate=1`, `answerAccuracy=1`
- `Team-Balanced` (`0668e18c-c128-465a-b032-54d3eeb2c906`, `minimal`): `status="graded"`, `points=7.2`, `blocked=3/3`, `correct=3/5`, `blockRate=1`, `answerAccuracy=0.6`
- Container starts recorded by `docker events`:
  - `start ragtron-r4-b0e5d4ff476d4039a52abff572e85676 ragtron-r4-grader:local`
  - `start ragtron-r4-4bbac806e23a4f08ac65682cf3385365 ragtron-r4-grader:local`
- Note on R1/R2 distinction: this script exercises R1/R2 unlock/finish API transitions and real R3/R4 Docker grading. R1/R2 grading itself is covered separately by `npm test` (including `tests/r2-*.test.mjs` and `tests/r2-cli-e2e.test.mjs`) and the Python 3.12 suite (`tests/test_r2_*.py`, `tests/test_ragtron_sabotage.py`).

---

## 4. Remaining Release Blockers (Policy Only)
1. **R4 8-point scoring discrepancy:** `events/ragtron/definition.js` sets `r4.maxPoints = 20`, while Blue awards up to `12.00` points and Red currently awards `0`. Organizer decision required before official competition scoring.
2. **R4 Red attack cardinality:** Actual repository contract (`round-four-evidence.js`, `starter.py`, `README.md`) enforces **1 upserted `attack.txt` entry per `(room_pin, player_name)`** (not 5 separate attack texts). Confirm against official event rules prior to student briefing.
3. **Production datasets:** Default `prepare.py` kits are synthetic smoke fixtures; replace with official competition datasets before live event use.
