import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const directory = mkdtempSync(join(tmpdir(), "ragtron-r4-unlock-"));
process.env.COMPETITION_DB_PATH = join(directory, "test.sqlite");
const { database } = await import("../db/sqlite.js");
const { default: roomHandler } = await import("../api/room.js");
const { default: ragtronHandler } = await import("../api/ragtron.js");

after(() => {
  database.close();
  rmSync(directory, { recursive: true, force: true });
});

async function post(handler, body) {
  const response = {
    statusCode: null,
    body: null,
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; },
  };
  await handler({ method: "POST", body }, response);
  return { status: response.statusCode, body: response.body };
}

test("Host can close Round 2, publish Round 3, and unlock Round 4 in order", async () => {
  const created = await post(roomHandler, { action: "create", eventId: "ragtron" });
  assert.equal(created.status, 201);
  const { room, hostToken } = created.body;
  const host = { pin: room.pin, hostToken };
  const unlock = { ...host, action: "unlock", stage: "r4" };
  const team = (await post(roomHandler, { pin: room.pin, action: "join", player: "Demo-Team" })).body;
  assert.deepEqual(room.event.stages.at(-1), {
    id: "r4", name: "Red vs Blue", durationSeconds: 45 * 60, maxPoints: 20, dependencies: ["r3"],
  });
  assert.deepEqual(room.stageUnlocks.global, ["r1"]);
  assert.match(room.stageUnlockBlocks.r4, /Publish Round 3/);
  assert.equal((await post(roomHandler, unlock)).status, 409);

  const round = (round, action) => post(ragtronHandler, { room: room.pin, hostToken, round, action });
  assert.equal((await round("r3", "r3Start")).status, 409);
  assert.equal((await post(roomHandler, { ...host, action: "start" })).status, 200);
  assert.equal((await round("r1", "finish")).body.status, "published");
  assert.equal((await round("r2", "finish")).status, 409);
  assert.equal((await post(roomHandler, { ...unlock, stage: "r2" })).status, 200);
  assert.equal((await round("r2", "board")).body.status, "open");
  assert.equal((await round("r2", "finish")).body.status, "published");
  assert.equal((await round("r3", "r3Start")).body.status, "open");
  assert.equal((await round("r3", "r3Finish")).body.status, "ready");
  assert.equal((await post(roomHandler, unlock)).status, 409);
  assert.equal((await round("r3", "r3Publish")).body.status, "published");

  const other = (await post(roomHandler, { action: "create", eventId: "ragtron" })).body;
  assert.equal((await post(roomHandler, { ...unlock, pin: other.room.pin, hostToken: other.hostToken })).status, 409);
  assert.equal((await post(roomHandler, { ...unlock, hostToken: team.teamToken })).status, 403);
  const readyRoom = (await post(roomHandler, { ...host, action: "get" })).body.room;
  assert.equal(readyRoom.stageUnlockBlocks.r4, undefined);
  assert.ok(!readyRoom.stageUnlocks.global.includes("r4"));

  const unlocked = await post(roomHandler, unlock);
  assert.equal(unlocked.status, 200);
  assert.ok(unlocked.body.room.stageUnlocks.global.includes("r4"));
  const teamRoom = await post(roomHandler, { pin: room.pin, action: "get", player: team.player, teamToken: team.teamToken });
  assert.ok(teamRoom.body.room.stageUnlocks.global.includes("r4"));
});
