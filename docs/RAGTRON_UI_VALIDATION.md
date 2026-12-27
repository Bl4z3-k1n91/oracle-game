# RAGtron Browser UI & Experience Validation

Date: 2026-12-27  
Workspace: `/ragtron-workspace.html` (+ `/index.html`, `/host.html`)

## Verified Viewports & Checks (Headless Chrome CDP)
- **1366×768** (standard student laptop): **0 horizontal overflow**, **0 runtime console exceptions**.
- **1920×1080** (full HD display): **0 horizontal overflow**, **0 runtime console exceptions**.

## Participant & Host Flows Exercised
1. **Participant entry (`/index.html`):** Browser workspace entry button (`Open R3 / R4 Browser Workspace`) coexists with preserved R1/R2 ARENA CLI login handoff (`?callbackPort=...&state=...`).
2. **Round 3 workspace:** Overview, No-Code Builder (9 rule blocks + presets), Low-Code JSON editor (validated + live `config.yaml`/`judge.py` preview), Practice (micro-F1, precision, recall, confusion matrix, FP/FN filters, highlighted matched tokens, rule-by-rule trace), Submission (confirm banner, exact 2-file ZIP download & multipart upload), Results (published only), Field Manual.
3. **Round 4 Red composer:** 90 public circular dropdown, framing category guidance, live code-point counter (`X/600`), live validation matching backend, `attack.txt` preview, submit + upsert receipt showing explicit `scoringStatus: awaiting_official_rubric`.
4. **Round 4 Blue builder:** 4-stage visual pipeline (`sanitize_query`, `sanitize_chunks`, `build_prompt`, `filter_output`), live before/after stage preview, Low-Code JSON editor + `guard.py` preview, Practice clearly separating safety block rate from normal-answer accuracy, Submission confirm dialog & status polling, Results (published only).
5. **Host dashboard (`/host.html`):** R1, R2 (separate close + publish), R3 (start/finish/publish + progress pills), R4 (unlock/close/publish + aggregate `Red notes` count), and per-team **Issue recovery** button.

## Accessibility & Safety Basics
- Semantic `<main>`, `<header>`, `<nav>`, `role="tablist"`, `role="tab"`, `aria-selected`, `aria-pressed`, `role="status"`, `aria-live="polite"`.
- Visible `:focus-visible` outlines using `--primary`.
- All dynamic HTML escaped through `esc()` to prevent XSS.
- Persistent drafts scoped to `localStorage["ragtron-draft:<room>:<team>:<round>"]`; never overwrite submitted artifacts.
