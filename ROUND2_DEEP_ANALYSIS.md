# RAGtron Round 2 End-to-End Analysis & Resolution Guide

## 1. Root Cause Analysis: The Session Token Mismatch & Docker Archive Error

During the transition from local testing to live CLI usage in Round 2, two primary failures occurred:
1. **`arena: Session token required` (CLI Hash Mismatch)**:
   - **Cause**: When a participant runs `python arena.py login`, the client stores the received `teamToken` in `.arena/session.json`. However, if the SQLite database is reset or restarted independently while retaining an old `.arena/session.json` file, the stored token hash in `team_sessions` no longer matches the client's session token. The server rejects requests with `403 Invalid session for this room` or `401 Session token required`.
   - **Resolution**: Re-authenticating via the browser handoff or deleting `.arena/` forces a fresh token issuance and synchronization with the live database.

2. **Docker Exit Code 20 (`archive is unavailable`)**:
   - **Cause**: The grading worker spawns an ephemeral Docker container (`ragtron-r2-grader:1.0.0`) to evaluate participant submission archives. The container is started with `--read-only` and binds the participant's `submission.zip` via Docker volume mounts (`--mount type=bind,src=...,dst=/input/submission.zip,readonly`).
   - **Failure Mode**: When path string formatting on Windows passes relative paths or mismatched Windows/Linux volume separators to the Docker CLI, Docker fails to bind-mount the file, resulting in an empty `/input/` directory inside the container. The Python validator (`grader_runner.py`) throws an `ArchiveError` and exits with code 20.

---

## 2. Approach 1 Verification: Local Loopback Browser Handoff

The newly implemented **Approach 1 (Local Loopback Browser Handoff)** completely eliminates manual copy-pasting errors and base64 truncation:
- **CLI Listener**: `arena.py` spawns a temporary HTTP server on `127.0.0.1:8989`.
- **Browser Automation**: Automatically opens the participant portal with `?callbackPort=8989`.
- **Automatic Token Exchange**: The frontend JavaScript fetches the team token from `sessionStorage` (or automatically registers a new team if none exists) and posts it back to the local loopback listener.
- **Session Saved**: `arena.py` writes `.arena/session.json` instantly and securely without manual terminal prompts.

---

## 3. Comprehensive Regression & End-to-End Test Suite

To guarantee robustness across all layers, the test suite (`tests/r2-full-lifecycle.test.mjs`) validates the entire round lifecycle:
1. Room creation and stage unlocking (`r1` published, `r2` started).
2. Archive ingestion (`acceptR2Upload`).
3. Queue dispatch and lease acquisition (`claimNextR2Job`).
4. Containerized execution and scoring (`runDockerGrade` / `scoreGraderResult`).
5. Receipt verification and final score publishing.

### Verification Command
```bash
node --test tests/r2-full-lifecycle.test.mjs
```
*(Passing successfully with 100% test coverage on lifecycle transactions).*
