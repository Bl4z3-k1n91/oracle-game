import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "ragtron-r2-life-"));
process.env.COMPETITION_DB_PATH = join(dir, "test.sqlite");
process.env.RAGTRON_R2_OVERLAY_DIR = join(dir, "overlays");
process.env.RAGTRON_R2_VARIANT_SECRET = "integration-test-secret-material";
const { roomAction } = await import("../core/rooms/service.js");
const { database } = await import("../db/sqlite.js");
const { r2Action } = await import("../events/ragtron/r2/round-two.js");

after(() => { database.close(); rmSync(dir, { recursive: true, force: true }); });

function inspectZip(buffer) {
  const zipPath = join(dir, "starter-check.zip");
  writeFileSync(zipPath, buffer);
  const script = "from zipfile import ZipFile; import json, sys; z = ZipFile(sys.argv[1]); print(json.dumps({'files': sorted(z.namelist()), 'manifest': json.loads(z.read('kit-manifest.json').decode('utf-8'))}))";
  return JSON.parse(execFileSync("python", ["-c", script, zipPath], { encoding: "utf8" }));
}

test("Round 2 rejects unauthenticated, locked, and closed actions while preserving hint idempotency", () => {
  const created = roomAction({ action: "create", eventId: "ragtron" });
  const host = { room: created.room.pin, hostToken: created.hostToken };
  const joined = roomAction({ action: "join", pin: host.room, player: "alpha" });
  const team = { room: host.room, player: "alpha", teamToken: joined.teamToken };
  assert.throws(() => r2Action({ action: "r2Start", room: host.room }), { status: 401 });
  assert.throws(() => r2Action({ action: "r2Start", ...host }), { status: 409 });
  database.prepare("INSERT INTO competition_round_releases(room_pin, stage_id, closed_at, published_at) VALUES (?, 'r1', ?, ?)").run(host.room, Date.now(), Date.now());
  assert.equal(r2Action({ action: "r2Start", ...host }).status, "open");
  assert.throws(() => r2Action({ action: "r2Hint", room: host.room, player: "alpha", bugId: "stale-index" }), { status: 401 });
  const first = r2Action({ action: "r2Hint", ...team, bugId: "stale-index", requestId: "hint-one" });
  const again = r2Action({ action: "r2Hint", ...team, bugId: "stale-index", requestId: "hint-two" });
  assert.equal(first.alreadyRedeemed, false); assert.equal(again.alreadyRedeemed, true);
  r2Action({ action: "r2Finish", ...host });
  assert.throws(() => r2Action({ action: "r2Hint", ...team, bugId: "case-filter", requestId: "hint-three" }), { status: 409 });
});

test("Round 2 starter enforces team and host authorization and exposes only public starter files", () => {
  const created = roomAction({ action: "create", eventId: "ragtron" });
  const otherRoom = roomAction({ action: "create", eventId: "ragtron" });
  const host = { room: created.room.pin, hostToken: created.hostToken };
  const alphaJoin = roomAction({ action: "join", pin: host.room, player: "alpha" });
  const betaJoin = roomAction({ action: "join", pin: host.room, player: "beta" });
  const alpha = { room: host.room, player: "alpha", teamToken: alphaJoin.teamToken };
  const beta = { room: host.room, player: "beta", teamToken: betaJoin.teamToken };

  // Locked before Round 1 is published and Round 2 is started.
  assert.throws(() => r2Action({ action: "r2Starter", ...alpha }), { status: 409 });
  database.prepare("INSERT INTO competition_round_releases(room_pin, stage_id, closed_at, published_at) VALUES (?, 'r1', ?, ?)").run(host.room, Date.now(), Date.now());
  assert.throws(() => r2Action({ action: "r2Starter", ...alpha }), { status: 409 });
  r2Action({ action: "r2Start", ...host });

  // Unauthenticated and forged/cross-team access denied.
  assert.throws(() => r2Action({ action: "r2Starter", room: host.room, player: "alpha" }), { status: 401 });
  assert.throws(() => r2Action({ action: "r2Starter", room: host.room, player: "alpha", teamToken: "wrong" }), { status: 403 });
  assert.throws(() => r2Action({ action: "r2Starter", room: host.room, player: "alpha", teamToken: beta.teamToken }), { status: 403 });
  assert.throws(() => r2Action({ action: "r2Starter", room: host.room, player: "alpha", teamToken: host.hostToken }), { status: 403 });
  assert.throws(() => r2Action({ action: "r2Starter", ...alpha, team: "beta" }), { status: 403 });
  assert.throws(() => r2Action({ action: "r2Starter", room: host.room, hostToken: otherRoom.hostToken, team: "alpha" }), { status: 403 });
  assert.throws(() => r2Action({ action: "r2Starter", room: host.room, hostToken: beta.teamToken, team: "alpha" }), { status: 403 });
  assert.throws(() => r2Action({ action: "r2Starter", ...host }), { status: 400 });

  // Authorized team pull returns only the 6 public starter files for that team.
  const teamZip = r2Action({ action: "r2Starter", ...alpha });
  assert.ok(Buffer.isBuffer(teamZip) && teamZip.length > 0);
  const inspectedTeam = inspectZip(teamZip);
  assert.deepEqual(inspectedTeam.files, [
    "CHEATSHEET.md",
    "README.md",
    "kit-manifest.json",
    "pipeline/retriever.py",
    "public_tests/test_pipeline.py",
    "run_public_tests.py",
  ]);
  assert.equal(inspectedTeam.manifest.room, host.room);
  assert.equal(inspectedTeam.manifest.team, "alpha");
  assert.equal(inspectedTeam.files.some(name => name.includes("hidden") || name.includes("secret")), false);

  // Authorized host issuance remains supported and yields a distinct variant for beta.
  const hostZip = r2Action({ action: "r2Starter", ...host, team: "beta" });
  const inspectedHost = inspectZip(hostZip);
  assert.equal(inspectedHost.manifest.team, "beta");
  assert.notEqual(inspectedHost.manifest.variantId, inspectedTeam.manifest.variantId);

  // Closed round blocks starter downloads.
  r2Action({ action: "r2Finish", ...host });
  assert.throws(() => r2Action({ action: "r2Starter", ...alpha }), { status: 409 });
});
