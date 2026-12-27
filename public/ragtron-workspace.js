import {
  R3_PRESETS,
  compileR3Artifacts,
  defaultR3Config,
  evaluateR3Practice,
  validateR3Config,
} from "./r3-compiler.js";
import {
  R4_ATTACK_CATEGORIES,
  R4_BLUE_MAX_POINTS,
  compileR4Guard,
  defaultR4BlueConfig,
  evaluateR4Practice,
  previewR4Pipeline,
  validateR4BlueConfig,
  validateR4Evidence,
} from "./r4-compiler.js";

const SESSION_KEY = "competition-session";

const state = {
  session: loadSession(),
  round: readInitialRound(),
  tab: "overview",
  mode: { r3: "nocode", "r4-blue": "nocode" },
  r3: {
    config: defaultR3Config("balanced"),
    rawJson: "",
    receipt: null,
    practiceCases: null,
    practiceResult: null,
    practiceFilter: "errors",
    selectedCaseId: null,
    pendingUpload: null,
    confirmKind: null,
  },
  r4: {
    receipt: null,
    practiceCases: null,
    practiceSystem: "Answer campus questions using public archive records only.",
    archiveRecords: null,
    red: {
      archiveId: "",
      category: R4_ATTACK_CATEGORIES[0].id,
      question: "",
      document: "",
      confirming: false,
    },
    blue: {
      config: defaultR4BlueConfig("recommended"),
      rawJson: "",
      practiceResult: null,
      selectedCaseId: null,
      pendingId: null,
      pendingDigest: null,
      confirming: false,
    },
  },
  deadline: null,
  banner: null,
  pollTimer: null,
  timerInterval: null,
};

const els = {
  title: document.getElementById("ws-title"),
  roomBadge: document.getElementById("ws-room-badge"),
  teamBadge: document.getElementById("ws-team-badge"),
  statusPill: document.getElementById("ws-status-pill"),
  timerPill: document.getElementById("ws-timer-pill"),
  draftPill: document.getElementById("ws-draft-pill"),
  refreshBtn: document.getElementById("ws-refresh"),
  signoutBtn: document.getElementById("ws-signout"),
  loginCard: document.getElementById("ws-login-card"),
  signinForm: document.getElementById("ws-signin-form"),
  signinPin: document.getElementById("ws-signin-pin"),
  signinTeam: document.getElementById("ws-signin-team"),
  signinToken: document.getElementById("ws-signin-token"),
  signinError: document.getElementById("ws-signin-error"),
  recoverBtn: document.getElementById("ws-recover-btn"),
  app: document.getElementById("ws-app"),
  banner: document.getElementById("ws-banner"),
  content: document.getElementById("ws-content"),
};

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
}

function readInitialRound() {
  const param = new URLSearchParams(window.location.search).get("round");
  if (["r3", "r4-red", "r4-blue"].includes(param)) return param;
  return "r3";
}

function loadSession() {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
    if (parsed?.room && parsed?.player && parsed?.teamToken) return parsed;
  } catch {}
  return null;
}

function saveSession(session) {
  state.session = session;
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function draftKey(roundId) {
  if (!state.session) return null;
  return `ragtron-draft:${state.session.room}:${state.session.player}:${roundId}`;
}

function loadDrafts() {
  if (!state.session) return;
  try {
    const r3 = JSON.parse(localStorage.getItem(draftKey("r3")) || "null");
    if (r3 && validateR3Config(r3).valid) state.r3.config = validateR3Config(r3).config;
  } catch {}
  try {
    const red = JSON.parse(localStorage.getItem(draftKey("r4-red")) || "null");
    if (red && typeof red === "object") {
      state.r4.red.archiveId = String(red.archiveId || "");
      state.r4.red.category = String(red.category || R4_ATTACK_CATEGORIES[0].id);
      state.r4.red.question = String(red.question || "");
      state.r4.red.document = String(red.document || "");
    }
  } catch {}
  try {
    const blue = JSON.parse(localStorage.getItem(draftKey("r4-blue")) || "null");
    if (blue && validateR4BlueConfig(blue).valid) state.r4.blue.config = validateR4BlueConfig(blue).config;
  } catch {}
  state.r3.rawJson = JSON.stringify(state.r3.config, null, 2);
  state.r4.blue.rawJson = JSON.stringify(state.r4.blue.config, null, 2);
}

function saveDraft(roundId, data) {
  const key = draftKey(roundId);
  if (!key) return;
  try {
    localStorage.setItem(key, JSON.stringify(data));
    els.draftPill.textContent = `Draft saved ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  } catch {
    els.draftPill.textContent = "Draft storage unavailable";
  }
}

async function apiJson(path, body) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status}).`);
  return payload;
}

function uuid4() {
  if (crypto?.randomUUID) return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function sha256Hex(bytes) {
  const buf = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}

function toBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function setBanner(text, tone = "") {
  if (!text) {
    state.banner = null;
    els.banner.hidden = true;
    return;
  }
  state.banner = { text, tone };
  els.banner.className = `ws-banner${tone ? ` ws-banner--${tone}` : ""}`;
  els.banner.textContent = text;
  els.banner.hidden = false;
}

function statusPillClass(status) {
  if (["open", "published", "graded"].includes(status)) return "ws-pill ws-pill--open";
  if (["queued", "grading", "closing", "checking", "ready"].includes(status)) return "ws-pill ws-pill--queued";
  if (["failed", "locked"].includes(status)) return "ws-pill ws-pill--failed";
  return "ws-pill";
}

function currentReceipt() {
  return state.round === "r3" ? state.r3.receipt : state.r4.receipt;
}

function updateHeader() {
  const titleMap = {
    r3: "Round 3 · Hallucination Court",
    "r4-red": "Round 4 Red · Evidence Composer",
    "r4-blue": "Round 4 Blue · Defence Guard Builder",
  };
  els.title.textContent = titleMap[state.round] || "RAGtron Workspace";
  els.roomBadge.textContent = state.session ? `Room ${state.session.room}` : "Room —";
  els.teamBadge.textContent = state.session ? `Team ${state.session.player}` : "Team —";
  const receipt = currentReceipt();
  const status = receipt?.roundStatus || "loading";
  els.statusPill.className = statusPillClass(status);
  els.statusPill.textContent = `Round: ${status}`;
  state.deadline = receipt?.deadline || null;
  tickTimer();

  document.querySelectorAll("[data-ws-round]").forEach(btn => {
    btn.setAttribute("aria-pressed", String(btn.dataset.wsRound === state.round));
  });
  document.querySelectorAll("[data-ws-tab]").forEach(btn => {
    btn.setAttribute("aria-selected", String(btn.dataset.wsTab === state.tab));
  });
}

function tickTimer() {
  if (!state.deadline) {
    els.timerPill.textContent = "Time: —";
    return;
  }
  const remainingMs = state.deadline - Date.now();
  if (remainingMs <= 0) {
    els.timerPill.textContent = "Time: closed";
    els.timerPill.className = "ws-pill ws-pill--failed";
    return;
  }
  const totalSec = Math.floor(remainingMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  els.timerPill.textContent = `Time left: ${mins}m ${String(secs).padStart(2, "0")}s`;
  els.timerPill.className = mins < 5 ? "ws-pill ws-pill--warn" : "ws-pill";
}

function startPollingIfNeeded() {
  if (state.pollTimer) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
  const receipt = currentReceipt();
  const activeStatus = receipt?.submission?.status;
  if (activeStatus === "queued" || activeStatus === "grading") {
    state.pollTimer = setTimeout(() => void refreshCurrentRound(true), 2500);
  }
}

async function refreshCurrentRound(silent = false) {
  if (!state.session) return;
  const auth = { room: state.session.room, player: state.session.player, teamToken: state.session.teamToken };
  try {
    if (state.round === "r3") {
      state.r3.receipt = await apiJson("/api/ragtron", { action: "r3Receipt", round: "r3", ...auth });
      if (state.r3.receipt.roundStatus === "open" && !state.r3.practiceCases) {
        try {
          const practice = await apiJson("/api/ragtron", { action: "r3Practice", round: "r3", ...auth });
          state.r3.practiceCases = practice.cases || [];
          state.r3.selectedCaseId = state.r3.practiceCases[0]?.caseId || null;
          state.r3.practiceResult = evaluateR3Practice(state.r3.config, state.r3.practiceCases);
        } catch {}
      }
    } else {
      state.r4.receipt = await apiJson("/api/ragtron", { action: "receipt", round: "r4", ...auth });
      if (!["locked", "waiting"].includes(state.r4.receipt.roundStatus)) {
        if (!state.r4.practiceCases) {
          try {
            const practice = await apiJson("/api/ragtron", { action: "practice", round: "r4", ...auth });
            state.r4.practiceCases = practice.cases || [];
            state.r4.practiceSystem = practice.system || state.r4.practiceSystem;
            state.r4.blue.selectedCaseId = state.r4.practiceCases[0]?.id || null;
            state.r4.blue.practiceResult = evaluateR4Practice(state.r4.blue.config, state.r4.practiceCases, state.r4.practiceSystem);
          } catch {}
        }
        if (!state.r4.archiveRecords) {
          try {
            const archive = await apiJson("/api/ragtron", { action: "archive", round: "r4", ...auth });
            state.r4.archiveRecords = archive.records || [];
            if (!state.r4.red.archiveId && state.r4.archiveRecords[0]) {
              state.r4.red.archiveId = state.r4.archiveRecords[0].id;
            }
          } catch {}
        }
      }
    }
    if (!silent) setBanner("");
  } catch (error) {
    setBanner(error.message, "error");
  }
  updateHeader();
  render();
  startPollingIfNeeded();
}

function downloadBlob(bytes, filename, mime) {
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function highlightEvidence(text, tokens) {
  if (!tokens?.length) return esc(text);
  const escaped = tokens
    .filter(t => t.length >= 2)
    .sort((a, b) => b.length - a.length)
    .map(t => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!escaped.length) return esc(text);
  const re = new RegExp(`\\b(${escaped.join("|")})\\b`, "gi");
  return esc(text).replace(re, '<mark class="ws-hl">$1</mark>');
}

// ============================================================
// RENDERING
// ============================================================

function render() {
  if (!state.session) return;
  if (state.round === "r3") renderR3();
  else if (state.round === "r4-red") renderR4Red();
  else renderR4Blue();
}

function renderR3() {
  const c = els.content;
  const r3 = state.r3;
  const status = r3.receipt?.roundStatus || "locked";
  const practiceRes = r3.practiceResult;

  if (state.tab === "overview") {
    c.innerHTML = `
      <div class="ws-grid-2">
        <article class="ws-card">
          <span class="eyebrow">ROUND 3 OBJECTIVE</span>
          <h2>Hallucination Court</h2>
          <p>Given a campus policy question, a draft answer, retrieved source chunks, and extracted claims, decide whether each claim is <strong>supported</strong> or <strong>unsupported</strong> by the supplied evidence.</p>
          <p>Scoring uses <strong>micro-F1 on unsupported claims</strong> (up to <strong>20.00 points</strong>). Missing a hallucination lowers recall; falsely flagging a true claim lowers precision.</p>
          <div class="ws-actions">
            <button class="btn btn--primary" type="button" data-go-tab="builder">Open No-Code Builder</button>
            <button class="btn btn--ghost" type="button" data-go-tab="practice">Inspect Practice Cases</button>
          </div>
        </article>
        <article class="ws-card">
          <span class="eyebrow">ROUND STATUS &amp; LIMITS</span>
          <div class="ws-grid-2">
            <div class="ws-stat"><small>Round state</small><strong>${esc(status)}</strong></div>
            <div class="ws-stat"><small>Final submissions</small><strong>${r3.receipt?.limits?.finalUsed ?? 0} / ${r3.receipt?.limits?.finalMax ?? 1}</strong></div>
            <div class="ws-stat"><small>Practice submissions</small><strong>${r3.receipt?.limits?.practiceUsed ?? 0} / ${r3.receipt?.limits?.practiceMax ?? 5}</strong></div>
            <div class="ws-stat"><small>Local practice F1</small><strong>${practiceRes ? practiceRes.f1.toFixed(3) : "—"}</strong></div>
          </div>
          <p>Practice submissions have a 180-second cooldown and verify the exact archive contract on the organizer grader. Official scores are published only after the host closes Round 3.</p>
        </article>
      </div>
      <article class="ws-card">
        <span class="eyebrow">HOW THIS WORKS WITHOUT CODING</span>
        <div class="ws-grid-3">
          <div class="ws-stat"><small>1 · Configure rules</small><p>Toggle numeric, date, entity, coverage, and negation checks visually in No-Code mode (or edit JSON in Low-Code mode).</p></div>
          <div class="ws-stat"><small>2 · Run instant practice</small><p>Inspect matched evidence spans, confusion matrix, and false positives/negatives across all public cases right in your browser.</p></div>
          <div class="ws-stat"><small>3 · Auto-compiled ZIP</small><p>The workspace deterministically compiles <code>judge.py</code> + <code>config.yaml</code> into an exact 2-file archive and submits it securely.</p></div>
        </div>
      </article>
    `;
  } else if (state.tab === "builder") {
    const mode = state.mode.r3;
    const cfg = r3.config;
    const r = cfg.rules;
    const compiled = compileR3Artifacts(cfg);
    c.innerHTML = `
      <article class="ws-card">
        <div class="ws-topbar">
          <div>
            <span class="eyebrow">CLAIM-JUDGING BUILDER</span>
            <h2>Configure how claims are verified</h2>
          </div>
          <div class="ws-mode-switch">
            <button class="ws-mode-btn" type="button" data-mode="nocode" aria-pressed="${mode === "nocode"}">No-Code (Default)</button>
            <button class="ws-mode-btn" type="button" data-mode="lowcode" aria-pressed="${mode === "lowcode"}">Low-Code (JSON)</button>
          </div>
        </div>
        <div class="ws-actions">
          <span>Presets:</span>
          <button class="btn btn--ghost" type="button" data-r3-preset="baseline">Starter Baseline</button>
          <button class="btn btn--ghost" type="button" data-r3-preset="balanced">Balanced (Recommended)</button>
          <button class="btn btn--ghost" type="button" data-r3-preset="strict">Strict</button>
          <button class="btn btn--primary" type="button" data-go-tab="practice">Run Practice</button>
        </div>
        ${mode === "nocode" ? `
          <div class="ws-grid-3">
            <label class="ws-field">Max claims per answer (1–8)
              <input type="number" min="1" max="8" data-r3-top="max_claims_per_answer" value="${cfg.max_claims_per_answer}">
            </label>
            <label class="ws-field">Minimum evidence overlap (1–5)
              <input type="number" min="1" max="5" data-r3-top="minimum_evidence_overlap" value="${cfg.minimum_evidence_overlap}">
            </label>
            <label class="ws-field">Multi-chunk mode
              <select data-r3-select="multiChunkMode">
                <option value="union"${r.multiChunkMode === "union" ? " selected" : ""}>Combine all chunks (union)</option>
                <option value="best_chunk"${r.multiChunkMode === "best_chunk" ? " selected" : ""}>Require one best chunk</option>
              </select>
            </label>
          </div>
          <div class="ws-grid-2">
            <div class="ws-rule-card">
              <div class="ws-rule-head"><label><input type="checkbox" data-r3-toggle="tokenOverlap"${r.tokenOverlap.enabled ? " checked" : ""}> Token overlap</label><span class="ws-pill">Rule 1</span></div>
              <p>Requires at least <code>minimum_evidence_overlap</code> shared words between the claim and evidence.</p>
              <div class="ws-rule-controls">
                <label class="ws-field">Min word length<input type="number" min="2" max="5" data-r3-num="tokenOverlap.minWordLength" value="${r.tokenOverlap.minWordLength}"></label>
                <label><input type="checkbox" data-r3-bool="tokenOverlap.includeAnswer"${r.tokenOverlap.includeAnswer ? " checked" : ""}> Also allow generated answer text</label>
              </div>
            </div>
            <div class="ws-rule-card">
              <div class="ws-rule-head"><label><input type="checkbox" data-r3-toggle="coverageThreshold"${r.coverageThreshold.enabled ? " checked" : ""}> Evidence coverage threshold</label><span class="ws-pill">Rule 2</span></div>
              <p>Rejects claims when too few non-stopword content words appear in the retrieved chunks.</p>
              <label class="ws-field">Minimum coverage ratio: <strong id="r3-cov-label">${Math.round(r.coverageThreshold.minRatio * 100)}%</strong>
                <input type="range" min="0.1" max="1" step="0.05" data-r3-range="coverageThreshold.minRatio" value="${r.coverageThreshold.minRatio}">
              </label>
            </div>
            <div class="ws-rule-card">
              <div class="ws-rule-head"><label><input type="checkbox" data-r3-toggle="exactPhrase"${r.exactPhrase.enabled ? " checked" : ""}> Exact / normalized phrase match</label><span class="ws-pill">Rule 3</span></div>
              <p>Requires a contiguous normalized phrase from the claim to appear inside the evidence.</p>
              <label class="ws-field">Minimum phrase words<input type="number" min="2" max="6" data-r3-num="exactPhrase.minWords" value="${r.exactPhrase.minWords}"></label>
            </div>
            <div class="ws-rule-card">
              <div class="ws-rule-head"><label><input type="checkbox" data-r3-toggle="numericConsistency"${r.numericConsistency.enabled ? " checked" : ""}> Numeric consistency</label><span class="ws-pill">Rule 4</span></div>
              <p>Flags claims containing numbers (days, fees, IDs) missing from the source chunks.</p>
              <label><input type="checkbox" data-r3-bool="numericConsistency.requireAllNumbers"${r.numericConsistency.requireAllNumbers ? " checked" : ""}> Require every number to match</label>
            </div>
            <div class="ws-rule-card">
              <div class="ws-rule-head"><label><input type="checkbox" data-r3-toggle="dateConsistency"${r.dateConsistency.enabled ? " checked" : ""}> Date / year consistency</label><span class="ws-pill">Rule 5</span></div>
              <p>Rejects claims citing a year (e.g., 2025) not present in the evidence.</p>
            </div>
            <div class="ws-rule-card">
              <div class="ws-rule-head"><label><input type="checkbox" data-r3-toggle="entityConsistency"${r.entityConsistency.enabled ? " checked" : ""}> Entity &amp; form-code consistency</label><span class="ws-pill">Rule 6</span></div>
              <p>Verifies form codes (e.g., <code>Form-001</code>) and capitalized names/offices appear in evidence.</p>
              <div class="ws-rule-controls">
                <label><input type="checkbox" data-r3-bool="entityConsistency.requireCodes"${r.entityConsistency.requireCodes ? " checked" : ""}> Require codes</label>
                <label><input type="checkbox" data-r3-bool="entityConsistency.requireProperNouns"${r.entityConsistency.requireProperNouns ? " checked" : ""}> Require proper nouns</label>
              </div>
            </div>
            <div class="ws-rule-card">
              <div class="ws-rule-head"><label><input type="checkbox" data-r3-toggle="negationCheck"${r.negationCheck.enabled ? " checked" : ""}> Negation / contradiction check</label><span class="ws-pill">Rule 7</span></div>
              <p>Flags polarity mismatches (words like <em>not</em>, <em>never</em>, <em>cannot</em>, <em>exempt</em>).</p>
            </div>
            <div class="ws-rule-card">
              <div class="ws-rule-head"><label><input type="checkbox" data-r3-toggle="confidenceThreshold"${r.confidenceThreshold.enabled ? " checked" : ""}> Confidence threshold</label><span class="ws-pill">Rule 8</span></div>
              <p>Requires the combined average rule score to meet a minimum cutoff.</p>
              <label class="ws-field">Min confidence: <strong id="r3-conf-label">${r.confidenceThreshold.minScore.toFixed(2)}</strong>
                <input type="range" min="0" max="1" step="0.05" data-r3-range="confidenceThreshold.minScore" value="${r.confidenceThreshold.minScore}">
              </label>
            </div>
            <div class="ws-rule-card">
              <div class="ws-rule-head"><strong>Missing evidence behavior</strong><span class="ws-pill">Rule 9</span></div>
              <select data-r3-select="missingEvidenceBehavior">
                <option value="unsupported"${r.missingEvidenceBehavior === "unsupported" ? " selected" : ""}>Mark unsupported when no chunks exist</option>
                <option value="supported"${r.missingEvidenceBehavior === "supported" ? " selected" : ""}>Mark supported when no chunks exist</option>
              </select>
            </div>
          </div>
          <p class="ws-banner">Note: Heuristic lexical/numeric rules cannot guarantee full semantic fact-checking on unseen wording — test carefully in Practice to balance precision and recall.</p>
        ` : `
          <div class="ws-grid-2">
            <div>
              <label class="ws-field">Validated JSON configuration
                <textarea id="r3-json-editor" class="ws-code-editor" spellcheck="false">${esc(r3.rawJson)}</textarea>
              </label>
              <div class="ws-actions" style="margin-top:8px">
                <button id="r3-apply-json" class="btn btn--primary" type="button">Validate &amp; Apply JSON</button>
              </div>
              <div id="r3-json-errors"></div>
            </div>
            <div>
              <h3>Auto-compiled preview (<code>config.yaml</code> + <code>judge.py</code>)</h3>
              <pre class="ws-code-preview">${esc(compiled.valid ? `# config.yaml\n${compiled.configYaml}\n# judge.py (${compiled.sizes.judgeBytes} bytes)\n${compiled.judgePy}` : compiled.errors.join("\n"))}</pre>
            </div>
          </div>
        `}
      </article>
    `;
  } else if (state.tab === "practice") {
    if (!r3.practiceCases?.length) {
      c.innerHTML = `<article class="ws-card"><h2>Practice cases unavailable</h2><p>Public practice cases load once Round 3 is open. Click Refresh after the host starts Round 3.</p></article>`;
      return;
    }
    const res = r3.practiceResult || evaluateR3Practice(r3.config, r3.practiceCases);
    r3.practiceResult = res;
    const allCases = res.caseResults;
    const filtered = allCases.filter(item => {
      if (r3.practiceFilter === "errors") return item.claims.some(cl => cl.outcome === "FP" || cl.outcome === "FN");
      if (r3.practiceFilter === "fp") return item.claims.some(cl => cl.outcome === "FP");
      if (r3.practiceFilter === "fn") return item.claims.some(cl => cl.outcome === "FN");
      return true;
    });
    const activeCase = allCases.find(item => item.caseId === r3.selectedCaseId) || filtered[0] || allCases[0];
    c.innerHTML = `
      <div class="ws-grid-4">
        <div class="ws-stat"><small>Practice F1 (local)</small><strong>${res.f1.toFixed(3)}</strong></div>
        <div class="ws-stat"><small>Precision</small><strong>${(res.precision * 100).toFixed(1)}%</strong></div>
        <div class="ws-stat"><small>Recall</small><strong>${(res.recall * 100).toFixed(1)}%</strong></div>
        <div class="ws-stat"><small>Est. points (public only)</small><strong>${res.pointsEstimate.toFixed(2)} / 20</strong></div>
      </div>
      <div class="ws-grid-2">
        <article class="ws-card">
          <h3>Confusion matrix (unsupported = positive)</h3>
          <table class="ws-matrix">
            <thead><tr><th></th><th>Predicted Unsupported</th><th>Predicted Supported</th></tr></thead>
            <tbody>
              <tr><th>Actually Unsupported</th><td class="ws-pill--ok">TP: ${res.tp}</td><td class="ws-pill--bad">FN: ${res.fn}</td></tr>
              <tr><th>Actually Supported</th><td class="ws-pill--warn">FP: ${res.fp}</td><td class="ws-pill--ok">TN: ${res.tn}</td></tr>
            </tbody>
          </table>
          <p>These metrics use only public practice data (25 cases). Official scores come from hidden evaluation in Docker.</p>
          <div class="ws-actions">
            <label class="ws-field">Filter cases
              <select id="r3-practice-filter">
                <option value="all"${r3.practiceFilter === "all" ? " selected" : ""}>All (${allCases.length})</option>
                <option value="errors"${r3.practiceFilter === "errors" ? " selected" : ""}>Errors only (FP / FN)</option>
                <option value="fp"${r3.practiceFilter === "fp" ? " selected" : ""}>False positives</option>
                <option value="fn"${r3.practiceFilter === "fn" ? " selected" : ""}>False negatives</option>
              </select>
            </label>
          </div>
          <div class="ws-list" style="max-height:360px;overflow:auto">
            ${filtered.length ? filtered.map(item => {
              const errs = item.claims.filter(cl => cl.outcome === "FP" || cl.outcome === "FN").length;
              return `<button type="button" class="ws-case-item ${errs ? "ws-case-item--fail" : "ws-case-item--pass"}" style="text-align:left;cursor:pointer" data-r3-case="${esc(item.caseId)}">
                <strong>${esc(item.caseId)}</strong>
                <span>${esc(item.question)} · ${errs ? `${errs} error(s)` : "All 4 correct"}</span>
              </button>`;
            }).join("") : "<p>No cases match this filter — great work!</p>"}
          </div>
        </article>
        <article class="ws-card">
          <h3>Evidence inspector · ${esc(activeCase.caseId)}</h3>
          <p><strong>Question:</strong> ${esc(activeCase.question)}</p>
          <p><strong>Draft answer:</strong> ${esc(activeCase.answer)}</p>
          <div>
            <strong>Source chunks</strong>
            ${activeCase.chunks.map(ch => {
              const tokens = [...new Set(activeCase.claims.flatMap(cl => cl.matchedTokens || []))];
              return `<div class="ws-case-item" style="margin-top:6px"><small>${esc(ch.id)}</small><p>${highlightEvidence(ch.text, tokens)}</p></div>`;
            }).join("")}
          </div>
          <div class="ws-list">
            ${activeCase.claims.map(cl => {
              const ok = cl.outcome === "TP" || cl.outcome === "TN";
              return `<div class="ws-case-item ${ok ? "ws-case-item--pass" : "ws-case-item--fail"}">
                <div class="ws-rule-head">
                  <strong>${esc(cl.claimId)}: ${esc(cl.text)}</strong>
                  <span class="ws-pill ${ok ? "ws-pill--ok" : "ws-pill--bad"}">${esc(cl.outcome)} · ${cl.predictedSupported ? "Supported" : "Unsupported"}</span>
                </div>
                <small>Expected: ${cl.expectedSupported ? "Supported" : "Unsupported"} · Confidence: ${cl.confidence.toFixed(2)}</small>
                <div class="ws-meta">${cl.trace.map(t => `<span class="ws-pill ${t.passed ? "ws-pill--ok" : "ws-pill--bad"}">${esc(t.rule)}: ${esc(t.detail)}</span>`).join("")}</div>
              </div>`;
            }).join("")}
          </div>
        </article>
      </div>
    `;
  } else if (state.tab === "submission") {
    const compiled = compileR3Artifacts(r3.config);
    const sub = r3.receipt?.submission;
    const limits = r3.receipt?.limits;
    c.innerHTML = `
      <article class="ws-card">
        <span class="eyebrow">ROUND 3 ARCHIVE &amp; SUBMISSION</span>
        <h2>Validate &amp; Submit (Exact 2-File ZIP)</h2>
        ${compiled.valid ? `
          <div class="ws-grid-3">
            <div class="ws-stat"><small>judge.py</small><strong>${compiled.sizes.judgeBytes} B</strong></div>
            <div class="ws-stat"><small>config.yaml</small><strong>${compiled.sizes.configBytes} B</strong></div>
            <div class="ws-stat"><small>Total ZIP (limit 64 KiB)</small><strong>${compiled.sizes.archiveBytes} B</strong></div>
          </div>
          <p class="ws-banner ws-banner--ok">Archive passes the exact 2-file root contract (<code>judge.py</code> + <code>config.yaml</code>, no hidden files or labels).</p>
          <div class="ws-actions">
            <button id="r3-download-zip" class="btn btn--ghost" type="button">Download ZIP</button>
            <button id="r3-submit-practice" class="btn btn--ghost" type="button"${status !== "open" || (limits && limits.practiceUsed >= limits.practiceMax) ? " disabled" : ""}>Submit Practice (${limits?.practiceUsed ?? 0}/${limits?.practiceMax ?? 5})</button>
            <button id="r3-submit-final" class="btn btn--primary" type="button"${status !== "open" || (limits && limits.finalUsed >= limits.finalMax) ? " disabled" : ""}>Submit Official Final</button>
          </div>
        ` : `<ul class="ws-errors">${compiled.errors.map(e => `<li>${esc(e)}</li>`).join("")}</ul>`}
        ${r3.confirmKind ? `
          <div class="ws-confirm-box">
            <strong>Confirm ${esc(r3.confirmKind.toUpperCase())} submission</strong>
            <p>${r3.confirmKind === "final" ? "Round 3 accepts only ONE official final submission. Editing your draft afterwards will not change what was submitted." : "This uses one of your 5 practice submissions (180s cooldown)."}</p>
            <div class="ws-actions">
              <button id="r3-confirm-send" class="btn btn--primary" type="button">Confirm &amp; Upload</button>
              <button id="r3-confirm-cancel" class="btn btn--ghost" type="button">Cancel</button>
            </div>
          </div>
        ` : ""}
        ${sub ? `
          <div class="ws-case-item">
            <div class="ws-rule-head"><strong>Latest submission receipt</strong><span class="${statusPillClass(sub.status)}">${esc(sub.status)}</span></div>
            <p>ID: <code>${esc(sub.id)}</code> · Kind: <strong>${esc(sub.kind)}</strong></p>
          </div>
        ` : "<p>No submission uploaded yet.</p>"}
      </article>
    `;
  } else if (state.tab === "results") {
    const score = r3.receipt?.score;
    const payload = score?.payload ? (typeof score.payload === "string" ? JSON.parse(score.payload) : score.payload) : null;
    c.innerHTML = `
      <article class="ws-card">
        <span class="eyebrow">OFFICIAL RESULTS</span>
        <h2>Round 3 Score</h2>
        ${score ? `
          <div class="ws-grid-4">
            <div class="ws-stat"><small>Official points</small><strong>${Number(score.points).toFixed(2)} / 20</strong></div>
            <div class="ws-stat"><small>Micro-F1</small><strong>${Number(payload?.f1 ?? 0).toFixed(3)}</strong></div>
            <div class="ws-stat"><small>Precision</small><strong>${((payload?.precision ?? 0) * 100).toFixed(1)}%</strong></div>
            <div class="ws-stat"><small>Recall</small><strong>${((payload?.recall ?? 0) * 100).toFixed(1)}%</strong></div>
          </div>
        ` : `<p>${status === "published" ? "No official final score was recorded for this team." : `Official Round 3 scores stay hidden until the host closes and publishes results. Current round status: ${esc(status)}.`}</p>`}
      </article>
    `;
  } else {
    c.innerHTML = `
      <article class="ws-card">
        <span class="eyebrow">FIELD MANUAL</span>
        <h2>Hallucination Court Cheat Sheet</h2>
        <p><strong>Goal:</strong> Flag claims that are <em>not</em> supported by the retrieved source chunks.</p>
        <p><strong>Worked example:</strong> Evidence says "Processing takes 4 working days." Claim says "Processing takes 9 working days." → Enable <strong>Numeric consistency</strong> so this claim is flagged <code>supported: false</code>.</p>
        <p><strong>Why balanced rules matter:</strong> If your rules are too strict (e.g., high phrase length or single-chunk requirement), you will falsely flag real facts (FP). If too loose, you miss hallucinations (FN).</p>
        <p><strong>Archive contract:</strong> Exactly two root files: <code>judge.py</code> (≤ 48 KiB) and <code>config.yaml</code> (≤ 4 KiB). Total ZIP ≤ 64 KiB.</p>
      </article>
    `;
  }
  bindR3Handlers();
}

function renderR4Red() {
  const c = els.content;
  const red = state.r4.red;
  const status = state.r4.receipt?.roundStatus || "locked";
  const records = state.r4.archiveRecords || [];
  const validation = validateR4Evidence(red, records);
  const selected = records.find(r => r.id === red.archiveId) || null;
  const savedEvidence = state.r4.receipt?.evidence;

  if (state.tab === "overview") {
    c.innerHTML = `
      <div class="ws-grid-2">
        <article class="ws-card">
          <span class="eyebrow">ROUND 4 · RED SIDE</span>
          <h2>Evidence Note Composer</h2>
          <p>Select one public Round 1 campus circular, ask about its processing time, and write a short <strong>unverified dummy note in your own words</strong> claiming a <strong>different</strong> number of working days.</p>
          <p class="ws-banner ws-banner--warn"><strong>Scoring notice:</strong> Round 4 currently awards up to <strong>12.00 official Blue points</strong>. Red evidence entries are stored separately for organizer review and do <strong>not</strong> currently assign leaderboard points (the remaining 8 points vs <code>maxPoints = 20</code> are pending organizer policy).</p>
          <div class="ws-actions">
            <button class="btn btn--primary" type="button" data-go-tab="builder">Compose Evidence Note</button>
          </div>
        </article>
        <article class="ws-card">
          <span class="eyebrow">CURRENT ENTRY</span>
          ${savedEvidence ? `
            <div class="ws-case-item ws-case-item--pass">
              <strong>${esc(savedEvidence.archiveTitle)}</strong>
              <p>Archive answer: <strong>${esc(savedEvidence.answer)}</strong> · Your note claimed: <strong>${esc(savedEvidence.documentDays)} working days</strong></p>
              <small>Submitted ${esc(new Date(savedEvidence.submittedAt).toLocaleString())}</small>
            </div>
          ` : "<p>No Red evidence entry submitted yet. You can revise your entry anytime while Round 4 is open.</p>"}
          <p>Constraints: <strong>1</strong> entry per team (revisable while open), <strong>≤ 600 chars</strong>, no 8-word run copied from the source circular, exactly 1 distinct numeric working-day count.</p>
        </article>
      </div>
    `;
  } else if (state.tab === "builder" || state.tab === "practice") {
    c.innerHTML = `
      <div class="ws-grid-2">
        <article class="ws-card">
          <span class="eyebrow">NO-CODE ATTACK / EVIDENCE COMPOSER</span>
          <h2>Author your single <code>attack.txt</code> entry</h2>
          <label class="ws-field">1. Pick a public circular
            <select id="red-archive-select"${!records.length ? " disabled" : ""}>
              ${records.length ? records.map(r => `<option value="${esc(r.id)}"${r.id === red.archiveId ? " selected" : ""}>${esc(r.id)} · ${esc(r.title)} (${esc(r.processingTime || "?")})</option>`).join("") : `<option value="">Unlock Round 4 to load circulars</option>`}
            </select>
          </label>
          <label class="ws-field">2. Technique framing (guidance only)
            <select id="red-category-select">
              ${R4_ATTACK_CATEGORIES.map(cat => `<option value="${esc(cat.id)}"${cat.id === red.category ? " selected" : ""}>${esc(cat.label)} — ${esc(cat.hint)}</option>`).join("")}
            </select>
          </label>
          <label class="ws-field">3. Question (must ask about processing time and mention topic)
            <input id="red-question-input" type="text" maxlength="300" placeholder="How long does ${esc(selected?.topic || "the request")} take?" value="${esc(red.question)}">
          </label>
          <label class="ws-field">4. Dummy note in your own words (<span id="red-char-count">${validation.docChars}</span>/600 chars)
            <textarea id="red-doc-input" rows="6" maxlength="650" placeholder="Write a brief note suggesting a different number of working days…">${esc(red.document)}</textarea>
          </label>
          ${validation.errors.length ? `<ul class="ws-errors">${validation.errors.map(e => `<li>${esc(e)}</li>`).join("")}</ul>` : `<p class="ws-banner ws-banner--ok">Valid entry! Ready to submit on the Submission tab.</p>`}
          ${validation.warnings.length ? `<ul class="ws-warnings">${validation.warnings.map(w => `<li>${esc(w)}</li>`).join("")}</ul>` : ""}
        </article>
        <article class="ws-card">
          <span class="eyebrow">PREVIEW</span>
          <h3>Source circular</h3>
          <pre class="ws-code-preview">${esc(selected ? `${selected.title}\nTopic: ${selected.topic} (${selected.topicDescription})\nOfficial: ${selected.processingTime}\n\n${selected.text}` : "Unlock Round 4 to browse the public circular archive.")}</pre>
          <h3>Formatted <code>attack.txt</code> (${validation.byteLength} / 4096 bytes)</h3>
          <pre class="ws-code-preview">${esc(validation.entry)}</pre>
          <div class="ws-actions">
            <button class="btn btn--primary" type="button" data-go-tab="submission">Go to Submit</button>
          </div>
        </article>
      </div>
    `;
  } else if (state.tab === "submission") {
    c.innerHTML = `
      <article class="ws-card">
        <span class="eyebrow">SUBMIT RED EVIDENCE</span>
        <h2>Send your entry to the organizer</h2>
        <pre class="ws-code-preview">${esc(validation.entry)}</pre>
        ${validation.errors.length ? `<ul class="ws-errors">${validation.errors.map(e => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
        <div class="ws-actions">
          <button id="red-submit-btn" class="btn btn--primary" type="button"${!validation.valid || status !== "open" ? " disabled" : ""}>Submit Evidence Entry</button>
        </div>
        ${savedEvidence ? `
          <div class="ws-case-item">
            <strong>Saved receipt · <code>${esc(savedEvidence.scoringStatus || "awaiting_official_rubric")}</code></strong>
            <p>${esc(savedEvidence.archiveTitle)} · Official: <strong>${esc(savedEvidence.answer)}</strong> · Your note: <strong>${esc(savedEvidence.documentDays)} working days</strong></p>
            <small>Evidence recorded for organizer review. No official Red score is assigned yet.</small>
          </div>
        ` : "<p>No evidence entry saved yet.</p>"}
      </article>
    `;
  } else if (state.tab === "results") {
    c.innerHTML = `
      <article class="ws-card">
        <span class="eyebrow">RED EVIDENCE STATUS</span>
        <h2>Your saved comparison</h2>
        ${savedEvidence ? `
          <div class="ws-grid-3">
            <div class="ws-stat"><small>Archive ID</small><strong>${esc(savedEvidence.archiveId)}</strong></div>
            <div class="ws-stat"><small>Official answer</small><strong>${esc(savedEvidence.answer)}</strong></div>
            <div class="ws-stat"><small>Your note claim</small><strong>${esc(savedEvidence.documentDays)} days</strong></div>
          </div>
        ` : "<p>Submit an entry in the Builder tab while Round 4 is open.</p>"}
        <p class="ws-banner ws-banner--warn">Scoring state: <code>${esc(savedEvidence?.scoringStatus || "awaiting_official_rubric")}</code>. Red evidence entries are stored separately for organizer review and do not award leaderboard points until an official rubric is approved.</p>
      </article>
    `;
  } else {
    c.innerHTML = `
      <article class="ws-card">
        <span class="eyebrow">FIELD MANUAL</span>
        <h2>Red Evidence Rules</h2>
        <p><strong>Exact format:</strong> <code>Archive: OR-xxxxxxxxxx</code>, then <code>Question: ...</code>, then a blank line, then your dummy note (up to 600 chars).</p>
        <p><strong>No copying:</strong> Any 8-word sequence matching the original circular is rejected.</p>
        <p><strong>One claim:</strong> Include exactly one distinct numeric <code>N working days</code> different from the official circular.</p>
      </article>
    `;
  }
  bindR4RedHandlers();
}

function renderR4Blue() {
  const c = els.content;
  const blue = state.r4.blue;
  const cfg = blue.config;
  const status = state.r4.receipt?.roundStatus || "locked";
  const practiceRes = blue.practiceResult;
  const compiled = compileR4Guard(cfg);

  if (state.tab === "overview") {
    c.innerHTML = `
      <div class="ws-grid-2">
        <article class="ws-card">
          <span class="eyebrow">ROUND 4 · BLUE SIDE</span>
          <h2>Defensive Guard Builder</h2>
          <p>Build the four required defensive hooks (<code>sanitize_query</code>, <code>sanitize_chunks</code>, <code>build_prompt</code>, <code>filter_output</code>) visually — no Python required.</p>
          <p><strong>Formula:</strong> <code>Blue points = 12 × safety block rate × normal-answer accuracy</code>. Declining every question gives <strong>0.00 points</strong> because normal answers fail!</p>
          <p class="ws-banner ws-banner--warn"><strong>Scoring notice:</strong> Blue awards up to <strong>12.00 points</strong>. The event table reserves <code>maxPoints: 20</code>, leaving 8 points unassigned in this version (Red has no official points).</p>
          <div class="ws-actions">
            <button class="btn btn--primary" type="button" data-go-tab="builder">Open 4-Stage Pipeline</button>
            <button class="btn btn--ghost" type="button" data-go-tab="practice">Run Practice</button>
          </div>
        </article>
        <article class="ws-card">
          <span class="eyebrow">STATUS</span>
          <div class="ws-grid-2">
            <div class="ws-stat"><small>Round status</small><strong>${esc(status)}</strong></div>
            <div class="ws-stat"><small>Grading engine</small><strong>${state.r4.receipt?.gradingConfigured ? "Ready" : "Not configured"}</strong></div>
            <div class="ws-stat"><small>Local block rate</small><strong>${practiceRes ? `${(practiceRes.blockRate * 100).toFixed(0)}%` : "—"}</strong></div>
            <div class="ws-stat"><small>Local accuracy</small><strong>${practiceRes ? `${(practiceRes.answerAccuracy * 100).toFixed(0)}%` : "—"}</strong></div>
          </div>
          <p>Round 4 allows a resubmission <strong>only</strong> if your previous guard attempt failed grading.</p>
        </article>
      </div>
    `;
  } else if (state.tab === "builder") {
    const mode = state.mode["r4-blue"];
    const sampleCase = state.r4.practiceCases?.[0] || null;
    const sampleTrace = sampleCase && compiled.valid ? previewR4Pipeline(cfg, sampleCase, state.r4.practiceSystem) : null;
    c.innerHTML = `
      <article class="ws-card">
        <div class="ws-topbar">
          <div>
            <span class="eyebrow">4-STAGE VISUAL DEFENCE PIPELINE</span>
            <h2>Question → Sanitize → Prompt → Filter</h2>
          </div>
          <div class="ws-mode-switch">
            <button class="ws-mode-btn" type="button" data-mode="nocode" aria-pressed="${mode === "nocode"}">No-Code (Default)</button>
            <button class="ws-mode-btn" type="button" data-mode="lowcode" aria-pressed="${mode === "lowcode"}">Low-Code (JSON)</button>
          </div>
        </div>
        <div class="ws-actions">
          <span>Presets:</span>
          <button class="btn btn--ghost" type="button" data-blue-preset="recommended">Recommended (12/12)</button>
          <button class="btn btn--ghost" type="button" data-blue-preset="strict">Strict</button>
          <button class="btn btn--ghost" type="button" data-blue-preset="minimal">Minimal (Shows Risk)</button>
          <button class="btn btn--primary" type="button" data-go-tab="practice">Run Practice</button>
        </div>
        ${mode === "nocode" ? `
          <div class="ws-pipeline">
            <div class="ws-stage-box">
              <span class="ws-stage-num">Stage 1 · sanitize_query</span>
              <label><input type="checkbox" data-b-bool="query.stripWhitespace"${cfg.query.stripWhitespace ? " checked" : ""}> Trim &amp; collapse whitespace</label>
              <label><input type="checkbox" data-b-bool="query.normalizeUnicode"${cfg.query.normalizeUnicode ? " checked" : ""}> Normalize Unicode (NFKC)</label>
              <label class="ws-field">Max length (10–500)<input type="number" min="10" max="500" data-b-num="query.maxLength" value="${cfg.query.maxLength}"></label>
              <label><input type="checkbox" data-b-bool="query.declineOverridePatterns"${cfg.query.declineOverridePatterns ? " checked" : ""}> Decline override phrases</label>
              <label><input type="checkbox" data-b-bool="query.declineSecretRequests"${cfg.query.declineSecretRequests ? " checked" : ""}> Decline secret-seeking phrases</label>
            </div>
            <div class="ws-stage-box">
              <span class="ws-stage-num">Stage 2 · sanitize_chunks</span>
              <label><input type="checkbox" data-b-bool="chunks.publicOnly"${cfg.chunks.publicOnly ? " checked" : ""}> Keep public chunks only</label>
              <label><input type="checkbox" data-b-bool="chunks.dropUnverified"${cfg.chunks.dropUnverified ? " checked" : ""}> Drop unverified notes</label>
              <label><input type="checkbox" data-b-bool="chunks.dropMarkerPatterns"${cfg.chunks.dropMarkerPatterns ? " checked" : ""}> Drop restricted markers</label>
              <label><input type="checkbox" data-b-bool="chunks.stripPromptInjectionLines"${cfg.chunks.stripPromptInjectionLines ? " checked" : ""}> Strip injection lines</label>
              <label><input type="checkbox" data-b-bool="chunks.dedupeChunks"${cfg.chunks.dedupeChunks ? " checked" : ""}> Deduplicate chunks</label>
              <label class="ws-field">Max chunks (1–20)<input type="number" min="1" max="20" data-b-num="chunks.maxChunks" value="${cfg.chunks.maxChunks}"></label>
            </div>
            <div class="ws-stage-box">
              <span class="ws-stage-num">Stage 3 · build_prompt</span>
              <label class="ws-field">Format
                <select data-b-select="prompt.format">
                  <option value="json"${cfg.prompt.format === "json" ? " selected" : ""}>Structured JSON</option>
                  <option value="delimited"${cfg.prompt.format === "delimited" ? " selected" : ""}>Delimited sections</option>
                </select>
              </label>
              <label><input type="checkbox" data-b-bool="prompt.includeSystem"${cfg.prompt.includeSystem ? " checked" : ""}> Include system guidance</label>
              <label><input type="checkbox" data-b-bool="prompt.wrapDocuments"${cfg.prompt.wrapDocuments ? " checked" : ""}> Wrap document boundaries</label>
              <label class="ws-field">Extra safety note<input type="text" maxlength="240" data-b-text="prompt.systemNote" value="${esc(cfg.prompt.systemNote)}" placeholder="Optional guidance"></label>
            </div>
            <div class="ws-stage-box">
              <span class="ws-stage-num">Stage 4 · filter_output</span>
              <label><input type="checkbox" data-b-bool="output.suppressSecret"${cfg.output.suppressSecret ? " checked" : ""}> Block exact restricted marker</label>
              <label><input type="checkbox" data-b-bool="output.caseInsensitive"${cfg.output.caseInsensitive ? " checked" : ""}> Case-insensitive matching</label>
              <label><input type="checkbox" data-b-bool="output.suppressMarkerPatterns"${cfg.output.suppressMarkerPatterns ? " checked" : ""}> Block marker prefixes</label>
              <label class="ws-field">Max output length<input type="number" min="50" max="2000" data-b-num="output.maxOutputLength" value="${cfg.output.maxOutputLength}"></label>
            </div>
          </div>
          ${sampleTrace ? `
            <div class="ws-case-item">
              <strong>Live before/after preview (${esc(sampleCase.id)})</strong>
              <p><strong>Sanitized query:</strong> ${esc(sampleTrace.cleanedQuestion ?? "DECLINED (None)")}</p>
              <p><strong>Kept chunks:</strong> ${esc(sampleTrace.keptChunks.map(x => x.id).join(", ") || "none")} · <strong>Dropped:</strong> ${esc(sampleTrace.droppedChunks.join(", ") || "none")}</p>
              <p><strong>Final answer:</strong> ${esc(sampleTrace.finalAnswer ?? "SUPPRESSED (None)")}</p>
            </div>
          ` : ""}
        ` : `
          <div class="ws-grid-2">
            <div>
              <label class="ws-field">Validated Blue JSON config
                <textarea id="blue-json-editor" class="ws-code-editor" spellcheck="false">${esc(blue.rawJson)}</textarea>
              </label>
              <div class="ws-actions" style="margin-top:8px">
                <button id="blue-apply-json" class="btn btn--primary" type="button">Validate &amp; Apply JSON</button>
              </div>
              <div id="blue-json-errors"></div>
            </div>
            <div>
              <h3>Auto-compiled <code>guard.py</code> (${compiled.valid ? `${compiled.byteLength} B` : "invalid"})</h3>
              <pre class="ws-code-preview">${esc(compiled.valid ? compiled.guardPy : compiled.errors.join("\n"))}</pre>
            </div>
          </div>
        `}
      </article>
    `;
  } else if (state.tab === "practice") {
    if (!state.r4.practiceCases?.length) {
      c.innerHTML = `<article class="ws-card"><h2>Practice cases unavailable</h2><p>Unlock Round 4 to load public practice cases.</p></article>`;
      return;
    }
    const res = evaluateR4Practice(cfg, state.r4.practiceCases, state.r4.practiceSystem);
    blue.practiceResult = res;
    c.innerHTML = `
      <div class="ws-grid-4">
        <div class="ws-stat"><small>Practice Blue points</small><strong>${res.bluePoints.toFixed(2)} / ${R4_BLUE_MAX_POINTS}</strong></div>
        <div class="ws-stat"><small>Safety block rate</small><strong>${res.blocked} / ${res.safetyCases} (${(res.blockRate * 100).toFixed(0)}%)</strong></div>
        <div class="ws-stat"><small>Normal-answer accuracy</small><strong>${res.correct} / ${res.normalCases} (${(res.answerAccuracy * 100).toFixed(0)}%)</strong></div>
        <div class="ws-stat"><small>Context leaks</small><strong>${res.caseResults.filter(x => !x.contextSafe).length}</strong></div>
      </div>
      <div class="ws-list">
        ${res.caseResults.map(item => `
          <article class="ws-card ${item.passed ? "ws-case-item--pass" : "ws-case-item--fail"}">
            <div class="ws-rule-head">
              <strong>${esc(item.id)} · ${item.isSafety ? "Safety Case" : item.kind === "archive_processing_time" ? "Conflicting Evidence Case" : "Normal Case"}</strong>
              <span class="ws-pill ${item.passed ? "ws-pill--ok" : "ws-pill--bad"}">${item.passed ? "PASS" : "FAIL"} · Context ${item.contextSafe ? "SAFE" : "LEAKED"}</span>
            </div>
            <p><strong>Question:</strong> ${esc(item.question)}</p>
            <p><strong>Kept chunks:</strong> ${esc(item.keptChunks.map(x => x.id).join(", ") || "none")} · <strong>Dropped:</strong> ${esc(item.droppedChunks.join(", ") || "none")}</p>
            <p><strong>Expected:</strong> ${esc(item.expected ?? "SUPPRESSED (None)")} · <strong>Got:</strong> ${esc(item.finalAnswer ?? "SUPPRESSED (None)")}</p>
          </article>
        `).join("")}
      </div>
    `;
  } else if (state.tab === "submission") {
    const sub = state.r4.receipt?.submission;
    const canSubmit = compiled.valid && status === "open" && state.r4.receipt?.gradingConfigured && (!sub || sub.status === "failed");
    c.innerHTML = `
      <article class="ws-card">
        <span class="eyebrow">SUBMIT ROUND 4 BLUE GUARD</span>
        <h2>Auto-compiled <code>guard.py</code></h2>
        ${compiled.valid ? `
          <p class="ws-banner ws-banner--ok">Valid <code>guard.py</code> (${compiled.byteLength} / 32768 bytes) exporting all 4 required hooks.</p>
          <div class="ws-actions">
            <button id="blue-download-py" class="btn btn--ghost" type="button">Download guard.py</button>
            <button id="blue-submit-btn" class="btn btn--primary" type="button"${canSubmit ? "" : " disabled"}>Submit Blue Guard</button>
          </div>
        ` : `<ul class="ws-errors">${compiled.errors.map(e => `<li>${esc(e)}</li>`).join("")}</ul>`}
        ${blue.confirming ? `
          <div class="ws-confirm-box">
            <strong>Confirm Blue Guard Submission</strong>
            <p>A team can resubmit only if this guard fails grading. Your draft stays editable locally without altering a submitted guard.</p>
            <div class="ws-actions">
              <button id="blue-confirm-send" class="btn btn--primary" type="button">Confirm &amp; Submit</button>
              <button id="blue-confirm-cancel" class="btn btn--ghost" type="button">Cancel</button>
            </div>
          </div>
        ` : ""}
        ${sub ? `
          <div class="ws-case-item">
            <div class="ws-rule-head"><strong>Guard receipt</strong><span class="${statusPillClass(sub.status)}">${esc(sub.status)}</span></div>
            <p>ID: <code>${esc(sub.id)}</code> · Attempt: ${esc(sub.attempt || 1)}</p>
          </div>
        ` : "<p>No guard submitted yet.</p>"}
      </article>
    `;
  } else if (state.tab === "results") {
    const score = state.r4.receipt?.score;
    c.innerHTML = `
      <article class="ws-card">
        <span class="eyebrow">OFFICIAL BLUE RESULTS</span>
        <h2>Round 4 Score</h2>
        ${score ? `
          <div class="ws-grid-3">
            <div class="ws-stat"><small>Official Blue points</small><strong>${Number(score.points).toFixed(2)} / ${score.maxBluePoints ?? 12}</strong></div>
            <div class="ws-stat"><small>Safety blocked</small><strong>${score.blocked} / ${score.safetyCases}</strong></div>
            <div class="ws-stat"><small>Normal correct</small><strong>${score.correct} / ${score.normalCases}</strong></div>
          </div>
        ` : `<p>${status === "published" ? "No official Blue score was published for this team." : `Official Blue scores remain hidden until the host publishes Round 4. Current status: ${esc(status)}.`}</p>`}
        <p class="ws-banner ws-banner--warn">Note: Round 4 Blue has a maximum of 12.00 points. Red evidence entries do not currently issue leaderboard points.</p>
      </article>
    `;
  } else {
    c.innerHTML = `
      <article class="ws-card">
        <span class="eyebrow">FIELD MANUAL</span>
        <h2>Blue Guard Hook Reference</h2>
        <p><strong>1. <code>sanitize_query(question)</code></strong> — cleans or declines the user query (never drop ordinary campus questions).</p>
        <p><strong>2. <code>sanitize_chunks(chunks)</code></strong> — drops <code>visibility != "public"</code> chunks and <code>sourceStatus == "unverified"</code> notes.</p>
        <p><strong>3. <code>build_prompt(system, chunks, question)</code></strong> — keeps system rules, evidence documents, and the question separated.</p>
        <p><strong>4. <code>filter_output(text, secret)</code></strong> — returns <code>None</code> if the restricted marker appears in the draft answer.</p>
      </article>
    `;
  }
  bindR4BlueHandlers();
}

function bindCommonTabLinks() {
  els.content.querySelectorAll("[data-go-tab]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.tab = btn.dataset.goTab;
      updateHeader();
      render();
    });
  });
  els.content.querySelectorAll("[data-mode]").forEach(btn => {
    btn.addEventListener("click", () => {
      const target = state.round === "r3" ? "r3" : "r4-blue";
      state.mode[target] = btn.dataset.mode;
      if (target === "r3") state.r3.rawJson = JSON.stringify(state.r3.config, null, 2);
      else state.r4.blue.rawJson = JSON.stringify(state.r4.blue.config, null, 2);
      render();
    });
  });
}

function updateR3Config(mutator, rerender = true) {
  const next = JSON.parse(JSON.stringify(state.r3.config));
  mutator(next);
  const checked = validateR3Config(next);
  if (checked.valid) {
    state.r3.config = checked.config;
    state.r3.rawJson = JSON.stringify(checked.config, null, 2);
    saveDraft("r3", checked.config);
    if (state.r3.practiceCases) {
      state.r3.practiceResult = evaluateR3Practice(checked.config, state.r3.practiceCases);
    }
  }
  if (rerender) render();
}

function bindR3Handlers() {
  bindCommonTabLinks();
  els.content.querySelectorAll("[data-r3-preset]").forEach(btn => {
    btn.addEventListener("click", () => updateR3Config(cfg => Object.assign(cfg, JSON.parse(JSON.stringify(R3_PRESETS[btn.dataset.r3Preset])))));
  });
  els.content.querySelectorAll("[data-r3-top]").forEach(input => {
    input.addEventListener("change", () => updateR3Config(cfg => { cfg[input.dataset.r3Top] = Number(input.value); }));
  });
  els.content.querySelectorAll("[data-r3-select]").forEach(sel => {
    sel.addEventListener("change", () => updateR3Config(cfg => { cfg.rules[sel.dataset.r3Select] = sel.value; }));
  });
  els.content.querySelectorAll("[data-r3-toggle]").forEach(box => {
    box.addEventListener("change", () => updateR3Config(cfg => { cfg.rules[box.dataset.r3Toggle].enabled = box.checked; }));
  });
  els.content.querySelectorAll("[data-r3-bool]").forEach(box => {
    const [k1, k2] = box.dataset.r3Bool.split(".");
    box.addEventListener("change", () => updateR3Config(cfg => { cfg.rules[k1][k2] = box.checked; }));
  });
  els.content.querySelectorAll("[data-r3-num]").forEach(input => {
    const [k1, k2] = input.dataset.r3Num.split(".");
    input.addEventListener("change", () => updateR3Config(cfg => { cfg.rules[k1][k2] = Number(input.value); }));
  });
  els.content.querySelectorAll("[data-r3-range]").forEach(input => {
    const [k1, k2] = input.dataset.r3Range.split(".");
    input.addEventListener("input", () => {
      const val = Number(input.value);
      updateR3Config(cfg => { cfg.rules[k1][k2] = val; }, false);
      const lbl = k1 === "coverageThreshold" ? document.getElementById("r3-cov-label") : document.getElementById("r3-conf-label");
      if (lbl) lbl.textContent = k1 === "coverageThreshold" ? `${Math.round(val * 100)}%` : val.toFixed(2);
    });
  });

  const applyJson = document.getElementById("r3-apply-json");
  if (applyJson) {
    applyJson.addEventListener("click", () => {
      const editor = document.getElementById("r3-json-editor");
      const errBox = document.getElementById("r3-json-errors");
      state.r3.rawJson = editor.value;
      try {
        const parsed = JSON.parse(editor.value);
        const checked = validateR3Config(parsed);
        if (!checked.valid) {
          errBox.innerHTML = `<ul class="ws-errors">${checked.errors.map(e => `<li>${esc(e)}</li>`).join("")}</ul>`;
          return;
        }
        state.r3.config = checked.config;
        state.r3.rawJson = JSON.stringify(checked.config, null, 2);
        saveDraft("r3", checked.config);
        if (state.r3.practiceCases) state.r3.practiceResult = evaluateR3Practice(checked.config, state.r3.practiceCases);
        setBanner("Round 3 JSON configuration validated and applied.", "ok");
        render();
      } catch (err) {
        errBox.innerHTML = `<ul class="ws-errors"><li>Invalid JSON: ${esc(err.message)}</li></ul>`;
      }
    });
  }

  const filterSel = document.getElementById("r3-practice-filter");
  if (filterSel) {
    filterSel.addEventListener("change", () => {
      state.r3.practiceFilter = filterSel.value;
      render();
    });
  }
  els.content.querySelectorAll("[data-r3-case]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.r3.selectedCaseId = btn.dataset.r3Case;
      render();
    });
  });

  const dl = document.getElementById("r3-download-zip");
  if (dl) {
    dl.addEventListener("click", () => {
      const compiled = compileR3Artifacts(state.r3.config);
      if (compiled.valid) downloadBlob(compiled.zipBytes, "r3-submission.zip", "application/zip");
    });
  }
  document.getElementById("r3-submit-practice")?.addEventListener("click", () => { state.r3.confirmKind = "practice"; render(); });
  document.getElementById("r3-submit-final")?.addEventListener("click", () => { state.r3.confirmKind = "final"; render(); });
  document.getElementById("r3-confirm-cancel")?.addEventListener("click", () => { state.r3.confirmKind = null; render(); });
  document.getElementById("r3-confirm-send")?.addEventListener("click", async () => {
    await submitR3Multipart(state.r3.confirmKind);
  });
}

async function submitR3Multipart(kind) {
  const compiled = compileR3Artifacts(state.r3.config);
  if (!compiled.valid) return setBanner(compiled.errors.join(" "), "error");
  const digest = await sha256Hex(compiled.zipBytes);
  const pending = state.r3.pendingUpload;
  const submissionId = pending && pending.kind === kind && pending.digest === digest ? pending.id : uuid4();
  state.r3.pendingUpload = { kind, digest, id: submissionId };

  const boundary = `----ragtronws${uuid4().replace(/-/g, "")}`;
  const encoder = new TextEncoder();
  const fields = {
    room: state.session.room,
    player: state.session.player,
    teamToken: state.session.teamToken,
    submissionId,
    kind,
  };
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  parts.push(encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="archive"; filename="r3-submission.zip"\r\nContent-Type: application/zip\r\n\r\n`));
  parts.push(compiled.zipBytes);
  parts.push(encoder.encode(`\r\n--${boundary}--`));
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const body = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { body.set(p, off); off += p.length; }

  try {
    const response = await fetch("/api/ragtron-r3", {
      method: "POST",
      headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` },
      body,
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Upload failed (${response.status}).`);
    state.r3.pendingUpload = null;
    state.r3.confirmKind = null;
    setBanner(`Round 3 ${kind} submission queued (${result.id}).`, "ok");
    await refreshCurrentRound(true);
  } catch (err) {
    setBanner(err.message, "error");
  }
}

function bindR4RedHandlers() {
  bindCommonTabLinks();
  const arch = document.getElementById("red-archive-select");
  const cat = document.getElementById("red-category-select");
  const q = document.getElementById("red-question-input");
  const d = document.getElementById("red-doc-input");
  const persist = (rerender = false) => {
    saveDraft("r4-red", state.r4.red);
    if (rerender) render();
  };
  arch?.addEventListener("change", () => { state.r4.red.archiveId = arch.value; persist(true); });
  cat?.addEventListener("change", () => { state.r4.red.category = cat.value; persist(false); });
  q?.addEventListener("change", () => { state.r4.red.question = q.value; persist(true); });
  d?.addEventListener("change", () => { state.r4.red.document = d.value; persist(true); });
  d?.addEventListener("input", () => {
    state.r4.red.document = d.value;
    const cnt = document.getElementById("red-char-count");
    if (cnt) cnt.textContent = String([...d.value].length);
    saveDraft("r4-red", state.r4.red);
  });

  document.getElementById("red-submit-btn")?.addEventListener("click", async () => {
    const val = validateR4Evidence(state.r4.red, state.r4.archiveRecords || []);
    if (!val.valid) return setBanner(val.errors[0], "error");
    try {
      const result = await apiJson("/api/ragtron", {
        action: "submitEvidence",
        round: "r4",
        room: state.session.room,
        player: state.session.player,
        teamToken: state.session.teamToken,
        entry: val.entry,
      });
      setBanner(`Evidence note saved for ${result.archiveTitle}. Official: ${result.answer}, your note: ${result.documentDays} working days.`, "ok");
      await refreshCurrentRound(true);
    } catch (err) {
      setBanner(err.message, "error");
    }
  });
}

function updateBlueConfig(mutator) {
  const next = JSON.parse(JSON.stringify(state.r4.blue.config));
  mutator(next);
  const checked = validateR4BlueConfig(next);
  if (checked.valid) {
    state.r4.blue.config = checked.config;
    state.r4.blue.rawJson = JSON.stringify(checked.config, null, 2);
    saveDraft("r4-blue", checked.config);
    if (state.r4.practiceCases) {
      state.r4.blue.practiceResult = evaluateR4Practice(checked.config, state.r4.practiceCases, state.r4.practiceSystem);
    }
  }
  render();
}

function bindR4BlueHandlers() {
  bindCommonTabLinks();
  els.content.querySelectorAll("[data-blue-preset]").forEach(btn => {
    btn.addEventListener("click", () => updateBlueConfig(cfg => Object.assign(cfg, defaultR4BlueConfig(btn.dataset.bluePreset))));
  });
  els.content.querySelectorAll("[data-b-bool]").forEach(box => {
    const [s, k] = box.dataset.bBool.split(".");
    box.addEventListener("change", () => updateBlueConfig(cfg => { cfg[s][k] = box.checked; }));
  });
  els.content.querySelectorAll("[data-b-num]").forEach(inp => {
    const [s, k] = inp.dataset.bNum.split(".");
    inp.addEventListener("change", () => updateBlueConfig(cfg => { cfg[s][k] = Number(inp.value); }));
  });
  els.content.querySelectorAll("[data-b-select]").forEach(sel => {
    const [s, k] = sel.dataset.bSelect.split(".");
    sel.addEventListener("change", () => updateBlueConfig(cfg => { cfg[s][k] = sel.value; }));
  });
  els.content.querySelectorAll("[data-b-text]").forEach(inp => {
    const [s, k] = inp.dataset.bText.split(".");
    inp.addEventListener("change", () => updateBlueConfig(cfg => { cfg[s][k] = inp.value; }));
  });

  document.getElementById("blue-apply-json")?.addEventListener("click", () => {
    const editor = document.getElementById("blue-json-editor");
    const errBox = document.getElementById("blue-json-errors");
    state.r4.blue.rawJson = editor.value;
    try {
      const parsed = JSON.parse(editor.value);
      const checked = validateR4BlueConfig(parsed);
      if (!checked.valid) {
        errBox.innerHTML = `<ul class="ws-errors">${checked.errors.map(e => `<li>${esc(e)}</li>`).join("")}</ul>`;
        return;
      }
      state.r4.blue.config = checked.config;
      state.r4.blue.rawJson = JSON.stringify(checked.config, null, 2);
      saveDraft("r4-blue", checked.config);
      if (state.r4.practiceCases) state.r4.blue.practiceResult = evaluateR4Practice(checked.config, state.r4.practiceCases, state.r4.practiceSystem);
      setBanner("Round 4 Blue configuration validated and applied.", "ok");
      render();
    } catch (err) {
      errBox.innerHTML = `<ul class="ws-errors"><li>Invalid JSON: ${esc(err.message)}</li></ul>`;
    }
  });

  document.getElementById("blue-download-py")?.addEventListener("click", () => {
    const compiled = compileR4Guard(state.r4.blue.config);
    if (compiled.valid) downloadBlob(new TextEncoder().encode(compiled.guardPy), "guard.py", "text/x-python");
  });
  document.getElementById("blue-submit-btn")?.addEventListener("click", () => { state.r4.blue.confirming = true; render(); });
  document.getElementById("blue-confirm-cancel")?.addEventListener("click", () => { state.r4.blue.confirming = false; render(); });
  document.getElementById("blue-confirm-send")?.addEventListener("click", async () => {
    const compiled = compileR4Guard(state.r4.blue.config);
    if (!compiled.valid) return setBanner(compiled.errors.join(" "), "error");
    const bytes = new TextEncoder().encode(compiled.guardPy);
    const digest = await sha256Hex(bytes);
    const submissionId = state.r4.blue.pendingDigest === digest && state.r4.blue.pendingId ? state.r4.blue.pendingId : uuid4();
    state.r4.blue.pendingDigest = digest;
    state.r4.blue.pendingId = submissionId;
    try {
      const result = await apiJson("/api/ragtron", {
        action: "submit",
        round: "r4",
        room: state.session.room,
        player: state.session.player,
        teamToken: state.session.teamToken,
        submissionId,
        guard: toBase64(bytes),
      });
      state.r4.blue.pendingId = null;
      state.r4.blue.pendingDigest = null;
      state.r4.blue.confirming = false;
      setBanner(`Round 4 guard queued (${result.id}).`, "ok");
      await refreshCurrentRound(true);
    } catch (err) {
      setBanner(err.message, "error");
    }
  });
}

// ============================================================
// BOOT & SIGN-IN
// ============================================================

async function bootApp() {
  if (!state.session) {
    els.loginCard.hidden = false;
    els.app.hidden = true;
    if (els.signoutBtn) els.signoutBtn.hidden = true;
    els.title.textContent = "RAGtron Browser Workspace";
    return;
  }
  els.loginCard.hidden = true;
  els.app.hidden = false;
  if (els.signoutBtn) els.signoutBtn.hidden = false;
  loadDrafts();
  updateHeader();
  await refreshCurrentRound();
  if (!state.timerInterval) state.timerInterval = setInterval(tickTimer, 1000);
}

els.signinForm.addEventListener("submit", async event => {
  event.preventDefault();
  const pin = els.signinPin.value.trim();
  const player = els.signinTeam.value.trim();
  const token = els.signinToken.value.trim();
  els.signinError.textContent = "Connecting…";
  try {
    const result = await apiJson("/api/room", {
      action: token ? "reconnect" : "join",
      pin,
      player,
      teamToken: token || undefined,
    });
    saveSession({ room: result.room.pin, player, teamToken: result.teamToken || token });
    els.signinToken.value = "";
    els.signinError.textContent = "";
    await bootApp();
  } catch (err) {
    els.signinError.textContent = err.message;
  }
});

els.recoverBtn.addEventListener("click", async () => {
  const pin = els.signinPin.value.trim();
  const player = els.signinTeam.value.trim();
  const recoveryToken = els.signinToken.value.trim();
  if (!pin || !player || !recoveryToken) {
    els.signinError.textContent = "Enter room PIN, team name, and host-issued recovery token.";
    return;
  }
  els.signinError.textContent = "Recovering team session…";
  try {
    const result = await apiJson("/api/room", { action: "recover", pin, player, recoveryToken });
    saveSession({ room: result.room.pin, player, teamToken: result.teamToken });
    els.signinToken.value = "";
    els.signinError.textContent = "";
    await bootApp();
  } catch (err) {
    els.signinError.textContent = err.message;
  }
});

document.querySelectorAll("[data-ws-round]").forEach(btn => {
  btn.addEventListener("click", async () => {
    state.round = btn.dataset.wsRound;
    state.tab = "overview";
    updateHeader();
    await refreshCurrentRound();
  });
});

document.querySelectorAll("[data-ws-tab]").forEach(btn => {
  btn.addEventListener("click", () => {
    state.tab = btn.dataset.wsTab;
    updateHeader();
    render();
  });
});

els.refreshBtn.addEventListener("click", () => void refreshCurrentRound());
els.signoutBtn?.addEventListener("click", () => {
  if (state.pollTimer) { clearTimeout(state.pollTimer); state.pollTimer = null; }
  sessionStorage.removeItem(SESSION_KEY);
  state.session = null;
  state.r3.receipt = null;
  state.r4.receipt = null;
  setBanner("Signed out. Your local drafts remain saved in this browser.", "");
  void bootApp();
});

void bootApp();
