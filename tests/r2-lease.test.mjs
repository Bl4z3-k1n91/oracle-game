import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const directory = mkdtempSync(join(tmpdir(), "ragtron-r2-lease-"));
process.env.COMPETITION_DB_PATH = join(directory, "test.sqlite");

const { roomAction } = await import("../core/rooms/service.js");
const { database } = await import("../db/sqlite.js");
const { claimNextR2Job, completeR2Job } = await import("../events/ragtron/r2/grader.js");

after(() => { database.close(); rmSync(directory, { recursive: true, force: true }); });

const bugs = Object.fromEntries(["stale-index", "case-filter", "embedding-prefix", "token-truncation", "invalid-overlap", "document-mapping", "embedding-normalization", "poisoned-document"].map(id => [id, true]));

function queuedArtifact(id) {
  const room = roomAction({ action: "create", eventId: "ragtron" }).room;
  roomAction({ action: "join", pin: room.pin, player: "alpha" });
  const now = Date.now();
  database.prepare("INSERT INTO ragtron_r2_artifacts (id, room_pin, player_name, kind, archive_path, archive_sha256, archive_bytes, manifest_sha256, status, created_at, updated_at) VALUES (?, ?, 'alpha', 'check', 'fixture.zip', ?, 1, ?, 'queued', ?, ?)").run(id, room.pin, "a".repeat(64), "b".repeat(64), now, now);
  return room.pin;
}

test("Round 2 lease claims fence concurrent and stale workers", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  queuedArtifact(id);
  const first = claimNextR2Job(1_000);
  assert.ok(first?.leaseToken);
  assert.equal(claimNextR2Job(1_001), null);
  database.prepare("UPDATE ragtron_r2_artifacts SET lease_expires_at=? WHERE id=?").run(1_001, id);
  const replacement = claimNextR2Job(1_002);
  assert.ok(replacement?.leaseToken);
  assert.notEqual(replacement.leaseToken, first.leaseToken);
  assert.equal(database.prepare("SELECT attempt_count FROM ragtron_r2_artifacts WHERE id=?").get(id).attempt_count, 2);
  assert.equal(completeR2Job(first, "graded", { stale: true }, 1_003), false);
  assert.equal(completeR2Job(replacement, "graded", { bugs, baselineRecall: .5, submissionRecall: .75 }, 1_003), true);
  const row = database.prepare("SELECT status, lease_token, lease_expires_at FROM ragtron_r2_artifacts WHERE id=?").get(id);
  assert.equal(row.status, "graded");
  assert.equal(row.lease_token, null);
  assert.equal(row.lease_expires_at, null);
});
