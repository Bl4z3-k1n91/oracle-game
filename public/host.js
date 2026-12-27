const eventSelect = document.querySelector("#event-select");
const roomPin = document.querySelector("#room-pin");
const message = document.querySelector("#host-message");
const createButton = document.querySelector("#new-room");
const startButton = document.querySelector("#start-room");
const closeButton = document.querySelector("#close-room");
const ragtronRounds = document.querySelector("#ragtron-rounds");
const genericStages = document.querySelector("#generic-stages");
const roundCards = [...ragtronRounds.querySelectorAll("[data-round]")];
const roundCommands = [
  { id: "r1-start", stage: "r1", roomAction: "start" },
  { id: "ragtron-finish", stage: "r1", action: "finish", confirmation: "Close Round 1 submissions and publish scores after grading?" },
  { id: "r2-unlock", stage: "r2", roomAction: "unlock" },
  { id: "ragtron-r2-finish", stage: "r2", action: "r2Finish", confirmation: "Close Round 2 submissions and begin final grading?" },
  { id: "ragtron-r2-publish", stage: "r2", action: "r2Publish", confirmation: "Publish the completed Round 2 scores?" },
  { id: "r3-start", stage: "r3", action: "r3Start" },
  { id: "r3-finish", stage: "r3", action: "r3Finish" },
  { id: "r3-publish", stage: "r3", action: "r3Publish" },
  { id: "r4-unlock", stage: "r4", roomAction: "unlock" },
  { id: "r4-finish", stage: "r4", action: "finish", confirmation: "Close Round 4 guard submissions?" },
  { id: "r4-publish", stage: "r4", action: "publish" },
];
const prepareCommands = [
  { id: "r1-prepare", round: "r1" },
  { id: "r2-prepare", round: "r2" },
  { id: "r3-prepare", round: "r3" },
];
let roundActionInProgress = false;
const storageKey = "competition-host-session";

let hostSession = JSON.parse(sessionStorage.getItem(storageKey) || "null");
let currentRoom;
let refreshTimer;

const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[char]));
const api = async (path, body, method = "POST") => {
  const response = await fetch(path, {
    method,
    headers: method === "POST" ? { "Content-Type": "application/json" } : {},
    ...(method === "POST" ? { body: JSON.stringify(body) } : {})
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
  return result;
};

const roundStatus = {
  waiting: "Ready to start",
  open: "Accepting submissions",
  closing: "Grading submissions",
  checking: "Grading submissions",
  ready: "Ready to publish",
  published: "Scores published",
};

function updateRoundControls(room, boards) {
  const [r1, r2, r3, r4] = boards;
  const enabled = {
    "r1-prepare": true,
    "r1-start": r1?.ready && r1.status === "waiting",
    "ragtron-finish": r1?.status === "open",
    "r2-unlock": r1?.status === "published" && r2?.status === "waiting" && !room.stageUnlocks.global.includes("r2"),
    "ragtron-r2-finish": r2?.status === "open",
    "ragtron-r2-publish": r2?.status === "graded",
    "r3-start": r3?.status === "waiting",
    "r3-finish": r3?.status === "open",
    "r3-publish": r3?.status === "ready",
    "r4-unlock": !room.stageUnlockBlocks?.r4 && !room.stageUnlocks.global.includes("r4"),
    "r4-finish": r4?.status === "open",
    "r4-publish": r4?.status === "ready",
    "r2-prepare": true,
    "r3-prepare": true,
  };
  for (const { id } of [...roundCommands, ...prepareCommands]) {
    document.getElementById(id).disabled = roundActionInProgress || !enabled[id];
  }
  const active = [r1, r2, r3, r4].some(board => ["open", "closing", "checking"].includes(board?.status));
  closeButton.disabled = roundActionInProgress || !r1 || active || r4?.status === "ready";
}

function renderRoundFour(room, board) {
  const status = document.querySelector("#r4-status");
  const progress = document.querySelector("#r4-team-progress");
  const review = document.querySelector("#r4-evidence-review");
  const reviewCount = document.querySelector("#r4-evidence-count");
  const reviewList = document.querySelector("#r4-evidence-list");
  if (!room.stageUnlocks.global.includes("r4")) {
    status.textContent = room.stageUnlockBlocks?.r4 || "Ready to unlock";
    if (progress) progress.hidden = true;
    if (review) review.hidden = true;
  } else if (!board) {
    status.textContent = "Round 4 status unavailable.";
    if (progress) progress.hidden = true;
    if (review) review.hidden = true;
  } else if (board.status === "open" && !board.gradingConfigured) {
    status.textContent = `Practice open · configure the grading image and cases to accept guards · ${board.evidenceSubmissions ?? 0} Red notes`;
  } else {
    const label = { ...roundStatus, published: "Blue scores published" }[board.status];
    status.textContent = `${label} · ${board.teams} teams · ${board.pending} pending · ${board.failed} failed attempts · ${board.evidenceSubmissions ?? 0} Red notes`;
  }
  if (progress && board?.teamProgress?.length) {
    progress.hidden = false;
    progress.innerHTML = board.teamProgress.map(item =>
      `<span class="tag t-info">${esc(item.team)} · Blue #${esc(item.attempt)} · ${esc(item.status)}</span>`
    ).join(" ");
  } else if (progress) {
    progress.hidden = true;
  }
  if (review && reviewCount && reviewList && board?.evidenceList?.length) {
    review.hidden = false;
    reviewCount.textContent = `${board.evidenceList.length} entries · ${board.redScoringStatus || "awaiting_official_rubric"}`;
    reviewList.innerHTML = board.evidenceList.map(item =>
      `<div class="inspect-kv" style="margin-bottom:8px"><small>${esc(item.team)} · ${esc(item.archiveId)} · ${esc(item.scoringStatus || "awaiting_official_rubric")}</small><strong>${esc(item.archiveTitle)} (official: ${esc(item.answer)} vs note: ${esc(item.documentDays)} days)</strong><p class="inspect-note">${esc(item.question)}<br>${esc(item.document)}</p></div>`
    ).join("");
  } else if (review) {
    review.hidden = true;
  }
}

for (const { id, round } of prepareCommands) {
  document.getElementById(id).addEventListener("click", async event => {
    if (!currentRoom || roundActionInProgress) return;
    const pin = currentRoom.pin;
    roundActionInProgress = true;
    event.currentTarget.disabled = true;
    message.textContent = `Preparing Round ${round.slice(1)}…`;
    try {
      const result = await api("/api/ragtron", { action: "prepare", round, room: pin, hostToken: hostSession.hostToken });
      message.textContent = result.message;
    } catch (error) {
      message.textContent = error.message;
    } finally {
      roundActionInProgress = false;
      if (currentRoom?.pin === pin) await refreshRoom();
    }
  });
}

async function refreshRagtronRounds(room) {
  const hostToken = hostSession.hostToken;
  const stages = new Set(room.event.stages.map(stage => stage.id));
  const boards = await Promise.allSettled(["r1", "r2", "r3", "r4"].map(round => stages.has(round)
    ? api("/api/ragtron", { action: round === "r3" ? "r3Board" : round === "r2" ? "r2Board" : "board", round, room: room.pin, hostToken })
    : null));
  if (currentRoom !== room || roundActionInProgress) return;
  const [r1, r2, r3, r4] = boards.map(entry => entry.status === "fulfilled" ? entry.value : null);

  const summary = board => `${roundStatus[board.status] || board.status} · ${board.submissions ?? 0} submissions from ${board.teams ?? 0} teams`;
  document.querySelector("#ragtron-status").textContent = r1
    ? r1.ready ? summary(r1) : "Prepare the Round 1 starter on the organizer machine."
    : "Round 1 status unavailable.";
  let roundTwoStatus = "Round 2 status unavailable.";
  if (r2?.status === "waiting") {
    roundTwoStatus = r1?.status === "published" ? "Ready to unlock" : "Waiting for Round 1 scores";
  } else if (r2) {
    const jobs = Object.values(r2.jobs || {}).reduce((sum, count) => sum + count, 0);
    const submissions = (r2.teams || []).length;
    roundTwoStatus = r2.status === "open" && !r2.gradingConfigured
      ? "Practice open · configure the grading container for official submissions"
      : `${roundStatus[r2.status] || r2.status} · ${submissions} submissions · ${jobs} grading jobs`;
  }
  document.querySelector("#ragtron-r2-status").textContent = roundTwoStatus;
  const jobCount = Object.values(r3?.jobs || {}).reduce((sum, count) => sum + count, 0);
  document.querySelector("#r3-status").textContent = r3
    ? r3.status === "locked" ? "Waiting for Round 2 scores" : `${roundStatus[r3.status]} · ${jobCount} grading jobs`
    : "Round 3 status unavailable.";
  const progress = document.querySelector("#r3-team-progress");
  progress.hidden = !r3?.teams?.length;
  progress.innerHTML = (r3?.teams || []).map(item =>
    `<span class="tag t-info">${esc(item.team)} · ${esc(item.kind)} · ${esc(item.status)}</span>`
  ).join(" ");
  renderRoundFour(room, r4);
  updateRoundControls(room, [r1, r2, r3, r4]);
}

for (const { id, stage, roomAction, action, confirmation } of roundCommands) {
  document.getElementById(id).addEventListener("click", async () => {
    if (!currentRoom || roundActionInProgress || (confirmation && !window.confirm(confirmation))) return;
    const { pin } = currentRoom;
    const { hostToken } = hostSession;
    roundActionInProgress = true;
    updateRoundControls(currentRoom, []);
    let failure;
    try {
      if (roomAction) {
        await api("/api/room", { action: roomAction, pin, hostToken, stage });
        if (id === "r2-unlock") {
          await api("/api/ragtron", { action: "r2Start", room: pin, hostToken });
        }
      } else {
        await api("/api/ragtron", { action, round: stage, room: pin, hostToken });
      }
    } catch (error) {
      failure = error;
    } finally {
      roundActionInProgress = false;
    }
    if (currentRoom?.pin !== pin) return;
    try {
      await refreshRoom();
      if (failure) message.textContent = failure.message;
    } catch (error) {
      message.textContent = error.message;
    }
  });
}

function renderRoom(room) {
  const changedRoom = currentRoom?.pin !== room.pin;
  const isRagtron = room.eventId === "ragtron";
  currentRoom = room;
  roomPin.textContent = `Room ${room.pin}`;
  message.textContent = `${room.event.name} · ${room.status} · ${room.event.version}`;
  document.querySelector("#player-count").textContent = room.players.length;
  document.querySelector("#players").innerHTML = room.players.length
    ? room.players.map(player => `<div class="tag t-info">${esc(player.name)} <button type="button" data-recover-team="${esc(player.name)}">Issue recovery</button></div>`).join(" ")
    : "Waiting for participants.";
  document.querySelectorAll("[data-recover-team]").forEach(button => {
    button.addEventListener("click", async () => {
      const team = button.dataset.recoverTeam;
      if (!window.confirm(`Issue a one-time recovery token for team "${team}"?`)) return;
      button.disabled = true;
      try {
        const result = await api("/api/room", {
          action: "issueRecovery",
          pin: room.pin,
          hostToken: hostSession.hostToken,
          player: team
        });
        window.prompt(`One-time recovery token for ${team} (expires ${new Date(result.expiresAt).toLocaleTimeString()}):`, result.recoveryToken);
        await refreshRoom();
      } catch (error) {
        message.textContent = error.message;
        button.disabled = false;
      }
    });
  });

  const unlocked = new Set(room.stageUnlocks.global);
  document.querySelector("#stage-controls").innerHTML = (isRagtron ? [] : room.event.stages).map(stage => {
    const isUnlocked = unlocked.has(stage.id);
    const blockedReason = room.stageUnlockBlocks?.[stage.id];
    const unlockButton = isUnlocked ? "" : ` <button type="button" data-unlock-stage="${esc(stage.id)}"${blockedReason ? " disabled" : ""}>Unlock</button>`;
    return `<div class="tag ${isUnlocked ? "t-success" : "t-info"}">${esc(stage.name)} · ${esc(stage.id)} · ${isUnlocked ? "unlocked" : "locked"}${unlockButton}${blockedReason ? ` <span>${esc(blockedReason)}</span>` : ""}</div>`;
  }).join(" ");
  document.querySelectorAll("[data-unlock-stage]").forEach(button => {
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await api("/api/room", {
          action: "unlock",
          pin: room.pin,
          hostToken: hostSession.hostToken,
          stage: button.dataset.unlockStage
        });
        await refreshRoom();
      } catch (error) {
        message.textContent = error.message;
        button.disabled = false;
      }
    });
  });

  const scores = room.scores || [];
  const stages = room.event.stages;
  document.querySelector("#leaderboard").innerHTML = room.players.length
    ? `<div class="table-scroll"><table class="data-table"><thead><tr><th>Team</th>${stages.map(stage => `<th>${esc(stage.id === "r4" && isRagtron ? "Red vs Blue · Blue points" : stage.name)}</th>`).join("")}<th>Total</th></tr></thead><tbody>${room.players.map(player => {
      const byStage = new Map(scores.filter(score => score.player === player.name).map(score => [score.stage, Number(score.points ?? score.score) || 0]));
      const values = stages.map(stage => byStage.get(stage.id) || 0);
      return `<tr><td>${esc(player.name)}</td>${values.map(value => `<td>${value.toFixed(2)}</td>`).join("")}<td>${values.reduce((sum, value) => sum + value, 0).toFixed(2)}</td></tr>`;
    }).join("")}</tbody></table></div>`
    : "Scores will appear when teams join and submit.";
  document.querySelector("#activity-log").innerHTML = room.activity.length
    ? room.activity.slice(0, 100).map(item => `<div class="tag t-info">${esc(new Date(item.createdAt).toLocaleString())} · ${esc(item.player || "Host")} · ${esc(item.event)}</div>`).join("<br>")
    : "No activity recorded.";

  startButton.hidden = isRagtron;
  startButton.disabled = isRagtron || room.status !== "lobby";
  genericStages.hidden = isRagtron;
  ragtronRounds.hidden = !isRagtron;
  if (!isRagtron) {
    closeButton.disabled = false;
    return;
  }

  if (changedRoom) {
    closeButton.disabled = true;
    for (const { id } of roundCommands) document.getElementById(id).disabled = true;
  }
  const stagesInRoom = new Set(stages.map(stage => stage.id));
  for (const card of roundCards) card.hidden = !stagesInRoom.has(card.dataset.round);
  const projector = `/ragtron.html?room=${encodeURIComponent(room.pin)}`;
  document.querySelector("#ragtron-projector").href = projector;
  document.querySelector("#ragtron-r2-projector").href = `${projector}&round=r2`;
  document.querySelector("#r3-projector").href = `${projector}&round=r3`;
  if (!roundActionInProgress) void refreshRagtronRounds(room);
}

async function refreshRoom() {
  if (!hostSession) return;
  const session = hostSession;
  const result = await api("/api/room", { action: "get", pin: session.pin, hostToken: session.hostToken });
  if (hostSession === session) renderRoom(result.room);
}

async function loadEvents() {
  const result = await api("/api/events", null, "GET");
  eventSelect.innerHTML = result.events.map(event =>
    `<option value="${esc(event.id)}">${esc(event.name)} · ${esc(event.version)}</option>`
  ).join("");
  createButton.disabled = !result.events.length;
  if (!result.events.length) message.textContent = "No event definitions are registered.";
}

createButton.addEventListener("click", async () => {
  createButton.disabled = true;
  try {
    if (hostSession && !window.confirm("Create another room? The current room will remain open.")) return;
    const result = await api("/api/room", { action: "create", eventId: eventSelect.value });
    hostSession = { pin: result.room.pin, hostToken: result.hostToken };
    sessionStorage.setItem(storageKey, JSON.stringify(hostSession));
    renderRoom(result.room);
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = setInterval(() => refreshRoom().catch(error => { message.textContent = error.message; }), 5000);
  } catch (error) {
    message.textContent = error.message;
  } finally {
    createButton.disabled = !eventSelect.options.length;
  }
});

startButton.addEventListener("click", async () => {
  startButton.disabled = true;
  try {
    const result = await api("/api/room", {
      action: "start",
      pin: hostSession.pin,
      hostToken: hostSession.hostToken
    });
    renderRoom(result.room);
  } catch (error) {
    message.textContent = error.message;
    startButton.disabled = false;
  }
});

closeButton.addEventListener("click", async () => {
  closeButton.disabled = true;
  try {
    await api("/api/room", {
      action: "close",
      pin: hostSession.pin,
      hostToken: hostSession.hostToken
    });
    if (refreshTimer) clearInterval(refreshTimer);
    sessionStorage.removeItem(storageKey);
    hostSession = null;
    currentRoom = null;
    ragtronRounds.hidden = true;
    genericStages.hidden = false;
    startButton.hidden = false;
    roomPin.textContent = "Host dashboard";
    message.textContent = "Room closed.";
    document.querySelector("#players").textContent = "No active room.";
    document.querySelector("#stage-controls").textContent = "No active room.";
    document.querySelector("#leaderboard").textContent = "No scores recorded.";
    document.querySelector("#activity-log").textContent = "No activity recorded.";
    startButton.disabled = true;
    eventSelect.disabled = false;
    closeButton.disabled = true;
  } catch (error) {
    message.textContent = error.message;
    closeButton.disabled = false;
  }
});

loadEvents()
  .then(() => hostSession ? refreshRoom() : null)
  .then(() => {
    if (hostSession) refreshTimer = setInterval(() => refreshRoom().catch(error => { message.textContent = error.message; }), 5000);
  })
  .catch(error => { message.textContent = error.message; });
