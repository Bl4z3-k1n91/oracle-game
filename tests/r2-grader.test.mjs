import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";

const temporary = mkdtempSync(join(tmpdir(), "ragtron-r2-artifacts-"));
const stagingTmp = join(temporary, "staging root with spaces");
process.env.RAGTRON_R2_ARTIFACT_DIR = join(temporary, "private");
process.env.RAGTRON_R2_STAGING_DIR = stagingTmp;
process.env.COMPETITION_DB_PATH = join(temporary, "round2.sqlite");
process.env.RAGTRON_R2_VARIANT_SECRET = "r2-grader-test-organizer-secret";
const { storeArchive } = await import("../events/ragtron/r2/artifacts.js");
const { queueR2Archive } = await import("../events/ragtron/r2/intake.js");
const {
  claimNextR2Job,
  classifyGraderFailure,
  cleanupStaleR2Containers,
  cleanupStagingDirectory,
  completeR2Job,
  dockerArguments,
  getR2QueueStats,
  heartbeatR2Job,
  isContainerProtectedByActiveLease,
  normalizeDockerMountSource,
  processNextR2Job,
  requeueBlockedR2Job,
  runDockerGrade,
  runSeparatedGrade,
  sandboxDockerArguments,
  setR2GraderReadinessProbeForTests,
  validateArchivePathForMount,
  validateR2ProductionConfig
} = await import("../events/ragtron/r2/grader.js");
const { roomAction } = await import("../core/rooms/service.js");
const { database } = await import("../db/sqlite.js");

test.after(() => {
  database.close();
  rmSync(temporary, { recursive: true, force: true });
});

function createArchive(path, room = "123456", team = "alpha") {
  const script = [
    "from zipfile import ZIP_DEFLATED, ZipFile",
    "from hashlib import sha256",
    "import hmac, json, sys",
    "m = {'room': sys.argv[2], 'team': sys.argv[3], 'variantId': 'a'*24}",
    "p = json.dumps(m, sort_keys=True, separators=(',', ':')).encode()",
    "m['signature'] = hmac.new(sys.argv[4].encode(), p, sha256).hexdigest()",
    "with ZipFile(sys.argv[1], 'w', compression=ZIP_DEFLATED) as z:",
    " z.writestr('kit-manifest.json', json.dumps(m))",
    " z.writestr('pipeline/retriever.py', 'def search():\\n return []\\n')",
  ].join("\n");
  execFileSync("python", ["-c", script, path, room, team, process.env.RAGTRON_R2_VARIANT_SECRET]);
}

test("artifact storage validates a ZIP before committing it and preserves idempotent bytes", () => {
  const source = join(temporary, "source.zip");
  createArchive(source);
  const id = randomUUID();
  const first = storeArchive(id, readFileSync(source));
  const second = storeArchive(id, readFileSync(source));
  assert.equal(first.existing, false);
  assert.equal(second.existing, true);
  assert.equal(first.sha256, second.sha256);
  assert.equal(first.manifest.room, "123456");
  assert.equal(first.files.some(file => file.name === "pipeline/retriever.py"), true);
});

test("docker grader command has no network, drops privileges, and mounts only the archive", () => {
  const args = dockerArguments("C:/private/submission.zip", "ragtron-r2-grader:test");
  assert.deepEqual(args.slice(0, 7), ["run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL"]);
  assert.ok(args.includes("no-new-privileges"));
  assert.ok(args.includes("65534:65534"));
  assert.ok(args.includes("--pids-limit"));
  assert.ok(args.includes("/workspace:rw,noexec,nosuid,size=16m,uid=65534,gid=65534,mode=700"));
  assert.ok(args.some(value => value.includes("dst=/input/submission.zip,readonly")));
  assert.equal(args.some(value => value.includes("data/private")), false);
  assert.equal(args.at(-1), "ragtron-r2-grader:test");
});

test("docker mount source normalization handles Windows separators, spaces, commas, POSIX, and rejects relative paths", () => {
  assert.equal(
    normalizeDockerMountSource("D:\\oracle game\\temp\\id\\submission.zip"),
    "D:/oracle game/temp/id/submission.zip"
  );
  assert.equal(
    normalizeDockerMountSource("/var/lib/ragtron/my staging/submission.zip"),
    "/var/lib/ragtron/my staging/submission.zip"
  );
  const spaceArgs = dockerArguments("C:\\Program Data\\oracle game\\submission.zip", "ragtron-r2-grader:test");
  assert.ok(spaceArgs.includes("type=bind,src=C:/Program Data/oracle game/submission.zip,dst=/input/submission.zip,readonly"));

  const commaArgs = dockerArguments("C:\\a,b\\submission.zip", "ragtron-r2-grader:test");
  assert.ok(commaArgs.includes('type=bind,src="C:/a,b/submission.zip",dst=/input/submission.zip,readonly'));

  assert.throws(() => normalizeDockerMountSource("relative/submission.zip"), { code: "ARCHIVE_PATH_NOT_ABSOLUTE", classification: "organizer-infrastructure" });
  assert.throws(() => normalizeDockerMountSource("bad\npath/submission.zip"), { code: "ARCHIVE_PATH_INVALID" });
});

test("archive validation rejects missing files and directories as infrastructure errors", () => {
  assert.throws(
    () => validateArchivePathForMount(join(temporary, "does not exist.zip")),
    { code: "ARCHIVE_UNAVAILABLE", classification: "organizer-infrastructure" }
  );
  assert.throws(
    () => validateArchivePathForMount(temporary),
    { code: "ARCHIVE_NOT_REGULAR_FILE", classification: "organizer-infrastructure" }
  );
});

test("grader failure classification distinguishes mount failures, corrupt archives, and runtime failures", () => {
  assert.equal(
    classifyGraderFailure({ code: 20 }, JSON.stringify({ ok: false, archiveError: "archive mount is unavailable", errorKind: "mount-unavailable" }), ""),
    "organizer-infrastructure"
  );
  assert.equal(
    classifyGraderFailure({ code: 20 }, JSON.stringify({ ok: false, archiveError: "archive is unavailable" }), ""),
    "organizer-infrastructure"
  );
  assert.equal(
    classifyGraderFailure({ code: 30 }, JSON.stringify({ ok: false, archiveError: "hidden test harness missing", errorKind: "grader-misconfigured" }), ""),
    "organizer-infrastructure"
  );
  assert.equal(
    classifyGraderFailure({ code: 125 }, "", "docker: Error response from daemon: invalid mount config for type bind"),
    "organizer-infrastructure"
  );
  assert.equal(
    classifyGraderFailure({ code: 20 }, JSON.stringify({ ok: false, archiveError: "submitted file is not a valid ZIP archive", errorKind: "invalid-archive" }), ""),
    "participant-archive"
  );
  assert.equal(
    classifyGraderFailure({ code: 10 }, JSON.stringify({ ok: false, failures: 2, errors: 0 }), ""),
    "participant-runtime"
  );
});

test("platform-independent staging cleanup only deletes submission.zip subdirectories inside staging root", () => {
  const validDir = join(stagingTmp, randomUUID());
  mkdirSync(validDir, { recursive: true });
  const validFile = join(validDir, "submission.zip");
  writeFileSync(validFile, "zip");
  assert.equal(cleanupStagingDirectory(validFile, stagingTmp), true);
  assert.equal(existsSync(validDir), false);

  const outsideFile = join(temporary, "submission.zip");
  writeFileSync(outsideFile, "keep");
  assert.equal(cleanupStagingDirectory(outsideFile, stagingTmp), false);
  assert.equal(existsSync(outsideFile), true);
  assert.equal(cleanupStagingDirectory("fixture.zip", stagingTmp), false);
});

test("worker cleans up staging after graded and failed jobs while keeping private archives and blocked staging", async () => {
  setR2GraderReadinessProbeForTests(() => true);
  const created = roomAction({ action: "create", eventId: "ragtron" });
  roomAction({ action: "join", pin: created.room.pin, player: "alpha" });
  const zipPath = join(temporary, "worker-source.zip");
  createArchive(zipPath, created.room.pin, "alpha");
  const bytes = readFileSync(zipPath);

  const allBugs = Object.fromEntries(["stale-index", "case-filter", "embedding-prefix", "token-truncation", "invalid-overlap", "document-mapping", "embedding-normalization", "poisoned-document"].map(id => [id, true]));

  // 1. Successful grading cleans up staged copy, keeps private archive.
  const idOk = randomUUID();
  queueR2Archive({ room: created.room.pin, player: "alpha", submissionId: idOk, kind: "check", archive: bytes });
  const stagedOk = database.prepare("SELECT archive_path FROM ragtron_r2_artifacts WHERE id=?").get(idOk).archive_path;
  assert.equal(existsSync(stagedOk), true);
  const resOk = await processNextR2Job(async () => ({ bugs: allBugs, baselineRecall: 0.4, submissionRecall: 0.8 }));
  assert.equal(resOk.status, "graded");
  assert.equal(existsSync(stagedOk), false);
  assert.equal(existsSync(resolve(process.env.RAGTRON_R2_ARTIFACT_DIR, `${idOk}.zip`)), true);

  // 2. Failed participant job cleans up staged copy, keeps private archive.
  const idFail = randomUUID();
  queueR2Archive({ room: created.room.pin, player: "alpha", submissionId: idFail, kind: "check", archive: bytes });
  const stagedFail = database.prepare("SELECT archive_path FROM ragtron_r2_artifacts WHERE id=?").get(idFail).archive_path;
  const resFail = await processNextR2Job(async () => {
    throw Object.assign(new Error("bad archive"), { classification: "participant-archive" });
  });
  assert.equal(resFail.status, "failed");
  assert.equal(existsSync(stagedFail), false);
  assert.equal(existsSync(resolve(process.env.RAGTRON_R2_ARTIFACT_DIR, `${idFail}.zip`)), true);

  // 3. Infrastructure-blocked job preserves staged copy for retry.
  const idBlocked = randomUUID();
  queueR2Archive({ room: created.room.pin, player: "alpha", submissionId: idBlocked, kind: "check", archive: bytes });
  const stagedBlocked = database.prepare("SELECT archive_path FROM ragtron_r2_artifacts WHERE id=?").get(idBlocked).archive_path;
  const resBlocked = await processNextR2Job(async () => {
    throw Object.assign(new Error("mount failed"), { classification: "organizer-infrastructure", code: "ARCHIVE_UNAVAILABLE" });
  });
  assert.equal(resBlocked.status, "blocked");
  assert.equal(existsSync(stagedBlocked), true);
  assert.equal(existsSync(resolve(process.env.RAGTRON_R2_ARTIFACT_DIR, `${idBlocked}.zip`)), true);
});

test("sandbox docker command preserves strict isolation without secrets, docker.sock, or hidden tests", () => {
  const args = sandboxDockerArguments("C:\\staging with spaces\\submission.zip", "ragtron-r2-sandbox:1.0.0", "ragtron-r2-sbx-1");
  assert.deepEqual(args.slice(0, 8), ["run", "--rm", "-i", "--network", "none", "--read-only", "--cap-drop", "ALL"]);
  assert.ok(args.includes("no-new-privileges"));
  assert.ok(args.includes("65534:65534"));
  assert.ok(args.includes("--cpus") && args.includes("--memory") && args.includes("--pids-limit"));
  assert.equal(args.some(value => value.includes("seccomp=unconfined")), false);
  assert.equal(args.some(value => value === "--env" || value === "-e"), false);
  assert.equal(args.some(value => value.includes("docker.sock")), false);
  assert.equal(args.some(value => value.includes("hidden_tests")), false);
  assert.ok(args.includes("type=bind,src=C:/staging with spaces/submission.zip,dst=/input/submission.zip,readonly"));
  assert.equal(args.at(-1), "ragtron-r2-sandbox:1.0.0");
});

test("runSeparatedGrade fails closed when hidden tests directory is missing", async () => {
  const source = join(temporary, "separated-missing-hidden.zip");
  createArchive(source);
  await assert.rejects(
    () => runSeparatedGrade(source, randomUUID(), { hiddenTestsDir: join(temporary, "no-such-hidden-tests") }),
    { code: "HIDDEN_TESTS_UNAVAILABLE", classification: "organizer-infrastructure" }
  );
});

test("production configuration fails closed on legacy mode, per-job mode, missing hidden tests, or short secret", () => {
  const saved = {
    RAGTRON_R2_PRODUCTION: process.env.RAGTRON_R2_PRODUCTION,
    RAGTRON_R2_GRADER_MODE: process.env.RAGTRON_R2_GRADER_MODE,
    RAGTRON_R2_SANDBOX_MODE: process.env.RAGTRON_R2_SANDBOX_MODE,
    RAGTRON_R2_HIDDEN_TESTS_DIR: process.env.RAGTRON_R2_HIDDEN_TESTS_DIR,
    RAGTRON_R2_VARIANT_SECRET: process.env.RAGTRON_R2_VARIANT_SECRET,
  };
  try {
    process.env.RAGTRON_R2_PRODUCTION = "1";
    process.env.RAGTRON_R2_GRADER_MODE = "legacy";
    process.env.RAGTRON_R2_SANDBOX_MODE = "per-job";
    delete process.env.RAGTRON_R2_HIDDEN_TESTS_DIR;
    process.env.RAGTRON_R2_VARIANT_SECRET = "short";
    const bad = validateR2ProductionConfig({ checkDocker: false });
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some(e => e.includes("separated")));
    assert.ok(bad.errors.some(e => e.includes("per-check")));
    assert.ok(bad.errors.some(e => e.includes("hidden-tests")));
    assert.ok(bad.errors.some(e => e.includes("16 bytes")));

    process.env.RAGTRON_R2_GRADER_MODE = "separated";
    process.env.RAGTRON_R2_SANDBOX_MODE = "per-check";
    process.env.RAGTRON_R2_HIDDEN_TESTS_DIR = temporary;
    process.env.RAGTRON_R2_VARIANT_SECRET = "valid-secret-at-least-16-bytes";
    const good = validateR2ProductionConfig({ checkDocker: false });
    assert.equal(good.ok, true);
    assert.deepEqual(good.errors, []);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("SQLite global scheduler enforces max concurrency, fair team order, heartbeat, and bounded retries", async () => {
  const prevConc = process.env.RAGTRON_R2_MAX_CONCURRENT_GRADING_JOBS;
  const prevRetries = process.env.RAGTRON_R2_MAX_RETRIES;
  process.env.RAGTRON_R2_MAX_CONCURRENT_GRADING_JOBS = "2";
  process.env.RAGTRON_R2_MAX_RETRIES = "2";
  setR2GraderReadinessProbeForTests(() => true);
  try {
    const created = roomAction({ action: "create", eventId: "ragtron" });
    roomAction({ action: "join", pin: created.room.pin, player: "teamA" });
    roomAction({ action: "join", pin: created.room.pin, player: "teamB" });
    const zA = join(temporary, "sched-a.zip");
    const zB = join(temporary, "sched-b.zip");
    createArchive(zA, created.room.pin, "teamA");
    createArchive(zB, created.room.pin, "teamB");
    // Isolate scheduler assertions from prior test rows in the shared SQLite file.
    database.prepare("DELETE FROM ragtron_r2_artifacts").run();
    const id1 = randomUUID(), id2 = randomUUID(), id3 = randomUUID();
    queueR2Archive({ room: created.room.pin, player: "teamA", submissionId: id1, kind: "check", archive: readFileSync(zA) });
    queueR2Archive({ room: created.room.pin, player: "teamA", submissionId: id2, kind: "check", archive: readFileSync(zA) });
    queueR2Archive({ room: created.room.pin, player: "teamB", submissionId: id3, kind: "check", archive: readFileSync(zB) });

    const first = claimNextR2Job();
    const second = claimNextR2Job();
    assert.ok(first && second);
    // Global concurrency cap of 2 blocks a 3rd simultaneous claim.
    assert.equal(claimNextR2Job(), null);
    // Heartbeat extends lease cleanly.
    assert.equal(heartbeatR2Job(first), true);
    // Fair team scheduling gave one slot to teamA and one slot to teamB (not both to teamA).
    assert.deepEqual([first.player_name, second.player_name].sort(), ["teamA", "teamB"]);

    const stats = getR2QueueStats();
    assert.equal(stats.maxConcurrent, 2);
    assert.equal(stats.active, 2);
    assert.equal(stats.queued, 1);

    // Transient infrastructure failure schedules retryable with backoff.
    database.prepare("UPDATE ragtron_r2_artifacts SET status='queued', lease_token=NULL, lease_expires_at=NULL, attempt_count=0 WHERE id=?").run(first.id);
    database.prepare("UPDATE ragtron_r2_artifacts SET status='queued', lease_token=NULL, lease_expires_at=NULL WHERE id=?").run(second.id);
    const attempt1 = await processNextR2Job(async () => {
      throw Object.assign(new Error("transient docker start timeout"), { classification: "organizer-infrastructure", code: "SANDBOX_START_TIMEOUT" });
    });
    assert.equal(attempt1.status, "retryable");
  } finally {
    if (prevConc === undefined) delete process.env.RAGTRON_R2_MAX_CONCURRENT_GRADING_JOBS;
    else process.env.RAGTRON_R2_MAX_CONCURRENT_GRADING_JOBS = prevConc;
    if (prevRetries === undefined) delete process.env.RAGTRON_R2_MAX_RETRIES;
    else process.env.RAGTRON_R2_MAX_RETRIES = prevRetries;
  }
});

test("permanent missing-archive blocked jobs do not auto-requeue until explicit admin requeue", async () => {
  setR2GraderReadinessProbeForTests(() => true);
  database.prepare("DELETE FROM ragtron_r2_artifacts").run();
  const created = roomAction({ action: "create", eventId: "ragtron" });
  roomAction({ action: "join", pin: created.room.pin, player: "missingTeam" });
  const z = join(temporary, "missing-loop.zip");
  createArchive(z, created.room.pin, "missingTeam");
  const id = randomUUID();
  queueR2Archive({ room: created.room.pin, player: "missingTeam", submissionId: id, kind: "final", archive: readFileSync(z) });

  const blocked = await processNextR2Job(async () => {
    throw Object.assign(new Error("archive missing"), { classification: "organizer-infrastructure", code: "ARCHIVE_UNAVAILABLE" });
  });
  assert.equal(blocked.status, "blocked");
  const row1 = database.prepare("SELECT status, failure_classification, attempt_count FROM ragtron_r2_artifacts WHERE id=?").get(id);
  assert.equal(row1.status, "blocked");
  assert.equal(row1.failure_classification, "organizer-artifact-missing");
  assert.equal(row1.attempt_count, 1);

  // Subsequent worker ticks MUST NOT automatically requeue the missing-archive job.
  assert.equal(await processNextR2Job(async () => { throw new Error("must not run"); }), null);
  const row2 = database.prepare("SELECT status, attempt_count FROM ragtron_r2_artifacts WHERE id=?").get(id);
  assert.equal(row2.status, "blocked");
  assert.equal(row2.attempt_count, 1);

  // Explicit administrator requeue after repair allows processing again.
  assert.equal(requeueBlockedR2Job(id, { actor: "host" }), true);
  const allBugs = Object.fromEntries(["stale-index", "case-filter", "embedding-prefix", "token-truncation", "invalid-overlap", "document-mapping", "embedding-normalization", "poisoned-document"].map(k => [k, true]));
  const recovered = await processNextR2Job(async () => ({ schemaVersion: 1, ok: true, bugs: allBugs, baselineRecall: 0, submissionRecall: 1, failures: 0, errors: 0 }));
  assert.equal(recovered.status, "graded");
});

test("runDockerGrade rejects custom legacy grader image overrides in production separated mode", async () => {
  const prevProd = process.env.RAGTRON_R2_PRODUCTION;
  const prevMode = process.env.RAGTRON_R2_GRADER_MODE;
  const prevHidden = process.env.RAGTRON_R2_HIDDEN_TESTS_DIR;
  try {
    process.env.RAGTRON_R2_PRODUCTION = "1";
    process.env.RAGTRON_R2_GRADER_MODE = "separated";
    process.env.RAGTRON_R2_HIDDEN_TESTS_DIR = temporary;
    const z = join(temporary, "prod-override.zip");
    createArchive(z);
    await assert.rejects(
      () => runDockerGrade(z, randomUUID(), "ragtron-r2-legacy-override:0.9.0"),
      { code: "LEGACY_MODE_FORBIDDEN_IN_PRODUCTION", classification: "organizer-infrastructure" }
    );
  } finally {
    if (prevProd === undefined) delete process.env.RAGTRON_R2_PRODUCTION; else process.env.RAGTRON_R2_PRODUCTION = prevProd;
    if (prevMode === undefined) delete process.env.RAGTRON_R2_GRADER_MODE; else process.env.RAGTRON_R2_GRADER_MODE = prevMode;
    if (prevHidden === undefined) delete process.env.RAGTRON_R2_HIDDEN_TESTS_DIR; else process.env.RAGTRON_R2_HIDDEN_TESTS_DIR = prevHidden;
  }
});

test("lease-aware cleanup protects active worker sandboxes and removes only orphaned containers", () => {
  database.prepare("DELETE FROM ragtron_r2_artifacts").run();
  const created = roomAction({ action: "create", eventId: "ragtron" });
  roomAction({ action: "join", pin: created.room.pin, player: "activeTeam" });
  const z = join(temporary, "active-sbx.zip");
  createArchive(z, created.room.pin, "activeTeam");
  const activeId = randomUUID();
  queueR2Archive({ room: created.room.pin, player: "activeTeam", submissionId: activeId, kind: "check", archive: readFileSync(z) });
  const activeJob = claimNextR2Job();
  assert.equal(activeJob.id, activeId);

  const prefix = activeId.slice(0, 24);
  const activeSandbox = `ragtron-r2-sbx-${prefix}-a1b2c3d4`;
  const activeLegacy = `ragtron-r2-${prefix}-deadbeef`;
  const orphanSandbox = "ragtron-r2-sbx-00000000-0000-4000-8000-11223344";
  assert.equal(isContainerProtectedByActiveLease(activeSandbox, [activeId]), true);
  assert.equal(isContainerProtectedByActiveLease(activeLegacy, [activeId]), true);
  assert.equal(isContainerProtectedByActiveLease(orphanSandbox, [activeId]), false);

  const removed = [];
  const count = cleanupStaleR2Containers({
    listContainers: () => [activeSandbox, activeLegacy, orphanSandbox],
    removeContainer: name => removed.push(name)
  });
  assert.equal(count, 1);
  assert.deepEqual(removed, [orphanSandbox]);
});
