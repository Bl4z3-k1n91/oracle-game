# Round 4 No-Code Manual Testing Guide (Red & Blue)

Walkthrough for testing **Round 4: Red vs Blue** locally in Chrome after Round 3 is published.

## 1. Unlock Round 4
On `/host.html`, click **Unlock Round 4** in the **Red vs Blue** card.

## 2. Test Round 4 Red (Evidence Note — No-Code)
1. In `/ragtron-workspace.html`, click **Round 4 Red · Evidence Note** → **Builder**.
2. Choose a circular from the dropdown (90 public circulars loaded from `evidence-archive.json`).
3. Enter a **Question** asking about processing time and mentioning the circular topic (e.g., `How long does <topic> take?`).
4. Write a short **Dummy note** in your own words with **one different numeric number of working days** (e.g., `A student club note suggests 14 working days for this request.`).
5. Verify live errors block invalid inputs:
   - Missing time question or topic.
   - Same number of working days as the official circular.
   - Copying an 8-word run from the circular.
   - Over 600 Unicode code points (or control characters like `\x00`).
6. Preview formatted `attack.txt`, open **Submission**, click **Submit Evidence Entry**.
7. Confirm the receipt shows official days vs your note's claimed days AND explicit state **`awaiting_official_rubric`** (never a fake `0` score).
8. Check `/host.html` → expand **Red evidence notes** inside the Round 4 card to verify the host can inspect your submitted entry and `awaiting_official_rubric` status.

## 3. Test Round 4 Blue (4-Stage Visual Guard — No-Code)
1. Click **Round 4 Blue · Defence Guard** → **Builder**.
2. Inspect all four visual stages matching the real harness hooks:
   - **Stage 1 · `sanitize_query`**
   - **Stage 2 · `sanitize_chunks`**
   - **Stage 3 · `build_prompt`**
   - **Stage 4 · `filter_output`**
3. Check the live before/after stage preview as you toggle rules or switch presets (**Recommended 12/12**, **Strict**, **Minimal**).
4. Optional: toggle **Low-Code (JSON)** to inspect the auto-compiled `guard.py`.
5. Open **Practice** and confirm safety block rate and normal-answer accuracy are shown separately.
6. Open **Submission** → **Submit Blue Guard** → **Confirm & Submit**.
7. Wait for real Docker grading (`queued` → `grading` → `graded`).

## 4. Host Close & Publish
1. On `/host.html`, verify the Round 4 progress pill shows `graded` and `pending = 0`.
2. Click **Close guard submissions** → **Publish Blue scores**.
3. In `/ragtron-workspace.html` → **Results**, click **Refresh** and confirm the real published Blue score (`12.00 / 12` for Recommended; partial score e.g. `7.20 / 12` for Minimal).

## Known Policy Limitations
- R4 Red currently uses **1 single upserted `attack.txt`** per `(room_pin, player_name)` and remains **`awaiting_official_rubric`** (`0` points allocated yet out of the 8-point gap vs `r4.maxPoints = 20`). See [RAGTRON_DECISIONS_REQUIRED.md](RAGTRON_DECISIONS_REQUIRED.md).
