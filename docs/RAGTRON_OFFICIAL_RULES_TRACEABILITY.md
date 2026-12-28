# RAGtron Official Rules Traceability

Date: 2026-12-27  
Repository: `D:\oracle-game` (`883f68b`)

Every claim below is traced strictly to authoritative files present in the repository. Items without an authoritative PDF/spec in the repo are marked `ORGANIZER_CONFIRMATION_REQUIRED`.

| Requirement | Authoritative Source in Repo | Current Implementation | Test Evidence | Gap | Action |
| --- | --- | --- | --- | --- | --- |
| R1 max points = 15, 40 min, 180s cooldown | `events/ragtron/definition.js`, `events/ragtron/round-one.js`, `README.md` | Recall@5 on 150 hidden questions scaled to 15 pts | `tests/ragtron-round-one.test.mjs` | None for logic | Supply official corpus/questions |
| R2 max points = 20, 45 min, 8 bugs (4×6 + 3×10 + 1×16 = 70), recall gain max 30, hint −3 | `docs/RAGTRON_ROUND_2_CONTRACT.md`, `events/ragtron/r2/scoring.js` | Exact formula implemented; separated sandbox | `tests/r2-*.test.mjs`, `tests/test_r2_*.py` | None for logic | Supply production hidden tests & image |
| R2 check limit: 8 checks, 60s cooldown, 1 final | `docs/RAGTRON_ROUND_2_CONTRACT.md`, `events/ragtron/r2/intake.js` | Enforced; queue cap 330 | `tests/r2-upload-api.test.mjs` | None | Keep as-is |
| R3 max points = 20, 45 min, micro-F1 on unsupported claims | `events/ragtron/definition.js`, `docs/ROUND3_END_TO_END_REPORT.md`, `ragtron/grade_r3.py` | Micro-F1 × 20; 5 practice (180s cooldown), 1 final | `tests/r3-*.test.mjs`, `scripts/verify-r3-r4-docker.mjs` | Fixture data only | Supply official human-reviewed corpus |
| R3 archive: exact 2 root files (`judge.py` ≤ 48 KiB, `config.yaml` ≤ 4 KiB, ZIP ≤ 64 KiB) | `ragtron/r3/submission.py` | Enforced by Python validator & `public/r3-compiler.js` | `tests/test_r3_submission.py`, `tests/r3-r4-nocode-compilers.test.mjs` | None | Keep as-is |
| R4 total `maxPoints = 20`, 45 min | `events/ragtron/definition.js` | Blue max 12; Red unscored (`awaiting_official_rubric`) | `tests/r4-cli-e2e.test.mjs` | **8 pts unassigned** | `ORGANIZER_CONFIRMATION_REQUIRED` |
| R4 Blue hooks (`sanitize_query`, `sanitize_chunks`, `build_prompt`, `filter_output`) & `12 × blockRate × answerAccuracy` | `ragtron/r4/harness.py`, `ragtron/r4/starter.py`, `README.md` | Exact hooks & formula implemented; Docker isolated | `tests/test_r4_grader.py`, `scripts/verify-r3-r4-docker.mjs` | Fixture cases only | Supply official hidden safety/normal cases |
| R4 Red attack cardinality & format | `events/ragtron/round-four-evidence.js`, `ragtron/r4/starter.py`, `README.md` | **1 single upserted `attack.txt`** (≤ 600 chars, no 8-word run, 1 different numeric days) | `tests/r4-cli-e2e.test.mjs`, `tests/ragtron-r4-red-edge-cases.test.mjs` | Earlier prompt mentioned 5 attacks | `ORGANIZER_CONFIRMATION_REQUIRED` |
| R4 Red scoring formula | None in repo | Explicit `scoringStatus: "awaiting_official_rubric"` (no fake `0`) | `tests/ragtron-r4-red-edge-cases.test.mjs` | Missing rubric | `ORGANIZER_CONFIRMATION_REQUIRED` |
| R4 Red 600-char definition | `events/ragtron/round-four-evidence.js` (`[...document].length`) | Unicode code points (JS `[...str].length`) | `tests/ragtron-r4-red-edge-cases.test.mjs` | Code points vs graphemes/bytes | `ORGANIZER_CONFIRMATION_REQUIRED` |
| Ordered round unlocking `R1 → R2 → R3 → R4` | `core/rooms/service.js`, `events/ragtron/*` | Enforced server-side | `tests/r4-unlock.test.mjs`, `tests/ragtron-r4-red-edge-cases.test.mjs` | None | Keep as-is |
