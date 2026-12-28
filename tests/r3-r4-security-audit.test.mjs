import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { extractZipTextEntry } from "../events/ragtron/zip-read.js";
import { buildStoredZip } from "../public/r3-compiler.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const python = process.env.RAGTRON_PYTHON || (process.platform === "win32" ? "python" : "python3");

test("zip-read enforces CRC-32, duplicates, root names, encryption, symlinks, and strict UTF-8", () => {
  // Valid round-trip
  const okZip = Buffer.from(buildStoredZip([{ name: "practice.jsonl", content: "{\"ok\":true}\n" }]));
  assert.equal(extractZipTextEntry(okZip, "practice.jsonl"), "{\"ok\":true}\n");

  // Reject path traversal & nested target names
  assert.throws(() => extractZipTextEntry(okZip, "../practice.jsonl"), /root-level/);
  assert.throws(() => extractZipTextEntry(okZip, "sub/practice.jsonl"), /root-level/);
  assert.throws(() => extractZipTextEntry(okZip, ".hidden"), /root-level/);

  // Reject duplicate entries
  const dupZip = Buffer.from(buildStoredZip([
    { name: "practice.jsonl", content: "one" },
    { name: "practice.jsonl", content: "two" },
  ]));
  assert.throws(() => extractZipTextEntry(dupZip, "practice.jsonl"), /Duplicate/);

  // Reject bad CRC-32 (flip a payload byte)
  const badCrc = Buffer.from(okZip);
  const payloadPos = badCrc.indexOf(Buffer.from("{\"ok\":true}"));
  badCrc[payloadPos + 2] ^= 0xff;
  assert.throws(() => extractZipTextEntry(badCrc, "practice.jsonl"), /CRC-32/);

  // Reject encrypted flag in central directory
  const encZip = Buffer.from(okZip);
  const cdSig = encZip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  encZip.writeUInt16LE(0x0801, cdSig + 8);
  assert.throws(() => extractZipTextEntry(encZip, "practice.jsonl"), /Encrypted/);

  // Reject symlink external attributes
  const symZip = Buffer.from(okZip);
  const symCd = symZip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  symZip.writeUInt32LE((0o120777 << 16) >>> 0, symCd + 38);
  assert.throws(() => extractZipTextEntry(symZip, "practice.jsonl"), /Symbolic link/);

  // Reject invalid UTF-8 bytes
  const badUtf8 = Buffer.from(buildStoredZip([{ name: "practice.jsonl", content: new Uint8Array([0xff, 0xfe, 0x80]) }]));
  assert.throws(() => extractZipTextEntry(badUtf8, "practice.jsonl"));

  // Reject truncated archive
  assert.throws(() => extractZipTextEntry(okZip.subarray(0, 25), "practice.jsonl"));
});

test("R3 submission validator rejects traversal, corrupt CRC, invalid UTF-8, and missing files", t => {
  const dir = mkdtempSync(join(tmpdir(), "ragtron-r3-sec-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const cases = [
    ["traversal", [{ name: "../judge.py", content: "def judge(*a): return []" }, { name: "config.yaml", content: "max_claims_per_answer: 8\nminimum_evidence_overlap: 2\n" }]],
    ["missing", [{ name: "judge.py", content: "def judge(*a): return []" }]],
    ["extra", [{ name: "judge.py", content: "def judge(*a): return []" }, { name: "config.yaml", content: "max_claims_per_answer: 8\nminimum_evidence_overlap: 2\n" }, { name: "hidden.jsonl", content: "{}" }]],
    ["bad-utf8", [{ name: "judge.py", content: new Uint8Array([0xff, 0xfe, 0x00]) }, { name: "config.yaml", content: "max_claims_per_answer: 8\nminimum_evidence_overlap: 2\n" }]],
  ];

  for (const [label, files] of cases) {
    const zipPath = join(dir, `${label}.zip`);
    writeFileSync(zipPath, buildStoredZip(files));
    assert.throws(() => execFileSync(python, ["-m", "ragtron.r3.submission", zipPath], { cwd: root, stdio: "pipe" }), label);
  }

  // Corrupt CRC
  const goodZip = Buffer.from(buildStoredZip([
    { name: "judge.py", content: "def judge(*a): return []\n" },
    { name: "config.yaml", content: "max_claims_per_answer: 8\nminimum_evidence_overlap: 2\n" },
  ]));
  const badCrcPath = join(dir, "bad-crc.zip");
  const pos = goodZip.indexOf(Buffer.from("return []"));
  goodZip[pos] ^= 0xff;
  writeFileSync(badCrcPath, goodZip);
  assert.throws(() => execFileSync(python, ["-m", "ragtron.r3.submission", badCrcPath], { cwd: root, stdio: "pipe" }), "corrupt CRC");
});

test("R3 & R4 startup recovery resets interrupted grading jobs and DB schema migrates cleanly", async t => {
  const dir = mkdtempSync(join(tmpdir(), "ragtron-db-mig-"));
  const dbPath = join(dir, "migration.sqlite");
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // Create a fresh DB via the real sqlite module in a child process to isolate env
  const script = `
    import assert from "node:assert/strict";
    import { DatabaseSync } from "node:sqlite";
    process.env.COMPETITION_DB_PATH = ${JSON.stringify(dbPath)};
    const { database } = await import(${JSON.stringify(new URL("../db/sqlite.js", import.meta.url).href)});
    const { startR3Worker } = await import(${JSON.stringify(new URL("../events/ragtron/r3-worker.js", import.meta.url).href)});
    const { startRagtronWorker } = await import(${JSON.stringify(new URL("../events/ragtron/worker.js", import.meta.url).href)});
    const { roomAction } = await import(${JSON.stringify(new URL("../core/rooms/service.js", import.meta.url).href)});

    const created = roomAction({ action: "create", eventId: "ragtron" });
    const team = roomAction({ action: "join", pin: created.room.pin, player: "MigTeam" });
    const now = Date.now();
    database.prepare("INSERT INTO ragtron_r3_submissions(id, room_pin, player_name, kind, artifact_path, artifact_sha256, artifact_bytes, config_json, status, created_at, updated_at) VALUES (?, ?, ?, 'final', 'missing.zip', 'abc', 10, '{}', 'grading', ?, ?)").run("11111111-1111-4111-8111-111111111111", created.room.pin, "MigTeam", now, now);
    database.prepare("INSERT INTO competition_submissions(id, room_pin, player_name, event_id, stage_id, artifact, content_sha256, manifest_sha256, status, attempt, submitted_at) VALUES (?, ?, ?, 'ragtron', 'r4', 'Z3VhcmQ=', 'def', '', 'grading', 1, ?)").run("22222222-2222-4222-8222-222222222222", created.room.pin, "MigTeam", now);

    // Calling worker startup recovers interrupted 'grading' rows back to 'queued'
    startR3Worker();
    startRagtronWorker();
    const r3Status = database.prepare("SELECT status FROM ragtron_r3_submissions WHERE id='11111111-1111-4111-8111-111111111111'").get().status;
    const r4Status = database.prepare("SELECT status FROM competition_submissions WHERE id='22222222-2222-4222-8222-222222222222'").get().status;
    assert.equal(r3Status, "queued", "R3 interrupted job must reset to queued");
    assert.equal(r4Status, "queued", "R4 interrupted job must reset to queued");

    // Verify all tables exist including R4 evidence table
    const tables = database.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(x => x.name);
    assert.ok(tables.includes("ragtron_r3_submissions"));
    assert.ok(tables.includes("ragtron_r4_evidence_submissions"));
    assert.ok(tables.includes("ragtron_r2_artifacts"));
    database.close();
    console.log("MIGRATION_AND_RECOVERY_OK");
  `;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: root, encoding: "utf8" });
  assert.match(out, /MIGRATION_AND_RECOVERY_OK/);
});

test("R3 & R4 read endpoints enforce auth, room, and never leak hidden data or cross-team evidence", () => {
  const dir = mkdtempSync(join(tmpdir(), "ragtron-auth-iso-"));
  const dbPath = join(dir, "iso.sqlite");
  const r3Dir = join(dir, "r3");
  const r4Dir = join(dir, "r4");
  execFileSync(python, ["-m", "ragtron.prepare", "--round", "r3", "--output", r3Dir], { cwd: root });
  execFileSync(python, ["-m", "ragtron.prepare", "--round", "r4", "--output", r4Dir], { cwd: root });
  try {
    const script = `
      import assert from "node:assert/strict";
      process.env.COMPETITION_DB_PATH = ${JSON.stringify(dbPath)};
      process.env.RAGTRON_R3_DATA_DIR = ${JSON.stringify(r3Dir)};
      process.env.RAGTRON_R4_DATA_DIR = ${JSON.stringify(r4Dir)};
      const { database } = await import(${JSON.stringify(new URL("../db/sqlite.js", import.meta.url).href)});
      const { roomAction } = await import(${JSON.stringify(new URL("../core/rooms/service.js", import.meta.url).href)});
      const { r3Action } = await import(${JSON.stringify(new URL("../events/ragtron/round-three.js", import.meta.url).href)});
      const { roundFourAction } = await import(${JSON.stringify(new URL("../events/ragtron/round-four.js", import.meta.url).href)});

      const c = roomAction({ action: "create", eventId: "ragtron" });
      const pin = c.room.pin, host = c.hostToken;
      const t1 = roomAction({ action: "join", pin, player: "TeamA" });
      const t2 = roomAction({ action: "join", pin, player: "TeamB" });
      const now = Date.now();
      database.prepare("UPDATE game_rooms SET status='started', started_at=? WHERE pin=?").run(now, pin);
      database.prepare("INSERT INTO competition_round_releases(room_pin, stage_id, closed_at, published_at) VALUES (?, 'r1', ?, ?)").run(pin, now, now);
      database.prepare("INSERT INTO competition_round_releases(room_pin, stage_id, closed_at, published_at) VALUES (?, 'r2', ?, ?)").run(pin, now, now);

      // R3 practice requires open round + valid teamToken
      assert.throws(() => r3Action({ action: "r3Practice", room: pin, player: "TeamA", teamToken: t1.teamToken }), /not open/);
      r3Action({ action: "r3Start", room: pin, hostToken: host });
      assert.throws(() => r3Action({ action: "r3Practice", room: pin, player: "TeamA", teamToken: t2.teamToken }));
      const p3 = r3Action({ action: "r3Practice", room: pin, player: "TeamA", teamToken: t1.teamToken });
      assert.equal(p3.cases.length, 25);
      assert.ok(p3.cases.every(x => !x.caseId.startsWith("hidden")));

      // R4 locked before R3 publish
      assert.throws(() => roundFourAction({ action: "practice", room: pin, player: "TeamA", teamToken: t1.teamToken }));
      assert.throws(() => roundFourAction({ action: "archive", room: pin, player: "TeamA", teamToken: t1.teamToken }));

      // Publish R3 and unlock R4
      r3Action({ action: "r3Finish", room: pin, hostToken: host });
      r3Action({ action: "r3Publish", room: pin, hostToken: host });
      roomAction({ action: "unlock", pin, hostToken: host, stage: "r4" });

      const p4 = roundFourAction({ action: "practice", room: pin, player: "TeamA", teamToken: t1.teamToken });
      assert.ok(p4.cases.length > 0 && p4.cases.every(x => !x.id.startsWith("hidden")));
      const arch = roundFourAction({ action: "archive", room: pin, player: "TeamA", teamToken: t1.teamToken });
      const rec = arch.records[0];
      const origDays = Number(/\\b(\\d+) working days?\\b/i.exec(rec.text)[1]);
      roundFourAction({
        action: "submitEvidence", round: "r4", room: pin, player: "TeamA", teamToken: t1.teamToken,
        entry: "Archive: " + rec.id + "\\nQuestion: How long does " + rec.topic + " take?\\n\\nA club note estimates " + (origDays + 7) + " working days.\\n"
      });
      const rA = roundFourAction({ action: "receipt", room: pin, player: "TeamA", teamToken: t1.teamToken });
      const rB = roundFourAction({ action: "receipt", room: pin, player: "TeamB", teamToken: t2.teamToken });
      assert.equal(rA.evidence.documentDays, origDays + 7);
      assert.equal(rB.evidence, null, "TeamB must not see TeamA Red evidence");
      const board = roundFourAction({ action: "board", room: pin, hostToken: host });
      assert.equal(board.evidenceSubmissions, 1);
      // Host-only publish rejects teamToken
      assert.throws(() => roundFourAction({ action: "publish", room: pin, hostToken: t1.teamToken }));
      database.close();
      console.log("AUTH_AND_ISOLATION_OK");
    `;
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: root, encoding: "utf8" });
    assert.match(out, /AUTH_AND_ISOLATION_OK/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
