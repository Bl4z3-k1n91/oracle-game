const form = document.querySelector("#join-form");
const message = document.querySelector("#message");
const ragtronGuidance = document.querySelector("#ragtron-guidance");

function parseCliHandoff() {
  const params = new URLSearchParams(window.location.search);
  const rawPort = params.get("callbackPort");
  const state = params.get("state");
  if (!rawPort && !state) return null;
  const room = (params.get("room") || "").trim();
  const team = (params.get("team") || "").trim();
  const port = /^\d+$/.test(rawPort || "") ? Number(rawPort) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { invalid: "Invalid ARENA CLI callback port." };
  }
  if (!/^[A-Za-z0-9_-]{16,256}$/.test(state || "")) {
    return { invalid: "Invalid ARENA CLI callback state." };
  }
  if (!/^\d{6}$/.test(room) || !/^[a-zA-Z0-9_-]{1,20}$/.test(team)) {
    return { invalid: "Invalid room PIN or team name for ARENA CLI login." };
  }
  return { room, team, callbackPort: port, state };
}

const cliHandoff = parseCliHandoff();
let cliHandoffDone = false;

async function requestRoom(body) {
  const response = await fetch("/api/room", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not connect to this room.");
  return result;
}

async function postCliCallback(payload) {
  const response = await fetch(`http://127.0.0.1:${cliHandoff.callbackPort}/arena/callback`, {
    method: "POST",
    mode: "cors",
    credentials: "omit",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      state: cliHandoff.state,
      room: cliHandoff.room,
      player: cliHandoff.team,
      ...payload
    })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `CLI callback failed (${response.status}).`);
  return result;
}

function scrubHandoffQuery() {
  if (window.history?.replaceState) {
    window.history.replaceState(null, "", window.location.pathname);
  }
}

function setupCliHandoffUI() {
  if (!cliHandoff) return;
  if (cliHandoff.invalid) {
    message.textContent = cliHandoff.invalid;
    return;
  }

  form.elements.room.value = cliHandoff.room;
  form.elements.player.value = cliHandoff.team;
  form.elements.room.readOnly = true;
  form.elements.player.readOnly = true;
  form.querySelector("button").textContent = "Authenticate CLI";
  message.textContent = `Confirm ARENA CLI login for team "${cliHandoff.team}" in room ${cliHandoff.room}.`;

  const panel = document.createElement("div");
  panel.id = "ragtron-cli-handoff";

  const info = document.createElement("p");
  info.textContent = `Room ${cliHandoff.room} · Team ${cliHandoff.team}`;
  panel.appendChild(info);

  const recoveryBox = document.createElement("div");
  recoveryBox.hidden = true;

  const tokenLabel = document.createElement("label");
  tokenLabel.textContent = "Existing team token or host-issued recovery token";
  const tokenInput = document.createElement("input");
  tokenInput.type = "password";
  tokenInput.autocomplete = "off";
  tokenInput.placeholder = "Paste team token or recovery token";
  tokenLabel.appendChild(tokenInput);
  recoveryBox.appendChild(tokenLabel);

  const recoveryActions = document.createElement("div");
  const reconnectButton = document.createElement("button");
  reconnectButton.type = "button";
  reconnectButton.className = "btn btn--primary";
  reconnectButton.textContent = "Reconnect with token";
  const recoverButton = document.createElement("button");
  recoverButton.type = "button";
  recoverButton.className = "btn btn--ghost";
  recoverButton.textContent = "Recover with host token";
  recoveryActions.appendChild(reconnectButton);
  recoveryActions.appendChild(recoverButton);
  recoveryBox.appendChild(recoveryActions);

  const cancelButton = document.createElement("button");
  cancelButton.type = "button";
  cancelButton.className = "btn btn--ghost";
  cancelButton.textContent = "Cancel CLI login";

  panel.appendChild(recoveryBox);
  panel.appendChild(cancelButton);
  form.insertAdjacentElement("afterend", panel);

  function finishHandoff(statusText) {
    cliHandoffDone = true;
    tokenInput.value = "";
    recoveryBox.hidden = true;
    cancelButton.disabled = true;
    reconnectButton.disabled = true;
    recoverButton.disabled = true;
    form.querySelector("button").disabled = true;
    scrubHandoffQuery();
    message.textContent = statusText;
  }

  async function completeWithToken(token) {
    sessionStorage.setItem("competition-session", JSON.stringify({
      room: cliHandoff.room,
      player: cliHandoff.team,
      teamToken: token
    }));
    await postCliCallback({ teamToken: token });
    finishHandoff(`ARENA CLI authenticated for ${cliHandoff.team} in room ${cliHandoff.room}. You can close this tab.`);
  }

  reconnectButton.addEventListener("click", async () => {
    if (cliHandoffDone) return;
    const token = tokenInput.value.trim();
    if (!token) {
      message.textContent = "Enter your existing team token.";
      tokenInput.focus();
      return;
    }
    reconnectButton.disabled = true;
    message.textContent = "Verifying existing team session…";
    try {
      await requestRoom({ action: "reconnect", pin: cliHandoff.room, player: cliHandoff.team, teamToken: token });
      await completeWithToken(token);
    } catch (error) {
      message.textContent = error.message;
      reconnectButton.disabled = false;
    }
  });

  recoverButton.addEventListener("click", async () => {
    if (cliHandoffDone) return;
    const recoveryToken = tokenInput.value.trim();
    if (!recoveryToken) {
      message.textContent = "Enter the one-time recovery token issued by the host.";
      tokenInput.focus();
      return;
    }
    recoverButton.disabled = true;
    message.textContent = "Rotating team session with host recovery token…";
    try {
      const result = await requestRoom({
        action: "recover",
        pin: cliHandoff.room,
        player: cliHandoff.team,
        recoveryToken
      });
      await completeWithToken(result.teamToken);
    } catch (error) {
      message.textContent = error.message;
      recoverButton.disabled = false;
    }
  });

  cancelButton.addEventListener("click", async () => {
    if (cliHandoffDone) return;
    cancelButton.disabled = true;
    try {
      await postCliCallback({ cancelled: true });
      finishHandoff("ARENA CLI login cancelled. You can close this tab.");
    } catch (error) {
      message.textContent = error.message;
      cancelButton.disabled = false;
    }
  });

  panel._showRecovery = errorMessage => {
    recoveryBox.hidden = false;
    message.textContent = errorMessage;
    tokenInput.focus();
  };
  panel._completeWithToken = completeWithToken;
}

setupCliHandoffUI();

form.addEventListener("input", () => {
  if (!cliHandoff) ragtronGuidance.hidden = true;
});

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (cliHandoffDone) return;
  const button = form.querySelector("button");
  const values = Object.fromEntries(new FormData(form));
  button.disabled = true;
  ragtronGuidance.hidden = true;
  message.textContent = "Checking room…";
  try {
    if (cliHandoff?.invalid) {
      message.textContent = cliHandoff.invalid;
      return;
    }
    const pin = cliHandoff ? cliHandoff.room : values.room.trim();
    const player = cliHandoff ? cliHandoff.team : values.player.trim();
    const saved = JSON.parse(sessionStorage.getItem("competition-session") || "null");
    const { room } = await requestRoom({ action: "get", pin });
    if (room.eventId === "ragtron") {
      if (cliHandoff) {
        const panel = document.querySelector("#ragtron-cli-handoff");
        const savedToken = saved?.room === pin && saved.player === player && saved.teamToken ? saved.teamToken : null;
        if (savedToken) {
          message.textContent = "Reconnecting existing browser session…";
          try {
            await requestRoom({ action: "reconnect", pin, player, teamToken: savedToken });
            await panel._completeWithToken(savedToken);
            return;
          } catch (error) {
            panel._showRecovery(`Saved browser session could not reconnect (${error.message}). Paste a valid team token or a host-issued recovery token.`);
            return;
          }
        }
        message.textContent = "Joining room…";
        try {
          const result = await requestRoom({ action: "join", pin, player });
          await panel._completeWithToken(result.teamToken);
          return;
        } catch (error) {
          if (/already joined/i.test(error.message)) {
            panel._showRecovery("This team already exists. Enter your existing team token or a host-issued one-time recovery token.");
            return;
          }
          throw error;
        }
      }
      document.querySelector("#ragtron-login-command").textContent =
        `python arena.py login --server "${window.location.origin}" --room ${room.pin} --team ${player || "YOUR_TEAM"}`;
      document.querySelector("#ragtron-resume-link").hidden = !(saved?.room === room.pin && saved.teamToken);
      const openWsBtn = document.querySelector("#ragtron-open-workspace");
      if (openWsBtn) {
        openWsBtn.onclick = async () => {
          const teamName = (form.elements.player.value || "").trim();
          if (!teamName) {
            message.textContent = "Enter your team name first, then open the Browser Workspace.";
            form.elements.player.focus();
            return;
          }
          openWsBtn.disabled = true;
          try {
            const reuse = saved?.room === room.pin && saved.player === teamName && saved.teamToken;
            const joined = await requestRoom({
              action: reuse ? "reconnect" : "join",
              pin: room.pin,
              player: teamName,
              teamToken: reuse || undefined,
            });
            sessionStorage.setItem("competition-session", JSON.stringify({
              room: room.pin,
              player: teamName,
              teamToken: joined.teamToken || reuse,
            }));
            window.location.assign("/ragtron-workspace.html");
          } catch (err) {
            message.textContent = /already joined/i.test(err.message)
              ? "This team already exists. Open the workspace to reconnect with your token or a host recovery token."
              : err.message;
            openWsBtn.disabled = false;
          }
        };
      }
      ragtronGuidance.hidden = false;
      message.textContent = "Choose the browser workspace (R3/R4) or ARENA CLI (R1/R2).";
      return;
    }
    if (cliHandoff) {
      message.textContent = "That room is not running RAGtron.";
      return;
    }
    if (!player) {
      message.textContent = "Enter a team name to join this room.";
      form.elements.player.focus();
      return;
    }
    message.textContent = "Joining room…";
    const resume = saved?.room === pin && saved.player === player && saved.teamToken;
    const result = await requestRoom({
      action: resume ? "reconnect" : "join",
      pin,
      player,
      teamToken: resume || undefined
    });
    sessionStorage.setItem("competition-session", JSON.stringify({
      room: result.room.pin,
      player,
      teamToken: result.teamToken || resume
    }));
    window.location.assign("/template.html");
  } catch (error) {
    message.textContent = error.message;
  } finally {
    if (!cliHandoffDone) button.disabled = false;
  }
});
