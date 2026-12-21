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

function post(handler, body) {
  const response = {
    statusCode: null,
    body: null,
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; },
  };
  handler({ method: "POST", body }, response);
  return { status: response.statusCode, body: response.body };
}

test("Only the host can unlock Round 4 after publishing Round 3 in the same room", () => {
  const created = post(roomHandler, { action: "create", eventId: "ragtron" });
  assert.equal(created.status, 201);
  const { room, hostToken } = created.body;
  const host = { pin: room.pin, hostToken };
  const unlock = { ...host, action: "unlock", stage: "r4" };
  const team = post(roomHandler, { pin: room.pin, action: "join", player: "Demo-Team" }).body;
  assert.deepEqual(room.event.stages.at(-1), {
    id: "r4", name: "Red vs Blue", durationSeconds: 45 * 60, maxPoints: 20, dependencies: ["r3"],
  });
  assert.deepEqual(room.stageUnlocks.global, ["r1"]);
  assert.match(room.stageUnlockBlocks.r4, /Publish Round 3/);
  assert.equal(post(roomHandler, unlock).status, 409);

  const now = Date.now();
  database.prepare("INSERT INTO competition_round_releases (room_pin, stage_id, closed_at, published_at) VALUES (?, 'r2', ?, ?)")
    .run(room.pin, now, now);
  const round3 = action => post(ragtronHandler, { room: room.pin, hostToken, action });
  assert.equal(round3("r3Start").body.status, "open");
  assert.equal(round3("r3Finish").body.status, "ready");
  assert.equal(post(roomHandler, unlock).status, 409);
  assert.equal(round3("r3Publish").body.status, "published");

  const other = post(roomHandler, { action: "create", eventId: "ragtron" }).body;
  assert.equal(post(roomHandler, { ...unlock, pin: other.room.pin, hostToken: other.hostToken }).status, 409);
  assert.equal(post(roomHandler, { ...unlock, hostToken: team.teamToken }).status, 403);
  const readyRoom = post(roomHandler, { ...host, action: "get" }).body.room;
  assert.equal(readyRoom.stageUnlockBlocks.r4, undefined);
  assert.ok(!readyRoom.stageUnlocks.global.includes("r4"));

  const unlocked = post(roomHandler, unlock);
  assert.equal(unlocked.status, 200);
  assert.ok(unlocked.body.room.stageUnlocks.global.includes("r4"));
  const teamRoom = post(roomHandler, { pin: room.pin, action: "get", player: team.player, teamToken: team.teamToken });
  assert.ok(teamRoom.body.room.stageUnlocks.global.includes("r4"));
});
