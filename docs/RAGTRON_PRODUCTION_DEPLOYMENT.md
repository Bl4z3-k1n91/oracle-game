# RAGtron Production-Like Deployment Guide

## Deployment Model
Single-host LAN Node.js server (`dev-server.js`) with local SQLite (`data/competition.sqlite`), local private datasets (`data/private/` or external `RAGTRON_*_DATA_DIR`), and local Docker Engine for isolated grading. Place behind a TLS reverse proxy if accessed across untrusted networks.

## 1. Required Environment Variables
```powershell
$env:RAGTRON_PYTHON = "C:\Path\To\Python312\python.exe"
$env:COMPETITION_DB_PATH = "D:\ragtron-data\competition.sqlite"
$env:COMPETITION_SIGNING_SECRET = "<min-16-byte-random-secret>"
$env:COMPETITION_EVALUATION_SECRET = "<min-16-byte-random-secret>"
$env:RAGTRON_R2_VARIANT_SECRET = "<min-16-byte-random-secret>"
$env:RAGTRON_R2_GRADER_MODE = "separated"
$env:RAGTRON_R2_SANDBOX_MODE = "per-check"
$env:RAGTRON_R2_SANDBOX_IMAGE = "<approved-r2-sandbox-image>"
$env:RAGTRON_R2_HIDDEN_TESTS_DIR = "<external-r2-hidden-dir>"
$env:RAGTRON_R3_DATA_DIR = "<external-r3-dataset-dir>"
$env:RAGTRON_R3_IMAGE = "<approved-r3-grader-image>"
$env:RAGTRON_R4_DATA_DIR = "<external-r4-dataset-dir>"
$env:RAGTRON_R4_IMAGE = "<approved-r4-grader-image>"
```
Never commit real secrets or private dataset directories to Git.

## 2. Preflight Gate (Fail-Closed)
```powershell
node scripts/validate-datasets.mjs --mode=competition
node scripts/ragtron-preflight.mjs --mode=competition
```
For practice/dry-run rehearsals using synthetic fixtures:
```powershell
node scripts/ragtron-preflight.mjs --mode=practice
```

## 3. Startup & Verification
1. Start Docker Engine and verify images are preloaded locally (zero runtime pulls).
2. Run `node scripts/ragtron-preflight.mjs --mode=...`.
3. Start the server: `npm run dev` (starts HTTP server + R1/R4 worker + R2 scheduler + R3 worker).
4. Probe `GET http://localhost:3000/api/health` → expect `{"ok":true,...}`.
5. Open `/host.html` to create the competition room and share `/` or `/ragtron-workspace.html`.

## 4. Backup & Restore
```powershell
node scripts/backup-db.mjs backup backups\competition-$(Get-Date -Format yyyyMMdd-HHmm).sqlite
node scripts/backup-db.mjs verify backups\<file>.sqlite
node scripts/backup-db.mjs restore backups\<file>.sqlite D:\ragtron-data\competition-restored.sqlite
```
Never copy a live WAL `.sqlite` file directly without `backup-db.mjs`.
