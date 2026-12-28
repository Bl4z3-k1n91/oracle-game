# RAGtron R3 & R4 Final Test & Manual-Testing Readiness Report

Date: 2026-12-27  
Repository: `D:\oracle-game`  
Branch: `integrate/ragtron-r3-r4`  
Base checkpoint: `883f68b61b7f1c12155c0435796aaf10fea599ac`

## Verdict
**`R3/R4 LOCAL MANUAL TESTING READY`**

Participants and hosts can operate Round 3, Round 4 Red, and Round 4 Blue completely through Chrome using real APIs, real SQLite persistence, real background workers, and real Docker grading containers — with zero manual source edits or SQLite score injection.

## Verified Commands & Results

| Check | Command | Environment | Result |
| --- | --- | --- | --- |
| JS syntax / build | `npm run build` | Node v24.4.1 | **PASS** (9/9) |
| Full JS regression | `npm test` | Node v24.4.1 + SQLite | **94 / 94 PASS** (`7.08s`) |
| Full Python suite | `python -m unittest discover -s tests -p "test_*.py" -v` | Python 3.12.10 | **51 / 51 PASS** (`4.705s`) |
| Real Docker + Chrome Participant & Host E2E | `node scripts/verify-r3-r4-docker.mjs` | Docker Server `29.7.2` + Chrome | **PASS** (`22s`, exit `0`, `0` leftover containers) |

## Real Docker Evidence (`task-836`)
- **R3 Image:** `ragtron-r3-grader:fixture` (`sha256:02953897d1128837c038575f39b2de43f3b536f50f0d75a72ec306615b5136aa`)
  - `Team-Baseline` (`33896c1d-c0d8-454e-a09d-49d0c450131e`): `13.33 / 20` (`precision=1`, `recall=0.5`, `f1=0.6667`, `300` claims)
  - `Team-Balanced` (`307dfc0e-90d5-4a52-a04a-bc08950e8f5e`): `20.00 / 20` (`precision=1`, `recall=1`, `f1=1`, `300` claims)
  - Container starts: `ragtron-r3-fd5933c372a9495bbacb8f2de448da90`, `ragtron-r3-3faa9eb31c314425830ed9ab8e1b00df`
- **R4 Red E2E:**
  - Circular `OR-76e4a1140d` (official `6 working days`), updated to `14 working days`, `noteIsScored: false`, `scoringStatus: awaiting_official_rubric`
  - Negative checks passed: wrong team (`403`), bad archive ID (`400`), oversized (`400`), same days (`400`), 8-word copy (`400`)
  - Host Dashboard **Red evidence notes** review panel verified (`awaiting_official_rubric`, `14 days`)
- **R4 Blue Image:** `ragtron-r4-grader:local` (`sha256:6746f88de41ddfa3f0e3e7a5a9292c08a95555b35cdcf6321fb78158134f4cce`)
  - `Team-Baseline` (`608dc98a-ea41-4b3e-85c4-7493eaa97290`, `recommended`): `12.00 / 12` (`3/3` blocked, `5/5` normal)
  - `Team-Balanced` (`af9f68d0-34a1-4f77-9310-aa378eaaf9a4`, `minimal`): `7.20 / 12` (`3/3` blocked, `3/5` normal)
  - Container starts: `ragtron-r4-0ce8b96f6cb54c72b257afc73bae1ff7`, `ragtron-r4-39f8147111094adb9cc8f0dc1851f1ac`
- **Host & Workspace UI:** `HOST_UI_VERIFIED` — R3 progress pills, R4 Blue progress pills, R4 Red evidence review panel, and Participant Sign-out button all verified with zero console errors.

## Remaining External / Organizer Items (Not Engineering Defects)
- Official R4 Red scoring formula (8-point gap vs `r4.maxPoints = 20`).
- Confirmation of R4 Red attack cardinality (1 upserted `attack.txt` vs 5 attacks) and character-count semantics.
- Approved non-synthetic official competition datasets replacing `prepare.py` fixtures.
