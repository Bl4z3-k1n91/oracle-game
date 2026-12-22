const parameters = new URLSearchParams(location.search);
const room = parameters.get("room");
const requestedRound = parameters.get("round");
const round = ["r2", "r3"].includes(requestedRound) ? requestedRound : "r1";
if (round === "r2") {
  document.querySelector("#round-title").textContent = "Find the Sabotage";
  document.querySelector("#metric").textContent = "Checks passed";
}
const status = document.querySelector("#round-status");
const body = document.querySelector("#leaderboard");
const results = document.querySelector("#results");
const labels = {
  waiting: "Waiting for the host to start",
  open: "Round open",
  closing: "Submissions closed. Grading in progress",
  published: "Official results"
};
if (round === "r3") {
  document.querySelector("h1").textContent = "Hallucination Court";
  document.querySelector("thead tr").replaceChildren(...["Rank", "Team", "F1", "Precision", "Recall", "Round points"].map(text => {
    const cell = document.createElement("th"); cell.scope = "col"; cell.textContent = text; return cell;
  }));
}

async function refresh() {
  try {
    const response = await fetch("/api/ragtron", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: round === "r3" ? "r3Board" : "board", room, round })
    });
    const board = await response.json();
    if (!response.ok) throw new Error(board.error);
    const total = Object.values(board.jobs || {}).reduce((sum, value) => sum + value, 0);
    status.textContent = `${labels[board.status] || board.status} · ${round === "r3" ? total + " grading jobs" : board.submissions + " submissions from " + board.teams + " teams"}`;
    results.hidden = board.status !== "published";
    body.replaceChildren(...board.leaderboard.map((entry, index) => {
      const row = document.createElement("tr");
      const metrics = round === "r3"
        ? [entry.f1, entry.precision, entry.recall].map(value => Number(value).toFixed(3))
        : [round === "r2" ? `${entry.checksPassed}/8` : `${entry.hits}/${entry.total}`];
      const values = [index + 1, entry.team, ...metrics, `${entry.points.toFixed(2)} / ${board.maxPoints}`];
      for (const value of values) {
        row.insertCell().textContent = value;
      }
      return row;
    }));
  } catch (error) {
    status.textContent = error.message;
  } finally {
    setTimeout(refresh, 3000);
  }
}

if (/^\d{6}$/.test(room || "")) {
  document.querySelector("#room").textContent = `Room ${room}`;
  void refresh();
} else {
  status.textContent = "Open the projector link from a RAGtron host room.";
}
