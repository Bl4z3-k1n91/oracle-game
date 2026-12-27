# Round 3 User Guide — Hallucination Court (No-Code / Low-Code)

Welcome to **Round 3: Hallucination Court**. You can complete the entire round inside your browser — **no Python, Docker, or terminal is required**.

## 1. Join the Workspace
1. Open the competition website provided by your host.
2. Enter the **6-digit Room PIN** and your **Team Name**.
3. Click **Open R3 / R4 Browser Workspace** (or go directly to `/ragtron-workspace.html`).
4. If your team already joined in another tab or browser, enter your existing team token or ask the host for a one-time **recovery token**.

## 2. Select Round 3
Click **Round 3 · Hallucination Court** in the round selector bar at the top of the workspace.
- Your room, team, round status, and live **authoritative server countdown** stay visible at the top.
- Your draft saves automatically in your browser under your room and team name.

## 3. Understand the Task
Each case gives you:
- A **question** about a campus policy.
- A generated **answer**.
- Retrieved **source chunks** (evidence).
- A list of extracted **claims**.

For each claim, decide whether it is **Supported** or **Unsupported** by the evidence.
Scoring uses **micro-F1 on unsupported claims** (maximum **20.00 points**):
- **TP (True Positive):** You correctly flagged a hallucinated claim as unsupported.
- **FN (False Negative):** You missed a hallucinated claim (lowers recall).
- **FP (False Positive):** You falsely flagged a true claim (lowers precision).

## 4. Build Your Rules (No-Code Default)
Open the **Builder** tab. You can start from a preset:
- **Starter Baseline** — token overlap + numeric match.
- **Balanced (Recommended)** — adds coverage, date/year, entity/code, and negation checks.
- **Strict** — requires single best chunk, exact phrase match, and higher confidence cutoff.

Available rules:
1. **Token overlap** — minimum shared words (`minimum_evidence_overlap`: 1–5).
2. **Evidence coverage threshold** — minimum fraction of content words found in evidence.
3. **Exact / normalized phrase match** — requires a contiguous matching phrase.
4. **Numeric consistency** — flags numbers missing from the evidence (e.g., wrong working days).
5. **Date / year consistency** — flags years missing from the evidence.
6. **Entity & form-code consistency** — verifies codes like `Form-001` and office names.
7. **Negation / contradiction check** — checks polarity mismatches (*not*, *never*, *cannot*).
8. **Confidence threshold** — requires combined rule score above a cutoff.
9. **Multi-chunk & missing-evidence mode** — union vs single best chunk; default when chunks are empty.

### Optional: Low-Code Mode
Toggle **Low-Code (JSON)** in the Builder header to edit the validated configuration JSON and inspect the auto-compiled `config.yaml` and `judge.py` preview. Switching between No-Code and Low-Code never erases your draft.

## 5. Practice & Inspect Evidence
Open the **Practice** tab to run your rules instantly on the **25 public practice cases**:
- Check **Practice F1**, **Precision**, **Recall**, and the **Confusion Matrix**.
- Filter to **Errors only**, **False positives**, or **False negatives**.
- Click any case to inspect highlighted matched evidence tokens and the rule-by-rule trace.
- Remember: practice metrics use public fixtures only. Official scores come from hidden evaluation.

## 6. Validate & Submit
Open the **Submission** tab:
1. Verify the auto-compiled archive passes the **exact 2-file root contract** (`judge.py` + `config.yaml`, ZIP ≤ 64 KiB).
2. Optionally click **Download ZIP** to inspect or keep a copy.
3. **Submit Practice** — up to **5** practice uploads (180-second cooldown) verified by the server grader.
4. **Submit Official Final** — confirm carefully! Only **1** final submission is allowed per team. Editing your draft afterwards does not alter a submitted final.

## 7. View Results
Open the **Results** tab. Official points stay hidden while the round is open or grading, and appear once the host clicks **Publish scores**.

## Optional CLI Fallback
Advanced users can still run `python arena.py pull r3`, `run r3`, `submit r3`, and `status r3`.
