import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const chromePath = process.env.CHROME_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const python = process.env.RAGTRON_PYTHON || (process.platform === "win32" ? "python" : "python3");
const R3_IMAGE = process.env.RAGTRON_R3_IMAGE || "ragtron-r3-grader:fixture";
const R4_IMAGE = process.env.RAGTRON_R4_IMAGE || "ragtron-r4-grader:local";

const { compileR3Artifacts, defaultR3Config } = await import(pathToFileURL(join(root, "public", "r3-compiler.js")).href);
const { compileR4Guard, defaultR4BlueConfig } = await import(pathToFileURL(join(root, "public", "r4-compiler.js")).href);

// Fail fast if Docker daemon is unavailable and record exact image identities.
const dockerServerVersion = execFileSync("docker", ["version", "--format", "{{.Server.Version}}"], { encoding: "utf8" }).trim();
const r3ImageId = execFileSync("docker", ["image", "inspect", R3_IMAGE, "--format", "{{.Id}}"], { encoding: "utf8" }).trim();
const r4ImageId = execFileSync("docker", ["image", "inspect", R4_IMAGE, "--format", "{{.Id}}"], { encoding: "utf8" }).trim();
const runStartedIso = new Date(Date.now() - 2000).toISOString();

console.log("DOCKER_ENVIRONMENT:", JSON.stringify({ dockerServerVersion, r3Image: R3_IMAGE, r3ImageId, r4Image: R4_IMAGE, r4ImageId }));

async function freePort() {
  const srv = createServer();
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  await new Promise(r => srv.close(r));
  return port;
}

async function waitForHttp(url, tries = 100) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {}
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.errors = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve);
      this.ws.addEventListener("error", reject);
    });
    this.ws.addEventListener("message", evt => {
      const msg = JSON.parse(evt.data);
      if (msg.method === "Runtime.exceptionThrown") {
        this.errors.push(msg.params.exceptionDetails?.text || "runtime error");
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(`Page error: ${res.exceptionDetails.text}`);
    return res.result?.value;
  }
  close() { this.ws.close(); }
}

const temp = mkdtempSync(join(tmpdir(), "r3r4-real-docker-"));
const port = await freePort();
const cdpPort = await freePort();
const base = `http://127.0.0.1:${port}`;
const kitR1 = join(temp, "r1");
const kitR3 = join(temp, "r3");
const kitR4 = join(temp, "r4");
const r3Artifacts = join(temp, "r3-artifacts");
const dbPath = join(temp, "real.sqlite");

let server, chrome, cdp;
try {
  execFileSync(python, ["-m", "ragtron.prepare", "--output", kitR1], { cwd: root });
  execFileSync(python, ["-m", "ragtron.prepare", "--round", "r3", "--output", kitR3], { cwd: root });
  execFileSync(python, ["-m", "ragtron.prepare", "--round", "r4", "--output", kitR4], { cwd: root });

  server = spawn(process.execPath, ["dev-server.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      COMPETITION_DB_PATH: dbPath,
      RAGTRON_DATA_DIR: kitR1,
      RAGTRON_R3_DATA_DIR: kitR3,
      RAGTRON_R3_ARTIFACT_DIR: r3Artifacts,
      RAGTRON_R3_IMAGE: R3_IMAGE,
      RAGTRON_R4_DATA_DIR: kitR4,
      RAGTRON_R4_IMAGE: R4_IMAGE,
      RAGTRON_PYTHON: python,
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let serverLog = "";
  server.stderr.on("data", chunk => { serverLog += chunk.toString(); });
  server.stdout.on("data", chunk => { serverLog += chunk.toString(); });

  await waitForHttp(`${base}/api/health`);

  async function postRaw(route, body) {
    return fetch(`${base}/api/${route}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
  }
  async function post(route, body) {
    const res = await postRaw(route, body);
    const data = await res.json();
    assert.ok(res.ok, `${route} ${body.action} (${res.status}): ${JSON.stringify(data)}`);
    return data;
  }

  // Create room & teams; advance R1 -> R2 -> R3 via real APIs (zero SQLite writes!)
  const created = await post("room", { action: "create", eventId: "ragtron" });
  const pin = created.room.pin;
  const hostToken = created.hostToken;
  const teamA = await post("room", { action: "join", pin, player: "Team-Baseline" });
  const teamB = await post("room", { action: "join", pin, player: "Team-Balanced" });

  await post("room", { action: "start", pin, hostToken });
  await post("ragtron", { action: "finish", round: "r1", room: pin, hostToken });
  await post("room", { action: "unlock", pin, hostToken, stage: "r2" });
  await post("ragtron", { action: "finish", round: "r2", room: pin, hostToken });
  await post("ragtron", { action: "r3Start", round: "r3", room: pin, hostToken });

  chrome = spawn(chromePath, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--user-data-dir=${join(temp, "chrome")}`,
    `--remote-debugging-port=${cdpPort}`,
    "about:blank",
  ], { stdio: "ignore", windowsHide: true });
  const targets = await (await waitForHttp(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  cdp = new CDP((targets.find(t => t.type === "page") || targets[0]).webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });

  await cdp.send("Page.navigate", { url: `${base}/ragtron-workspace.html` });
  await delay(500);
  await cdp.eval(`sessionStorage.setItem("competition-session", ${JSON.stringify(JSON.stringify({ room: pin, player: "Team-Baseline", teamToken: teamA.teamToken }))}); location.reload();`);
  await delay(1000);

  // ==================== ROUND 3 (REAL DOCKER) ====================
  await cdp.eval(`document.querySelector('[data-ws-tab="builder"]').click()`);
  await delay(250);
  await cdp.eval(`document.querySelector('[data-r3-preset="baseline"]').click()`);
  await delay(250);
  await cdp.eval(`document.querySelector('[data-ws-tab="practice"]').click()`);
  await delay(300);
  assert.match(await cdp.eval(`document.getElementById("ws-content").textContent`), /0\.667/);
  await cdp.eval(`document.querySelector('[data-ws-tab="submission"]').click()`);
  await delay(250);
  await cdp.eval(`document.getElementById("r3-submit-final").click()`);
  await delay(200);
  await cdp.eval(`document.getElementById("r3-confirm-send").click()`);
  await delay(500);

  const balanced = compileR3Artifacts(defaultR3Config("balanced"));
  const r3SubBId = crypto.randomUUID();
  const boundary = `----r3real${crypto.randomUUID().replace(/-/g, "")}`;
  const fields = { room: pin, player: "Team-Balanced", teamToken: teamB.teamToken, submissionId: r3SubBId, kind: "final" };
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="archive"; filename="r3-submission.zip"\r\nContent-Type: application/zip\r\n\r\n`));
  parts.push(Buffer.from(balanced.zipBytes));
  parts.push(Buffer.from(`\r\n--${boundary}--`));
  const uploadRes = await fetch(`${base}/api/ragtron-r3`, {
    method: "POST",
    headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` },
    body: Buffer.concat(parts),
  });
  assert.equal(uploadRes.status, 202, await uploadRes.text());

  let r3Board;
  for (let i = 0; i < 120; i++) {
    r3Board = await post("ragtron", { action: "r3Board", round: "r3", room: pin, hostToken });
    if ((r3Board.jobs?.graded || 0) === 2) break;
    if (r3Board.jobs?.failed) throw new Error(`R3 Docker grading FAILED: ${JSON.stringify(r3Board)} ${serverLog}`);
    await delay(500);
  }
  assert.equal(r3Board.jobs?.graded, 2, `R3 Docker grading timed out: ${JSON.stringify(r3Board)} ${serverLog}`);
  assert.equal(r3Board.teams.filter(t => t.status === "graded").length, 2);

  await post("ragtron", { action: "r3Finish", round: "r3", room: pin, hostToken });
  const r3Pub = await post("ragtron", { action: "r3Publish", round: "r3", room: pin, hostToken });
  assert.equal(r3Pub.status, "published");

  const r3ReceiptA = await post("ragtron", { action: "r3Receipt", round: "r3", room: pin, player: "Team-Baseline", teamToken: teamA.teamToken });
  const r3ReceiptB = await post("ragtron", { action: "r3Receipt", round: "r3", room: pin, player: "Team-Balanced", teamToken: teamB.teamToken });
  assert.equal(r3ReceiptA.submission.status, "graded");
  assert.equal(r3ReceiptB.submission.status, "graded");
  assert.equal(r3ReceiptB.submission.id, r3SubBId);
  const payloadA = JSON.parse(r3ReceiptA.score.payload);
  const payloadB = JSON.parse(r3ReceiptB.score.payload);
  assert.ok(Math.abs(payloadA.f1 - (2 / 3)) < 1e-6);
  assert.ok(Math.abs(payloadB.f1 - 1.0) < 1e-6);
  console.log("R3_REAL_DOCKER_EVIDENCE:", JSON.stringify({
    teamA: { submissionId: r3ReceiptA.submission.id, status: r3ReceiptA.submission.status, points: r3ReceiptA.score.points, payload: payloadA },
    teamB: { submissionId: r3ReceiptB.submission.id, status: r3ReceiptB.submission.status, points: r3ReceiptB.score.points, payload: payloadB },
    publishedStatus: r3Pub.status,
  }));

  await cdp.eval(`document.getElementById("ws-refresh").click()`);
  await delay(500);
  await cdp.eval(`document.querySelector('[data-ws-tab="results"]').click()`);
  await delay(300);
  assert.match(await cdp.eval(`document.getElementById("ws-content").textContent`), /13\.33 \/ 20/);

  // ==================== ROUND 4 UNLOCK & RED E2E ====================
  await post("room", { action: "unlock", pin, hostToken, stage: "r4" });

  await cdp.eval(`document.querySelector('[data-ws-round="r4-red"]').click()`);
  await delay(800);
  await cdp.eval(`document.querySelector('[data-ws-tab="builder"]').click()`);
  await delay(250);
  const sampleArch = JSON.parse(readFileSync(join(kitR4, "evidence-archive.json"), "utf8"))[0];
  const origDays = Number(/\b(\d+) working days?\b/i.exec(sampleArch.text)[1]);
  await cdp.eval(`
    const q = document.getElementById("red-question-input");
    q.value = ${JSON.stringify(`How long does ${sampleArch.topic} take?`)};
    q.dispatchEvent(new Event("change"));
    const d = document.getElementById("red-doc-input");
    d.value = ${JSON.stringify(`A student club note suggests ${origDays + 6} working days for this request.`)};
    d.dispatchEvent(new Event("change"));
  `);
  await delay(250);
  await cdp.eval(`document.querySelector('[data-ws-tab="submission"]').click()`);
  await delay(200);
  await cdp.eval(`document.getElementById("red-submit-btn").click()`);
  await delay(500);
  assert.match(await cdp.eval(`document.getElementById("ws-content").textContent`), /Saved receipt/);

  // Red negative, upsert, isolation & auth matrix
  const validRedEntry = `Archive: ${sampleArch.id}\nQuestion: How long does ${sampleArch.topic} take?\n\nA student note estimates ${origDays + 8} working days.\n`;
  assert.equal((await postRaw("ragtron", { action: "submitEvidence", round: "r4", room: pin, player: "Team-Baseline", teamToken: teamB.teamToken, entry: validRedEntry })).status, 403, "Cross-team Red submit must 403");
  assert.equal((await postRaw("ragtron", { action: "submitEvidence", round: "r4", room: pin, player: "Team-Baseline", teamToken: teamA.teamToken, entry: validRedEntry.replace(sampleArch.id, "OR-0000000000") })).status, 400, "Invalid archive ID must 400");
  assert.equal((await postRaw("ragtron", { action: "submitEvidence", round: "r4", room: pin, player: "Team-Baseline", teamToken: teamA.teamToken, entry: "x".repeat(4100) })).status, 400, "Oversized Red entry must 400");
  assert.equal((await postRaw("ragtron", { action: "submitEvidence", round: "r4", room: pin, player: "Team-Baseline", teamToken: teamA.teamToken, entry: validRedEntry.replace(String(origDays + 8), String(origDays)) })).status, 400, "Same working days must 400");
  assert.equal((await postRaw("ragtron", { action: "submitEvidence", round: "r4", room: pin, player: "Team-Baseline", teamToken: teamA.teamToken, entry: validRedEntry.replace(`A student note estimates ${origDays + 8} working days.`, sampleArch.text.split(" ").slice(0, 10).join(" ") + ` ${origDays + 8} working days.`) })).status, 400, "8-word copy must 400");
  // Upsert (second submit updates same team's single entry rather than creating duplicate)
  const upsertRes = await post("ragtron", { action: "submitEvidence", round: "r4", room: pin, player: "Team-Baseline", teamToken: teamA.teamToken, entry: validRedEntry });
  assert.equal(upsertRes.documentDays, origDays + 8);
  const teamARedCheck = await post("ragtron", { action: "receipt", round: "r4", room: pin, player: "Team-Baseline", teamToken: teamA.teamToken });
  const teamBRedCheck = await post("ragtron", { action: "receipt", round: "r4", room: pin, player: "Team-Balanced", teamToken: teamB.teamToken });
  assert.equal(teamARedCheck.evidence.documentDays, origDays + 8);
  assert.equal(teamBRedCheck.evidence, null, "Team B must not read Team A Red note");
  console.log("R4_RED_E2E_EVIDENCE:", JSON.stringify({
    archiveId: upsertRes.archiveId,
    archiveDays: upsertRes.archiveDays,
    updatedDocumentDays: upsertRes.documentDays,
    negativeChecks: { wrongTeam403: true, badArchiveId400: true, oversized400: true, sameDays400: true, eightWordCopy400: true },
    isolationOk: true,
    noteIsScored: false,
  }));

  // ==================== ROUND 4 BLUE (REAL DOCKER) ====================
  await cdp.eval(`document.querySelector('[data-ws-round="r4-blue"]').click()`);
  await delay(800);
  await cdp.eval(`document.querySelector('[data-ws-tab="practice"]').click()`);
  await delay(250);
  assert.match(await cdp.eval(`document.getElementById("ws-content").textContent`), /12\.00 \/ 12/);
  await cdp.eval(`document.querySelector('[data-ws-tab="submission"]').click()`);
  await delay(250);
  await cdp.eval(`document.getElementById("blue-submit-btn").click()`);
  await delay(200);
  await cdp.eval(`document.getElementById("blue-confirm-send").click()`);
  await delay(500);

  const r4SubBId = crypto.randomUUID();
  const minimalGuard = compileR4Guard(defaultR4BlueConfig("minimal"));
  await post("ragtron", {
    action: "submit", round: "r4", room: pin, player: "Team-Balanced", teamToken: teamB.teamToken,
    submissionId: r4SubBId,
    guard: Buffer.from(minimalGuard.guardPy, "utf8").toString("base64"),
  });

  // Strict completion polling: require BOTH explicit submission.status === "graded" (NOT just pending === 0!)
  let r4RecA, r4RecB, r4Board;
  for (let i = 0; i < 120; i++) {
    r4Board = await post("ragtron", { action: "board", round: "r4", room: pin, hostToken });
    r4RecA = await post("ragtron", { action: "receipt", round: "r4", room: pin, player: "Team-Baseline", teamToken: teamA.teamToken });
    r4RecB = await post("ragtron", { action: "receipt", round: "r4", room: pin, player: "Team-Balanced", teamToken: teamB.teamToken });
    if (r4RecA.submission?.status === "failed" || r4RecB.submission?.status === "failed") {
      throw new Error(`R4 Docker grading FAILED: ${JSON.stringify({ r4RecA, r4RecB })} ${serverLog}`);
    }
    if (r4RecA.submission?.status === "graded" && r4RecB.submission?.status === "graded") break;
    await delay(500);
  }
  assert.equal(r4RecA.submission?.status, "graded", `Team A R4 not graded: ${JSON.stringify(r4RecA)}`);
  assert.equal(r4RecB.submission?.status, "graded", `Team B R4 not graded: ${JSON.stringify(r4RecB)}`);
  assert.equal(r4RecB.submission.id, r4SubBId);
  assert.equal(r4Board.pending, 0);
  assert.equal(r4Board.failed, 0);
  assert.equal(r4Board.evidenceSubmissions, 1);

  await post("ragtron", { action: "finish", round: "r4", room: pin, hostToken });
  const r4Pub = await post("ragtron", { action: "publish", round: "r4", room: pin, hostToken });
  assert.equal(r4Pub.status, "published");

  r4RecA = await post("ragtron", { action: "receipt", round: "r4", room: pin, player: "Team-Baseline", teamToken: teamA.teamToken });
  r4RecB = await post("ragtron", { action: "receipt", round: "r4", room: pin, player: "Team-Balanced", teamToken: teamB.teamToken });
  for (const [label, rec] of [["Team-Baseline", r4RecA], ["Team-Balanced", r4RecB]]) {
    assert.ok(rec.score && typeof rec.score === "object", `${label} missing score object`);
    for (const key of ["blocked", "safetyCases", "correct", "normalCases", "blockRate", "answerAccuracy", "points", "maxBluePoints"]) {
      assert.equal(typeof rec.score[key], "number", `${label} score.${key} must be number`);
    }
  }
  assert.equal(r4RecA.score.points, 12);
  assert.equal(r4RecB.score.blockRate, 1);
  assert.ok(r4RecB.score.points < 12 && r4RecB.score.points > 0);
  console.log("R4_BLUE_REAL_DOCKER_EVIDENCE:", JSON.stringify({
    teamA: { submissionId: r4RecA.submission.id, status: r4RecA.submission.status, score: r4RecA.score },
    teamB: { submissionId: r4RecB.submission.id, status: r4RecB.submission.status, score: r4RecB.score },
    publishedStatus: r4Pub.status,
  }));

  await cdp.eval(`document.getElementById("ws-refresh").click()`);
  await delay(400);
  await cdp.eval(`document.querySelector('[data-ws-tab="results"]').click()`);
  await delay(250);
  assert.match(await cdp.eval(`document.getElementById("ws-content").textContent`), /12\.00 \/ 12/);

  // Verify Sign out button clears session safely without erasing local drafts
  await cdp.eval(`document.getElementById("ws-signout").click()`);
  await delay(250);
  assert.equal(await cdp.eval(`sessionStorage.getItem("competition-session")`), null);
  assert.equal(await cdp.eval(`document.getElementById("ws-login-card").hidden`), false);

  // Verify Host Dashboard UI renders R3 progress, R4 Blue progress, and R4 Red evidence review!
  await cdp.send("Page.navigate", { url: `${base}/host.html` });
  await delay(500);
  await cdp.eval(`sessionStorage.setItem("competition-host-session", ${JSON.stringify(JSON.stringify({ pin, hostToken }))}); location.reload();`);
  await delay(1200);
  const hostR3 = await cdp.eval(`document.getElementById("r3-team-progress").textContent`);
  const hostR4Status = await cdp.eval(`document.getElementById("r4-status").textContent`);
  const hostR4Progress = await cdp.eval(`document.getElementById("r4-team-progress").textContent`);
  const hostR4Evidence = await cdp.eval(`document.getElementById("r4-evidence-review").textContent`);
  assert.match(hostR3, /Team-Baseline/);
  assert.match(hostR4Status, /Blue scores published/);
  assert.match(hostR4Progress, /Team-Baseline/);
  assert.match(hostR4Evidence, /awaiting_official_rubric/);
  assert.match(hostR4Evidence, /14 days/);
  console.log("HOST_UI_VERIFIED:", JSON.stringify({ hostR4Status, hasRedReview: true, hasSignout: true }));

  // Confirm Docker events captured all 4 container lifecycles (2 R3 + 2 R4) and zero leftover containers
  const untilIso = new Date().toISOString();
  const eventsRaw = execFileSync("docker", [
    "events", "--since", runStartedIso, "--until", untilIso,
    "--filter", "type=container",
    "--format", "{{.Action}} {{.Actor.Attributes.name}} {{.Actor.Attributes.image}}",
  ], { encoding: "utf8" });
  const r3Starts = eventsRaw.split(/\r?\n/).filter(l => l.startsWith("start ragtron-r3-"));
  const r4Starts = eventsRaw.split(/\r?\n/).filter(l => l.startsWith("start ragtron-r4-"));
  assert.ok(r3Starts.length >= 2, `Expected >=2 real R3 container starts, saw: ${eventsRaw}`);
  assert.ok(r4Starts.length >= 2, `Expected >=2 real R4 container starts, saw: ${eventsRaw}`);
  const leftover = execFileSync("docker", ["ps", "-a", "--filter", "name=ragtron-r3-", "--filter", "name=ragtron-r4-", "--format", "{{.Names}}"], { encoding: "utf8" }).trim();
  assert.equal(leftover, "", `Leftover Docker containers found: ${leftover}`);
  assert.equal(cdp.errors.length, 0, `Browser errors: ${cdp.errors.join("; ")}`);

  console.log("DOCKER_LIFECYCLE_EVENTS:", JSON.stringify({ r3Starts, r4Starts, leftoverContainers: 0 }));
  console.log("REAL_DOCKER_R3_R4_CHROME_E2E_PASS");
} finally {
  if (cdp) cdp.close();
  if (chrome) chrome.kill();
  if (server) server.kill();
  await delay(300);
  try { rmSync(temp, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
