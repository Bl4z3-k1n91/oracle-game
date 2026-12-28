# RAGtron R3 & R4 Local Setup (One-Command Demo)

This guide launches an isolated local **fixture-mode** RAGtron server with real SQLite persistence, real background workers, and real Docker graders so you can test R3 & R4 directly in Chrome.

## Prerequisites
- **Node.js `>= 22.5`** (tested: `v24.4.1`)
- **Python `>= 3.10`** (tested: `3.12.10`; auto-detected by launcher script)
- **Docker Desktop** running Linux containers (tested: Server `29.7.2`)
- **Google Chrome**

## 1. Start the Local Server & Workers (Terminal 1)
```powershell
Set-Location "D:\oracle-game"
powershell -ExecutionPolicy Bypass -File .\scripts\start-r3-r4-demo.ps1
```
Add `-BuildImages` the first time (or after editing `ragtron/r3/` or `ragtron/r4/`) to rebuild `ragtron-r3-grader:fixture` and `ragtron-r4-grader:local`.

This automatically:
- Verifies Python & Docker Engine.
- Prepares isolated fixture kits under gitignored `data/private/ragtron-demo/`.
- Uses an isolated SQLite DB at `data/private/ragtron-demo/demo.sqlite`.
- Exports all required env vars (`RAGTRON_PYTHON`, `RAGTRON_R3_IMAGE`, `RAGTRON_R4_IMAGE`, data dirs).
- Starts `npm run dev` (HTTP server + R1/R4 worker + R2 scheduler + R3 worker) on `http://localhost:3000`.

## 2. Create a Ready Test Room (Terminal 2)
```powershell
Set-Location "D:\oracle-game"
node .\scripts\seed-r3-r4-demo-room.mjs http://localhost:3000 DemoTeam
```
This uses **only real authenticated APIs** (zero direct SQLite edits) to create a room, join `DemoTeam`, advance legitimately through R1/R2, open Round 3, and print copy-paste URLs and DevTools session snippets for **Host** and **Participant**.

## 3. Open in Chrome
- **Host Dashboard:** `http://localhost:3000/host.html`
- **Participant Workspace:** `http://localhost:3000/ragtron-workspace.html`
- **Participant Join / CLI page:** `http://localhost:3000/`

## 4. Stop & Clean Up
- Press `Ctrl+C` in Terminal 1 to stop the Node server.
- Confirm no leftover grader containers: `docker ps -a --filter name=ragtron-`
- Optional reset of local demo data (does NOT touch `temp/` or Git files):
  ```powershell
  Remove-Item -Recurse -Force .\data\private\ragtron-demo
  ```
