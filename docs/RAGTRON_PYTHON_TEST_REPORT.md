# RAGtron Python Test Report

Date: 2026-12-27  
Repository: `D:\oracle-game` (`883f68b` + current working tree)

## Environment
- Python: `3.12.10` (`%LOCALAPPDATA%\Programs\Python\Python312\python.exe`)
- Command:
  ```powershell
  & "$env:LocalAppData\Programs\Python\Python312\python.exe" -m unittest discover -s tests -p "test_*.py" -v
  ```
- Note: Default `python` on this Windows host is `3.9.13`. Set `RAGTRON_PYTHON` to Python 3.10+ (`3.12.10` here) for competition runs.

## Result
- **Total tests:** `51`
- **Passed:** `51`
- **Failed:** `0`
- **Skipped:** `0`
- **Duration:** `4.523s`
- **Exit code:** `0`

## Coverage Breakdown
- `tests/test_arena_cli.py` (10 tests): browser handoff login, cancellation, invalid state/origin/route/method/size/duplicate callback rejection, timeout, invalid room, `doctor --server`, receipt states, R2 multipart closing boundary & idempotent retry after lost response.
- `tests/test_ml_pipeline.py` (3 tests): generic local tabular runner.
- `tests/test_r2_archive.py` (4 tests): traversal, duplicates, missing manifest, Windows drive, case collision, backslash, oversized files.
- `tests/test_r2_grader_isolation.py` (5 tests): timeouts, `os._exit(0)`, monkeypatch/env isolation, spoofed stdout/fd1.
- `tests/test_r2_pipeline.py` (4 tests): 8 mutations totaling 100 raw points, determinism, variants.
- `tests/test_r2_starter.py` (4 tests): public runner, manifest, flat safe ZIP layout, team variants.
- `tests/test_r3_grader.py` (3 tests): Docker isolation args, micro-F1 partial credit, malformed/duplicate/unknown claims.
- `tests/test_r3_starter.py` (2 tests): offline starter, hidden labels excluded, idempotent prepare.
- `tests/test_r3_submission.py` (4 tests): exact root 2-file contract, extra/nested/missing, invalid config/binary, symlinks/oversized.
- `tests/test_r4_grader.py` (9 tests): baseline 12/12, block-all 0/12, multiplicative formula, conflicting archive note, Docker flags, unlabeled mount, missing/duplicate results, offline starter, context-leak rejection.
- `tests/test_ragtron_sabotage.py` (3 tests): R2 sabotage checks & reference vs broken scoring.
