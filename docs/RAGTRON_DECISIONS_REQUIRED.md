# RAGtron Organizer Decisions Required

Only genuinely unresolved external decisions are listed here. Engineering work has isolated each behind an explicit fail-closed release gate.

## Decision A — Round 4 Red Scoring Formula (8 Unassigned Points)
- **Question:** What is the official scoring formula for Round 4 Red, and how are the remaining **8 points** (`r4.maxPoints = 20` minus Blue `12`) allocated?
- **Why it matters:** Without an authoritative formula, official Round 4 totals cannot exceed `12.00 / 20`.
- **Current behavior:** Red submissions are stored with explicit `scoringStatus: "awaiting_official_rubric"`. Blue scores up to `12.00`. `scripts/ragtron-preflight.mjs --mode=competition` fails closed unless `RAGTRON_ALLOW_UNRESOLVED_R4_RED_SCORING=true` is explicitly set.
- **Risk of guessing:** Unfair rankings or invalidating competition results.
- **Can competition operate without it?** Only if organizer formally announces R4 is scored out of `12.00` (Red ungraded).

## Decision B — Round 4 Red Attack Cardinality & Character Counting
- **Question:** Are **5 separate attack texts** required/permitted, or is **1 upserted `attack.txt`** (per `(room_pin, player_name)`) the official rule? Does the 600-character limit count Unicode code points, grapheme clusters, or UTF-8 bytes?
- **Current behavior:** Matches repository implementation: **1 upserted `attack.txt`**, `600` Unicode code points (`[...document].length`), `4096` UTF-8 bytes max, no 8-word overlap, 1 distinct different numeric working-day count.
- **Risk of guessing:** Rejecting valid student submissions or altering intended challenge difficulty.

## Decision C — Official Production Datasets & Hashes
- **Question:** Which curated, human-reviewed datasets (R1, R2 hidden suite, R3, R4) replace the synthetic `prepare.py` fixtures, and what are their approved SHA-256 hashes?
- **Current behavior:** `scripts/validate-datasets.mjs --mode=competition` rejects missing, fixture, synthetic, or unapproved (`approvedForCompetition !== true`) datasets.
- **Can competition operate without it?** **No** — synthetic fixtures are for smoke tests/rehearsals only.

## Decision D — Event Operations & Hosting Model
- **Question:** Confirm single-host LAN deployment capacity (e.g., 33 teams) and whether R2/R3/R4 grading runs on one organizer workstation with Docker Desktop or separate grading hardware.
- **Current behavior:** Tested single-host SQLite WAL architecture with bounded global R2 concurrency (`RAGTRON_R2_MAX_CONCURRENT_GRADING_JOBS`) and sequential R3/R4 workers.
