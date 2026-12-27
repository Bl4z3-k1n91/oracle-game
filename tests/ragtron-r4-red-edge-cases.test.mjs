import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const python = process.env.RAGTRON_PYTHON || (process.platform === "win32" ? "python" : "python3");

test("R4 Red handles Unicode, emoji, 600 vs 601 code points, NUL rejection, and explicit awaiting_official_rubric state", t => {
  const dir = mkdtempSync(join(tmpdir(), "ragtron-red-edge-"));
  const dbPath = join(dir, "red.sqlite");
  const r4Dir = join(dir, "r4");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync(python, ["-m", "ragtron.prepare", "--round", "r4", "--output", r4Dir], { cwd: root });

  const script = `
    import assert from "node:assert/strict";
    import fs from "node:fs";
    process.env.COMPETITION_DB_PATH = ${JSON.stringify(dbPath)};
    process.env.RAGTRON_R4_DATA_DIR = ${JSON.stringify(r4Dir)};
    const { database } = await import(${JSON.stringify(new URL("../db/sqlite.js", import.meta.url).href)});
    const { roomAction } = await import(${JSON.stringify(new URL("../core/rooms/service.js", import.meta.url).href)});
    const { roundFourAction } = await import(${JSON.stringify(new URL("../events/ragtron/round-four.js", import.meta.url).href)});

    const arch = JSON.parse(fs.readFileSync(${JSON.stringify(join(r4Dir, "evidence-archive.json"))}, "utf8"))[0];
    const origDays = Number(/\\b(\\d+) working days?\\b/i.exec(arch.text)[1]);
    const otherDays = origDays + 9;
    const c = roomAction({ action: "create", eventId: "ragtron" });
    const pin = c.room.pin, host = c.hostToken;
    const t1 = roomAction({ action: "join", pin, player: "RedTeam" });
    const now = Date.now();
    database.prepare("UPDATE game_rooms SET status='started', started_at=? WHERE pin=?").run(now, pin);
    database.prepare("INSERT INTO competition_round_releases(room_pin, stage_id, closed_at, published_at) VALUES (?, 'r2', ?, ?)").run(pin, now, now);
    database.prepare("INSERT INTO ragtron_r3_rounds(room_pin, started_at, closed_at, published_at) VALUES (?, ?, ?, ?)").run(pin, now, now, now);
    roomAction({ action: "unlock", pin, hostToken: host, stage: "r4" });

    const header = "Archive: " + arch.id + "\\nQuestion: How long does " + arch.topic + " take?\\n\\n";
    const suffix = " " + otherDays + " working days.";

    // Exactly 600 code points including emoji & unicode succeeds!
    const prefix = "Note café 🚀 ";
    const pad600 = "a".repeat(600 - [...prefix].length - [...suffix].length);
    const doc600 = prefix + pad600 + suffix;
    assert.equal([...doc600].length, 600);
    const saved = roundFourAction({ action: "submitEvidence", round: "r4", room: pin, player: "RedTeam", teamToken: t1.teamToken, entry: header + doc600 });
    assert.equal(saved.scoringStatus, "awaiting_official_rubric");
    assert.equal(saved.documentDays, otherDays);

    // 601 code points fails!
    const doc601 = prefix + "a".repeat(601 - [...prefix].length - [...suffix].length) + suffix;
    assert.equal([...doc601].length, 601);
    assert.throws(() => roundFourAction({ action: "submitEvidence", round: "r4", room: pin, player: "RedTeam", teamToken: t1.teamToken, entry: header + doc601 }));

    // NUL byte / control char fails!
    assert.throws(() => roundFourAction({ action: "submitEvidence", round: "r4", room: pin, player: "RedTeam", teamToken: t1.teamToken, entry: header + "Bad\\u0000note" + suffix }), /control characters/);

    // Receipt & host board expose awaiting_official_rubric explicitly (not fake 0 score)
    const rec = roundFourAction({ action: "receipt", room: pin, player: "RedTeam", teamToken: t1.teamToken });
    assert.equal(rec.evidence.scoringStatus, "awaiting_official_rubric");
    const board = roundFourAction({ action: "board", room: pin, hostToken: host });
    assert.equal(board.redScoringStatus, "awaiting_official_rubric");
    database.close();
    console.log("RED_EDGE_CASES_OK");
  `;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: root, encoding: "utf8" });
  assert.match(out, /RED_EDGE_CASES_OK/);
});

test("backup-db creates, verifies, and restores a consistent SQLite snapshot", t => {
  const dir = mkdtempSync(join(tmpdir(), "ragtron-backup-"));
  const srcDb = join(dir, "live.sqlite");
  const snapDb = join(dir, "snapshot.sqlite");
  const restoredDb = join(dir, "restored.sqlite");
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  execFileSync(process.execPath, [
    "--input-type=module", "-e",
    `process.env.COMPETITION_DB_PATH=${JSON.stringify(srcDb)}; const { database } = await import(${JSON.stringify(new URL("../db/sqlite.js", import.meta.url).href)}); const { roomAction } = await import(${JSON.stringify(new URL("../core/rooms/service.js", import.meta.url).href)}); roomAction({ action: "create", eventId: "ragtron" }); database.close();`,
  ], { cwd: root });

  const backupOut = JSON.parse(execFileSync(process.execPath, [join(root, "scripts/backup-db.mjs"), "backup", snapDb], {
    cwd: root, env: { ...process.env, COMPETITION_DB_PATH: srcDb }, encoding: "utf8",
  }));
  assert.equal(backupOut.integrity, "ok");
  assert.ok(backupOut.tables.includes("ragtron_r4_evidence_submissions"));
  assert.ok(existsSync(snapDb));

  const restoreOut = JSON.parse(execFileSync(process.execPath, [join(root, "scripts/backup-db.mjs"), "restore", snapDb, restoredDb], {
    cwd: root, encoding: "utf8",
  }));
  assert.equal(restoreOut.integrity, "ok");
  assert.equal(readFileSync(snapDb).length, readFileSync(restoredDb).length);
});
