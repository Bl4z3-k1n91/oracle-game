const session = JSON.parse(sessionStorage.getItem("competition-session") || "null");
const rounds = document.querySelector("#team-rounds");
const message = document.querySelector("#team-message");
const connection = document.querySelector("#team-connection");
const refreshButton = document.querySelector("#team-refresh");
const defaultR1Config = { chunk_size: 240, overlap: 40, retriever: "bm25", reranker: false };
const r2BugIds = ["stale-index", "case-filter", "embedding-prefix", "token-truncation", "invalid-overlap", "document-mapping", "embedding-normalization", "poisoned-document"];

if (!session?.room || !session?.player || !session?.teamToken) window.location.replace("/");

const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[char]));

async function request(path, body) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify(body)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
  return result;
}

function setMessage(text, type = "info") {
  message.hidden = !text;
  message.textContent = text || "";
  message.classList.toggle("is-error", type === "error");
}

function stateLabel(status) {
  return String(status || "unknown").replace(/\b\w/g, letter => letter.toUpperCase());
}

function savedR1Config() {
  try {
    const candidate = JSON.parse(sessionStorage.getItem("ragtron-r1-config") || "null");
    return candidate && typeof candidate === "object" ? { ...defaultR1Config, ...candidate } : { ...defaultR1Config };
  } catch {
    return { ...defaultR1Config };
  }
}

function roundOneCard(board, receipt) {
  const config = savedR1Config();
  const locked = ["locked", "waiting"].includes(board?.status);
  const receiptText = receipt?.submission
    ? `Submission ${receipt.submission.status}${receipt.score ? ` · Official score ${receipt.score.points.toFixed(2)}/15` : ""}`
    : "No submission yet.";
  return `<article class="card team-round-card team-round-one ${locked ? "is-locked" : ""}">
    <span class="round-label">ROUND 1</span>
    <h2>Rebuild the Memory</h2>
    <p>Tune retrieval settings, run the public practice set, and submit the configuration for official grading.</p>
    <div class="round-meta"><span class="status-pill ${board?.status === "published" ? "is-success" : ""}">${esc(stateLabel(board?.status))}</span>${board?.deadline ? `<span class="status-pill">Deadline ${esc(new Date(board.deadline).toLocaleString())}</span>` : ""}</div>
    <div class="r1-controls" aria-label="Round 1 retrieval configuration">
      <label>Chunk size <output id="r1-chunk-output">${esc(config.chunk_size)}</output><input id="r1-chunk-size" type="range" min="40" max="600" step="20" value="${esc(config.chunk_size)}"></label>
      <label>Overlap <output id="r1-overlap-output">${esc(config.overlap)}</output><input id="r1-overlap" type="range" min="0" max="300" step="10" value="${esc(config.overlap)}"></label>
      <label>Retriever<select id="r1-retriever"><option value="bm25" ${config.retriever === "bm25" ? "selected" : ""}>BM25</option><option value="tfidf" ${config.retriever === "tfidf" ? "selected" : ""}>TF-IDF</option><option value="hybrid" ${config.retriever === "hybrid" ? "selected" : ""}>Hybrid</option></select></label>
      <label class="r1-toggle"><input id="r1-reranker" type="checkbox" ${config.reranker ? "checked" : ""}> Enable reranker</label>
    </div>
    <div class="r1-actions"><button id="r1-practice" class="btn btn--ghost" type="button" ${board?.ready ? "" : "disabled"}>Run practice</button><button id="r1-submit" class="btn btn--primary" type="button" ${board?.status === "open" ? "" : "disabled"}>Submit official</button></div>
    <p id="r1-result" class="team-round-result" role="status">${esc(receiptText)}</p>
  </article>`;
}

function standardCard(round, state, description, title, placeholder = false) {
  const status = state?.status || "locked";
  const locked = ["locked", "waiting"].includes(status);
  return `<article class="card team-round-card ${locked ? "is-locked" : ""} ${placeholder ? "is-placeholder" : ""}"><span class="round-label">${esc(round)}</span><h2>${esc(title)}</h2><p>${esc(description)}</p><div class="round-meta"><span class="status-pill ${status === "published" ? "is-success" : ""}">${esc(stateLabel(status))}</span>${state?.deadline ? `<span class="status-pill">Deadline ${esc(new Date(state.deadline).toLocaleString())}</span>` : ""}</div>${placeholder ? '<button class="btn btn--ghost" type="button" disabled>Coming soon</button>' : ""}</article>`;
}

function roundTwoCard(board, receipt) {
  const locked = ["locked", "waiting"].includes(board?.status);
  const submissionText = receipt?.submission
    ? `Latest ${receipt.submission.kind} submission: ${receipt.submission.status}${receipt.score ? ` · Official score ${Number(receipt.score.points).toFixed(2)}/20` : ""}`
    : "No Round 2 upload yet.";
  const bugResults = receipt?.submission?.bugs;
  const resultText = bugResults && typeof bugResults === "object"
    ? `${submissionText} · ${Object.values(bugResults).filter(Boolean).length}/8 checks passed`
    : submissionText;
  return `<article class="card team-round-card team-round-two ${locked ? "is-locked" : ""}">
    <span class="round-label">ROUND 2</span>
    <h2>Find the Sabotage</h2>
    <p>Download your signed starter, repair the retrieval pipeline locally, then upload a ZIP for checks or final grading.</p>
    <div class="round-meta"><span class="status-pill ${board?.status === "published" ? "is-success" : ""}">${esc(stateLabel(board?.status))}</span>${board?.deadline ? `<span class="status-pill">Deadline ${esc(new Date(board.deadline).toLocaleString())}</span>` : ""}</div>
    <div class="r2-actions"><button id="r2-starter" class="btn btn--ghost" type="button" ${board?.status === "open" ? "" : "disabled"}>Download starter ZIP</button><input id="r2-archive" type="file" accept=".zip,application/zip" ${board?.status === "open" ? "" : "disabled"}></div>
    <div class="r2-actions"><button id="r2-check" class="btn btn--ghost" type="button" ${board?.status === "open" ? "" : "disabled"}>Upload check</button><button id="r2-final" class="btn btn--primary" type="button" ${board?.status === "open" ? "" : "disabled"}>Upload final</button></div>
    <details class="r2-hints"><summary>Hints cost 3 raw points each</summary><div class="r2-bug-list">${r2BugIds.map(bug => `<button class="btn btn--ghost r2-hint" type="button" data-bug="${bug}" ${board?.status === "open" ? "" : "disabled"}>${bug}</button>`).join("")}</div><p id="r2-hint-result" class="team-round-result" role="status"></p></details>
    <p id="r2-result" class="team-round-result" role="status">${esc(resultText)}</p>
  </article>`;
}

function readR1Config() {
  const chunkSize = Number(document.querySelector("#r1-chunk-size").value);
  const maxOverlap = Math.floor(chunkSize / 2);
  const overlap = Math.min(Number(document.querySelector("#r1-overlap").value), maxOverlap);
  const config = {
    chunk_size: chunkSize,
    overlap,
    retriever: document.querySelector("#r1-retriever").value,
    reranker: document.querySelector("#r1-reranker").checked
  };
  sessionStorage.setItem("ragtron-r1-config", JSON.stringify(config));
  return config;
}

function wireR1Controls() {
  const chunk = document.querySelector("#r1-chunk-size");
  const overlap = document.querySelector("#r1-overlap");
  const sync = () => {
    const config = readR1Config();
    document.querySelector("#r1-chunk-output").value = config.chunk_size;
    document.querySelector("#r1-overlap-output").value = config.overlap;
    overlap.max = String(Math.floor(config.chunk_size / 2));
    overlap.value = String(config.overlap);
  };
  chunk.addEventListener("input", sync);
  overlap.addEventListener("input", sync);
  document.querySelector("#r1-retriever").addEventListener("change", readR1Config);
  document.querySelector("#r1-reranker").addEventListener("change", readR1Config);
  document.querySelector("#r1-practice").addEventListener("click", async () => {
    const button = document.querySelector("#r1-practice");
    const result = document.querySelector("#r1-result");
    button.disabled = true;
    result.textContent = "Running practice…";
    try {
      const score = await request("/api/ragtron", {
        action: "practice", room: session.room, player: session.player,
        teamToken: session.teamToken, config: readR1Config()
      });
      result.textContent = `Practice recall@5: ${score.hits}/${score.total} (${(score.recall * 100).toFixed(1)}%)`;
    } catch (error) {
      result.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  document.querySelector("#r1-submit").addEventListener("click", async () => {
    const button = document.querySelector("#r1-submit");
    const result = document.querySelector("#r1-result");
    button.disabled = true;
    result.textContent = "Submitting for official grading…";
    try {
      const submissionId = crypto.randomUUID();
      const response = await request("/api/ragtron", {
        action: "submit", room: session.room, player: session.player,
        teamToken: session.teamToken, submissionId, config: readR1Config()
      });
      result.textContent = `Submission ${response.id}: ${response.status}. Official results are released after the round closes.`;
    } catch (error) {
      result.textContent = error.message;
      button.disabled = false;
    }
  });
}

async function downloadR2Starter() {
  const response = await fetch("/api/ragtron", {
    method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
    body: JSON.stringify({ action: "r2Starter", room: session.room, player: session.player, teamToken: session.teamToken })
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error || `Starter download failed (${response.status}).`);
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = "r2-starter.zip";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function uploadR2(kind) {
  const file = document.querySelector("#r2-archive").files[0];
  if (!file) throw new Error("Choose an R2 ZIP archive first.");
  const form = new FormData();
  form.append("room", session.room);
  form.append("player", session.player);
  form.append("teamToken", session.teamToken);
  form.append("submissionId", crypto.randomUUID());
  form.append("kind", kind);
  form.append("archive", file, file.name);
  const response = await fetch("/api/ragtron-r2", { method: "POST", body: form, cache: "no-store" });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Round 2 upload failed (${response.status}).`);
  return result;
}

function wireR2Controls() {
  document.querySelector("#r2-starter").addEventListener("click", async event => {
    const result = document.querySelector("#r2-result");
    event.currentTarget.disabled = true;
    result.textContent = "Preparing your signed starter…";
    try {
      await downloadR2Starter();
      result.textContent = "Starter downloaded. Extract it, repair the pipeline, and choose the resulting ZIP here.";
    } catch (error) {
      result.textContent = error.message;
    } finally {
      event.currentTarget.disabled = false;
    }
  });
  for (const [id, kind] of [["r2-check", "check"], ["r2-final", "final"]]) {
    document.querySelector(`#${id}`).addEventListener("click", async event => {
      const result = document.querySelector("#r2-result");
      event.currentTarget.disabled = true;
      result.textContent = `Uploading ${kind}…`;
      try {
        const response = await uploadR2(kind);
        result.textContent = `Round 2 ${kind} ${response.id}: ${response.status}.`;
        await loadState();
      } catch (error) {
        result.textContent = error.message;
        event.currentTarget.disabled = false;
      }
    });
  }
  for (const button of document.querySelectorAll(".r2-hint")) {
    button.addEventListener("click", async event => {
      const result = document.querySelector("#r2-hint-result");
      event.currentTarget.disabled = true;
      try {
        const response = await request("/api/ragtron", {
          action: "r2Hint", room: session.room, player: session.player,
          teamToken: session.teamToken, bugId: event.currentTarget.dataset.bug, requestId: crypto.randomUUID()
        });
        result.textContent = `${response.bugId}: ${response.hint} (-${response.penalty} raw points${response.alreadyRedeemed ? "; already redeemed" : ""}).`;
      } catch (error) {
        result.textContent = error.message;
        event.currentTarget.disabled = false;
      }
    });
  }
}

async function loadState() {
  if (!session?.room || !session?.player || !session?.teamToken) return;
  refreshButton.disabled = true;
  try {
    const roomResult = await request("/api/room", { action: "reconnect", pin: session.room, player: session.player, teamToken: session.teamToken });
    const room = roomResult.room;
    if (room.eventId !== "ragtron") throw new Error("This team console is only for a RAGtron room.");
    const [r1, r2, r3, receipt, r2Receipt] = await Promise.all([
      request("/api/ragtron", { action: "board", round: "r1", room: session.room, player: session.player, teamToken: session.teamToken }),
      request("/api/ragtron", { action: "r2Board", room: session.room, player: session.player, teamToken: session.teamToken }),
      request("/api/ragtron", { action: "r3Board", room: session.room, player: session.player, teamToken: session.teamToken }),
      request("/api/ragtron", { action: "receipt", round: "r1", room: session.room, player: session.player, teamToken: session.teamToken }),
      request("/api/ragtron", { action: "r2Receipt", room: session.room, player: session.player, teamToken: session.teamToken })
    ]);
    document.querySelector("#team-event-name").textContent = room.event?.name || "RAGtron Team Console";
    document.querySelector("#team-event-description").textContent = `${room.event?.description || "Repair ORACLE round by round."} · Room ${room.pin}`;
    document.querySelector("#team-identity").textContent = `${session.player} · Room ${room.pin}`;
    document.querySelector("#team-cli-command").textContent = `python arena.py login --server "${window.location.origin}" --room ${room.pin} --team ${session.player} --resume`;
    connection.textContent = "Connected";
    connection.classList.add("is-success");
    connection.classList.remove("is-error");
    setMessage("");
    const r4 = { status: room.stageUnlocks?.global?.includes("r4") ? "available" : "locked" };
    rounds.innerHTML = [
      roundOneCard(r1, receipt),
      roundTwoCard(r2, r2Receipt),
      standardCard("ROUND 3", r3, "Classify unsupported claims without creating false alarms.", "Hallucination Court"),
      standardCard("ROUND 4", r4, "Attack and defense workspace planned for a later backend milestone.", "Red vs Blue", true)
    ].join("");
    wireR1Controls();
    wireR2Controls();
  } catch (error) {
    connection.textContent = "Disconnected";
    connection.classList.add("is-error");
    connection.classList.remove("is-success");
    setMessage(error.message, "error");
  } finally {
    refreshButton.disabled = false;
  }
}

refreshButton.addEventListener("click", loadState);
loadState();
setInterval(loadState, 10_000);
