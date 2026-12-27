# Round 3 & Round 4 Host / Organizer Runbook

This runbook covers preparing kits, building offline Docker grading images, configuring environment variables, running the browser-first competition, and recovering from failures.

---

## 1. Prerequisites (Organizer Machine Only)
Participants need **only a modern browser** (no Python, no Docker, no terminal).

On the **organizer machine**:
- **Node.js 22.5+** (verified with v24.4.1)
- **Python 3.10+** (verified with 3.12; set `RAGTRON_PYTHON` if `python` on PATH is older)
- **Docker Engine / Docker Desktop** running Linux containers

---

## 2. Prepare Kits & Build Offline Grading Images

Run once before the event from `D:\oracle-game`:

```powershell
# Round 1 (required to start a RAGtron room)
python -m ragtron.prepare

# Round 3 starter + hidden fixtures
python -m ragtron.prepare --round r3

# Round 4 starter + hidden fixtures + evidence archive
python -m ragtron.prepare --round r4

# Build Round 3 offline grader image (from repo root)
docker build -f ragtron/r3/Dockerfile.grader -t ragtron-r3-grader:fixture .

# Build Round 4 offline grader image (from ragtron/r4)
docker build -f ragtron/r4/Dockerfile.grader -t ragtron-r4-grader:local ragtron/r4
```

Verify both images exist locally so grading never attempts an online pull:
```powershell
docker images ragtron-r3-grader
docker images ragtron-r4-grader
```

---

## 3. Environment Variables

Set before running `npm run dev`:

| Variable | Example | Purpose |
| --- | --- | --- |
| `RAGTRON_PYTHON` | `C:\Users\...\Python312\python.exe` | Python 3.10+ executable used by R1/R2/R3/R4 graders |
| `RAGTRON_R3_DATA_DIR` | `data/private/ragtron/r3` | Directory containing R3 `starter.zip`, `hidden.jsonl`, `manifest.json` |
| `RAGTRON_R3_IMAGE` | `ragtron-r3-grader:fixture` | Local Docker image passed to `ragtron.grade_r3 --image` |
| `RAGTRON_R4_DATA_DIR` | `data/private/ragtron/r4` | Directory containing R4 `starter.zip`, `hidden.jsonl`, `evidence-archive.json` |
| `RAGTRON_R4_IMAGE` | `ragtron-r4-grader:local` | Local Docker image used by `ragtron.grade_r4` |
| `COMPETITION_DB_PATH` | `data/competition.sqlite` | SQLite database file path |

---

## 4. Round Lifecycle Controls (`/host.html`)

### Round 3 — Hallucination Court
1. Ensure **Round 2 is published**.
2. Click **Start Round 3** (`r3Start`).
3. Share `/ragtron-workspace.html` (or `/`) with participants.
4. Monitor team progress pills (`practice` / `final` / `queued` / `grading` / `graded` / `failed`).
5. Click **Finish Round 3** (`r3Finish`) to close submissions.
6. Wait until status is **Ready to publish** (no queued/grading finals).
7. Click **Publish scores** (`r3Publish`).

### Round 4 — Red vs Blue
1. Ensure **Round 3 is published**.
2. Click **Unlock Round 4** (`unlock`, stage `r4`).
3. Monitor the Round 4 card: shows `teams`, `pending`, `failed attempts`, and aggregate **`Red notes`** count.
   - Red evidence entries are saved in `ragtron_r4_evidence_submissions` (separate from Blue grading).
   - If `RAGTRON_R4_IMAGE` or `hidden.jsonl` is missing, the card warns: *Practice open · configure the grading image and cases to accept guards*.
4. Click **Close guard submissions** (`finish`).
5. Wait until pending count reaches `0` (status `ready`).
6. Click **Publish Blue scores** (`publish`).

---

## 5. Security & Operational Checks
- **Never** share `data/private/` with participants. It is excluded from Git and Vercel bundles.
- **Keep Docker Desktop running** throughout R2, R3, and R4.
- Both R3 and R4 graders enforce `--network none`, `--read-only`, `--cap-drop ALL`, `--security-opt no-new-privileges`, non-root `65534:65534`, CPU/memory/PID limits, restricted tmpfs, and read-only input mounts.
- Both R3 (`r3-worker.js`) and R4 (`worker.js`) automatically reset interrupted `'grading'` rows back to `'queued'` on server restart.
- Both `grade_r3.py` and `grade_r4.py` normalize Windows backslash mount paths (`\` -> `/`) and force-remove containers with `docker rm -f` in `finally` blocks.

---

## 6. Known Limitations / Policy Decisions
- **R4 8-point discrepancy:** `events/ragtron/definition.js` sets `r4.maxPoints = 20`, while Blue awards up to `12.00` points and Red currently awards `0` official points. Announce this clearly before Round 4 begins.
- **Synthetic fixtures:** Default `prepare.py` kits contain synthetic fixture data for smoke testing; replace with approved event datasets before an official competition.
- **Single-process SQLite:** Back up `data/competition.sqlite` before restarting during a live event. If the database is deleted, restore from backup rather than issuing recovery tokens.
