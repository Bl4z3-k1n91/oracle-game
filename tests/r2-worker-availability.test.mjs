import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const directory = mkdtempSync(join(tmpdir(), "ragtron-r2-availability-"));
process.env.COMPETITION_DB_PATH = join(directory, "test.sqlite");
const { roomAction } = await import("../core/rooms/service.js");
const { database } = await import("../db/sqlite.js");
const { r2Action } = await import("../events/ragtron/r2/round-two.js");
const { processNextR2Job, setR2GraderReadinessProbeForTests } = await import("../events/ragtron/r2/grader.js");

after(() => { database.close(); rmSync(directory, { recursive: true, force: true }); });

const bugs = Object.fromEntries(["stale-index", "case-filter", "embedding-prefix", "token-truncation", "invalid-overlap", "document-mapping", "embedding-normalization", "poisoned-document"].map(id => [id, true]));

test("worker blocks unavailable grading, exposes it to the host, then resumes the original job", async () => {
  const created = roomAction({ action: "create", eventId: "ragtron" });
  const joined = roomAction({ action: "join", pin: created.room.pin, player: "alpha" });
  const host = { room: created.room.pin, hostToken: created.hostToken };
  database.prepare("INSERT INTO competition_round_releases(room_pin, stage_id, closed_at, published_at) VALUES (?, 'r1', ?, ?)").run(host.room, Date.now(), Date.now());
  r2Action({ action: "r2Start", ...host });
  const id = "22222222-2222-4222-8222-222222222222", now = Date.now();
  database.prepare("INSERT INTO ragtron_r2_artifacts (id, room_pin, player_name, kind, archive_path, archive_sha256, archive_bytes, manifest_sha256, status, created_at, updated_at) VALUES (?, ?, 'alpha', 'final', 'fixture.zip', ?, 1, ?, 'queued', ?, ?)").run(id, host.room, "a".repeat(64), "b".repeat(64), now, now);

  setR2GraderReadinessProbeForTests(() => false);
  assert.deepEqual(await processNextR2Job(), { id, status: "blocked" });
  const blocked = database.prepare("SELECT status, failure_classification FROM ragtron_r2_artifacts WHERE id=?").get(id);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.failure_classification, "organizer-infrastructure");
  assert.equal(r2Action({ action: "r2Finish", ...host }).status, "checking");
  assert.throws(() => r2Action({ action: "r2Publish", ...host }), { status: 409 });

  setR2GraderReadinessProbeForTests(() => true);
  const result = await processNextR2Job(async () => ({ bugs, baselineRecall: .5, submissionRecall: .75 }));
  assert.equal(result.status, "graded");
  const graded = database.prepare("SELECT status, failure_classification FROM ragtron_r2_artifacts WHERE id=?").get(id);
  assert.equal(graded.status, "graded");
  assert.equal(graded.failure_classification, null);
  const events = database.prepare("SELECT event_type FROM game_activity_log WHERE room_pin=? ORDER BY id").all(host.room).map(row => row.event_type);
  assert.ok(events.includes("r2_grading_blocked"));
  assert.ok(events.includes("r2_grading_resumed"));
  setR2GraderReadinessProbeForTests(() => true);
});
