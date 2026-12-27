# Round 3 No-Code Manual Testing Guide

Walkthrough for testing **Round 3: Hallucination Court** locally in Chrome — no Python, JS, or SQL edits required.

## 1. Open Participant Workspace
1. Start the local server with `.\scripts\start-r3-r4-demo.ps1` and seed a test room with `node scripts/seed-r3-r4-demo-room.mjs`.
2. Open `http://localhost:3000/ragtron-workspace.html` in Chrome and connect using the printed **Room PIN** and **Team Name** (or paste the DevTools snippet printed by the seeder).
3. Confirm the header shows your Room PIN, Team Name, `Round: open`, live countdown, and **Sign out** button.

## 2. Configure Without Coding (`Builder` tab)
- Click **Round 3 · Hallucination Court** → **Builder** tab.
- **No-Code (Default)** is active. Try the three presets to observe the trade-off:
  - **Starter Baseline** (`baseline`): token overlap + numeric match → local F1 `0.667` (misses hallucinated `c4` claim).
  - **Balanced (Recommended)** (`balanced`): adds coverage, date/year, entity/code, negation → local F1 `1.000`.
  - **Strict** (`strict`): adds single-chunk + exact phrase match → local F1 `0.800` (over-flags valid paraphrases).
- Toggle individual rules (1–9), adjust `max_claims_per_answer` (1–8), `minimum_evidence_overlap` (1–5), or sliders.
- Optional: toggle **Low-Code (JSON)** to inspect the auto-compiled `config.yaml` and `judge.py`. Switching back never loses your draft.

## 3. Practice & Inspect Evidence (`Practice` tab)
- Check **Practice F1**, **Precision**, **Recall**, and the **Confusion Matrix**.
- Filter to **Errors only**, **False positives**, or **False negatives**.
- Click a case to inspect highlighted matched evidence tokens and rule-by-rule trace.

## 4. Validate, Download & Submit Final ZIP (`Submission` tab)
- Confirm the generated archive passes the exact 2-file root contract (`judge.py` + `config.yaml`, `<= 64 KiB`).
- Optionally click **Download ZIP** to inspect.
- Click **Submit Official Final** → **Confirm & Upload**.
- Confirm receipt displays a UUID submission ID and status transitions: `queued` → `grading` → `graded`.
- Reload the Chrome tab (`F5`): confirm submission ID and status persist from the server.

## 5. Host Review & Publish (`/host.html`)
1. Open `http://localhost:3000/host.html` and connect your host session.
2. In the **Hallucination Court** card, inspect the team progress pills (`final · graded`).
3. Click **Finish Round 3** → confirm status becomes `Ready to publish`.
4. Click **Publish scores** → confirm status becomes `Scores published`.

## 6. Participant Receipt (`Results` tab)
- Back in `/ragtron-workspace.html`, click **Refresh** → **Results**.
- Confirm the real Docker-graded score displays (`13.33 / 20` for Baseline or `20.00 / 20` for Balanced).
