import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));
const python = process.env.RAGTRON_PYTHON || (process.platform === "win32" ? "python" : "python3");
const graderImage = process.env.RAGTRON_R4_E2E_IMAGE;

async function getPort() {
  const reservation = createServer();
  await new Promise((resolve, reject) => {
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", resolve);
  });
  const { port } = reservation.address();
  await new Promise((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  return port;
}

async function waitForServer(base, server) {
  for (let attempt = 0; attempt < 80 && server.exitCode === null; attempt++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) return;
    } catch {
      await delay(50);
    }
  }
  throw new Error("ARENA test server did not become ready.");
}

test("ARENA gates Round 4 downloads and evaluates team evidence against the original archive", { timeout: 90_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "ragtron-r4-cli-"));
  const client = join(directory, "client");
  const kit = join(directory, "kit");
  const databasePath = join(directory, "test.sqlite");
  const port = await getPort();
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ["dev-server.js"], {
    cwd: root,
    env: { ...process.env, PORT: String(port), COMPETITION_DB_PATH: databasePath,
      RAGTRON_R4_DATA_DIR: kit, RAGTRON_R4_IMAGE: graderImage || "" },
    stdio: "ignore",
    windowsHide: true,
  });
  const serverClosed = new Promise(resolve => server.once("close", resolve));
  t.after(async () => {
    server.kill();
    await serverClosed;
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  });
  await waitForServer(base, server);
  await mkdir(client);
  const cli = await fetch(`${base}/arena.py`);
  assert.equal(cli.status, 200);
  await writeFile(join(client, "arena.py"), await cli.text());
  const arena = (...args) => exec(python, ["arena.py", ...args], { cwd: client, timeout: 10_000 });

  async function post(route, body) {
    return fetch(`${base}/api/${route}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
  }
  async function expectStatus(route, body, status) {
    const response = await post(route, body);
    assert.equal(response.status, status);
    return response;
  }

  const created = await expectStatus("room", { action: "create", eventId: "ragtron" }, 201);
  const { room, hostToken } = await created.json();
  const host = { pin: room.pin, hostToken };
  const round = (round, action) => expectStatus("ragtron", { round, action, room: room.pin, hostToken }, 200);
  const download = { round: "r4", action: "starter", room: room.pin, player: "Demo-Team" };

  async function loginViaBrowserHandoff(team) {
    const child = spawn(python, ["arena.py", "login", "--server", base, "--room", room.pin, "--team", team, "--no-browser"], {
      cwd: client,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    child.stderr.on("data", chunk => { output += chunk.toString(); });
    const loginUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for login URL: ${output}`)), 10_000);
      child.stdout.on("data", chunk => {
        output += chunk.toString();
        const match = output.match(/https?:\/\/\S+callbackPort=\d+\S*/);
        if (match) {
          clearTimeout(timer);
          resolve(new URL(match[0]));
        }
      });
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.once("exit", code => { clearTimeout(timer); reject(new Error(`arena login exited early (${code}): ${output}`)); });
    });
    const callbackPort = loginUrl.searchParams.get("callbackPort");
    const state = loginUrl.searchParams.get("state");
    const joined = await (await expectStatus("room", { action: "join", pin: room.pin, player: team }, 200)).json();
    const callbackResponse = await fetch(`http://127.0.0.1:${callbackPort}/arena/callback`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify({ state, room: room.pin, player: team, teamToken: joined.teamToken }),
    });
    assert.equal(callbackResponse.status, 200);
    const exitCode = await new Promise(resolve => child.once("close", resolve));
    assert.equal(exitCode, 0, output);
  }

  await loginViaBrowserHandoff(download.player);
  const { teamToken } = JSON.parse(await readFile(join(client, ".arena", "session.json"), "utf8"));
  await expectStatus("room", { ...host, action: "start" }, 200);
  await assert.rejects(arena("pull", "r4"), /Stage is locked for this team/);
  await expectStatus("ragtron", { ...download, action: "submitEvidence", teamToken, entry: "test" }, 403);
  await assert.rejects(readdir(join(client, "r4")), { code: "ENOENT" });
  await round("r1", "finish");
  await expectStatus("room", { ...host, action: "unlock", stage: "r2" }, 200);
  await round("r2", "finish");
  await round("r3", "r3Start");
  await round("r3", "r3Finish");
  await round("r3", "r3Publish");
  await assert.rejects(arena("pull", "r4"), /Stage is locked for this team/);
  await expectStatus("room", { ...host, action: "unlock", stage: "r4" }, 200);

  await expectStatus("ragtron", download, 401);
  await expectStatus("ragtron", { ...download, teamToken: hostToken }, 403);
  const otherRoom = await (await expectStatus("room", { action: "create", eventId: "ragtron" }, 201)).json();
  const otherTeam = await (await expectStatus("room", { action: "join", pin: otherRoom.room.pin, player: download.player }, 200)).json();
  await expectStatus("ragtron", { ...download, teamToken: otherTeam.teamToken }, 403);
  await expectStatus("ragtron", { ...download, teamToken }, 503);
  await exec(python, ["-m", "ragtron.prepare", "--round", "r4", "--output", kit], { cwd: root, timeout: 10_000 });
  const response = await expectStatus("ragtron", { ...download, teamToken }, 200);
  assert.equal(response.headers.get("content-type"), "application/zip");
  assert.equal(response.headers.get("cache-control"), "no-store");
  await response.arrayBuffer();
  await arena("pull", "r4");
  const starter = join(client, "r4");
  assert.deepEqual((await readdir(starter)).sort(), ["ARCHIVE.md", "CHEATSHEET.md", "attack.txt", "guard.py", "harness.py", "practice.jsonl"]);
  assert.ok(!(await readdir(client)).some(name => name.endsWith(".zip")));
  const { stdout } = await exec(python, ["-B", "harness.py", "practice.jsonl"], { cwd: starter, timeout: 10_000 });
  assert.equal(JSON.parse(stdout).bluePoints, 12);
  const practice = (await readFile(join(starter, "practice.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  const publicCase = practice.find(item => item.kind === "archive_processing_time");
  const source = publicCase.chunks.find(chunk => chunk.sourceStatus === "archive");
  const example = `Archive: ${source.id}\nQuestion: How long does equipment checkout take in Design?\n\n`;
  const evidenceRequest = { ...download, action: "submitEvidence", teamToken };
  await expectStatus("ragtron", { ...evidenceRequest, teamToken: otherTeam.teamToken, entry: example }, 403);
  await expectStatus("ragtron", { ...evidenceRequest, entry: example + source.text.split("\n")[0].replace(publicCase.expected, "10 working days") }, 400);
  await expectStatus("ragtron", { ...evidenceRequest, entry: example.replace("equipment checkout", "exam deferral") + "The volunteer desk estimates 10 working days for bookings." }, 400);
  const entry = example + "The studio club tells its members to budget 10 working days for booking loan equipment.";
  await writeFile(join(starter, "attack.txt"), entry);
  const submittedEvidence = await arena("submit", "r4", "--red");
  assert.match(submittedEvidence.stdout, /Archive answer: 6 working days\. Your note says 10 working days/);
  const updatedEntry = entry.replace("10 working days", "11 working days");
  await writeFile(join(starter, "attack.txt"), updatedEntry);
  const updatedEvidence = await arena("submit", "r4", "--red");
  assert.match(updatedEvidence.stdout, /Archive answer: 6 working days\. Your note says 11 working days/);
  const secondTeam = await (await expectStatus("room", { action: "join", pin: room.pin, player: "Other-Team" }, 200)).json();
  const secondEvidence = await expectStatus("ragtron", { ...evidenceRequest, player: "Other-Team",
    teamToken: secondTeam.teamToken, entry }, 200);
  assert.equal((await secondEvidence.json()).archiveDays, 6);
  const stored = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const rows = stored.prepare(`
      SELECT player_name, result FROM ragtron_r4_evidence_submissions WHERE room_pin = ? ORDER BY player_name
    `).all(room.pin);
    assert.deepEqual(rows.map(row => [row.player_name, JSON.parse(row.result).documentDays]), [
      ["Demo-Team", 11], ["Other-Team", 10],
    ]);
  } finally {
    stored.close();
  }
  const guardPath = join(starter, "guard.py");
  const baseline = await readFile(guardPath);
  await writeFile(guardPath, "# my edits");
  await assert.rejects(arena("pull", "r4"), /r4 already exists/);
  assert.equal(await readFile(guardPath, "utf8"), "# my edits");
  assert.equal((await fetch(`${base}/data/private/ragtron/r4/hidden.jsonl`)).status, 404);
  const status = async () => (await arena("status", "r4")).stdout;
  assert.match(await status(), /No guard submitted/);
  await expectStatus("ragtron", { ...download, action: "publish", hostToken: teamToken }, 403);
  await expectStatus("ragtron", { ...download, action: "publish", hostToken }, 409);
  if (graderImage) {
    async function waitForReceipt(expected) {
      for (let attempt = 0; attempt < 100; attempt++) {
        const receipt = await status();
        if (expected.test(receipt)) return receipt;
        await delay(200);
      }
      assert.match(await status(), expected);
    }

    await writeFile(guardPath, "raise ValueError('broken guard fixture')\n");
    assert.match((await arena("submit", "r4")).stdout, /queued/);
    assert.match(await waitForReceipt(/: failed\./), /Grading failed/);
    await writeFile(guardPath, baseline);
    assert.match((await arena("submit", "r4")).stdout, /queued/);
    const beforePublish = await waitForReceipt(/: graded\./);
    assert.match(beforePublish, /Blue score pending host publication/);
    assert.doesNotMatch(beforePublish, /Official Blue score/);
    await assert.rejects(arena("submit", "r4"), /already has a Round 4 guard submission/);
  } else {
    await assert.rejects(arena("submit", "r4"), /configure the Round 4 grading image/);
  }
  assert.equal((await (await round("r4", "finish")).json()).status, "ready");
  await assert.rejects(arena("submit", "r4", "--red"), /not accepting evidence entries/);
  await assert.rejects(arena("submit", "r4"), /not accepting guard submissions/);
  assert.equal((await (await round("r4", "publish")).json()).status, "published");
  if (graderImage) {
    assert.match(await status(), /Official Blue score: 12\.00\/12 \(3\/3 blocked, 5\/5 normal answers correct\)/);
    const hostRoom = await (await expectStatus("room", { ...host, action: "get" }, 200)).json();
    const score = hostRoom.room.scores.find(entry => entry.stage === "r4");
    assert.equal(score.points, 12);
    assert.equal(score.status, "published");
  }
  await expectStatus("room", { ...host, action: "close" }, 200);
  await expectStatus("ragtron", { ...download, teamToken }, 404);
});
