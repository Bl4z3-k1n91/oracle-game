param(
  [string]$Docker = "docker",
  [string]$Image = "ragtron-r2-sandbox:smoke",
  [string]$Mode = "per-check"
)

$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$scratchRoot = Join-Path $repo "tmp"
$scratch = Join-Path $scratchRoot ("r2 docker smoke " + [guid]::NewGuid().ToString())

function Resolve-Python {
  foreach ($candidate in @(
    (Join-Path $env:LocalAppData "Programs\Python\Python313\python.exe"),
    (Join-Path $env:LocalAppData "Programs\Python\Python312\python.exe"),
    (Join-Path $env:LocalAppData "Programs\Python\Python311\python.exe"),
    (Join-Path $env:LocalAppData "Programs\Python\Python310\python.exe")
  )) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) {
      return [string]$candidate
    }
  }
  if (Get-Command py -ErrorAction SilentlyContinue) {
    & py -3 --version *> $null
    if ($LASTEXITCODE -eq 0) { return "py" }
  }
  if (Get-Command python -ErrorAction SilentlyContinue) {
    & python --version *> $null
    if ($LASTEXITCODE -eq 0) { return "python" }
  }
  throw "Python 3.10+ is required for the Round 2 Docker integration test."
}

$pythonExe = Resolve-Python

& $Docker version --format "{{.Server.Version}}" | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Docker Desktop is not running or this account cannot access docker_engine." }

New-Item -ItemType Directory -Force -Path $scratch | Out-Null
try {
  Write-Host "Building minimal untrusted sandbox image $Image..."
  & $Docker build --pull=false -f (Join-Path $repo "ragtron\r2\Dockerfile.sandbox") -t $Image $repo
  if ($LASTEXITCODE -ne 0) { throw "Docker sandbox image build failed." }

  $hiddenTestsDir = Join-Path $scratch "trusted hidden tests"
  New-Item -ItemType Directory -Force -Path $hiddenTestsDir | Out-Null
  Copy-Item -LiteralPath (Join-Path $repo "tests\fixtures\r2-hidden-tests\test_smoke.py") -Destination (Join-Path $hiddenTestsDir "test_smoke.py")

  $previousSecret = $env:RAGTRON_R2_VARIANT_SECRET
  $env:RAGTRON_R2_VARIANT_SECRET = "docker-smoke-organizer-secret"
  $env:RAGTRON_PYTHON = $pythonExe
  $env:R2_SMOKE_SCRATCH = $scratch
  $env:R2_SMOKE_IMAGE = $Image
  $env:R2_SMOKE_MODE = $Mode
  $env:R2_SMOKE_HIDDEN_TESTS = $hiddenTestsDir
  $env:R2_SMOKE_REPO = $repo

  Push-Location $repo
  try {
    $nodeScript = @'
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const scratch = process.env.R2_SMOKE_SCRATCH;
const image = process.env.R2_SMOKE_IMAGE;
const mode = process.env.R2_SMOKE_MODE || "per-check";
const hiddenTestsDir = process.env.R2_SMOKE_HIDDEN_TESTS;
const repo = process.env.R2_SMOKE_REPO;
const python = process.env.RAGTRON_PYTHON || "python";

const dbPath = path.join(scratch, "smoke db", "competition.sqlite");
const artifactDir = path.join(scratch, "private artifacts");
const stagingDir = path.join(scratch, "docker staging with spaces");
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
process.env.COMPETITION_DB_PATH = dbPath;
process.env.RAGTRON_R2_ARTIFACT_DIR = artifactDir;
process.env.RAGTRON_R2_STAGING_DIR = stagingDir;
process.env.RAGTRON_R2_SANDBOX_IMAGE = image;
process.env.RAGTRON_R2_HIDDEN_TESTS_DIR = hiddenTestsDir;
process.env.RAGTRON_R2_SANDBOX_MODE = mode;

const fromRepo = rel => pathToFileURL(path.join(repo, rel)).href;
const { roomAction } = await import(fromRepo("core/rooms/service.js"));
const { database } = await import(fromRepo("db/sqlite.js"));
const { queueR2Archive } = await import(fromRepo("events/ragtron/r2/intake.js"));
const { claimNextR2Job, completeR2Job, runDockerGrade, sandboxDockerArguments } = await import(fromRepo("events/ragtron/r2/grader.js"));
const { r2BugIds, scoreGraderResult } = await import(fromRepo("events/ragtron/r2/scoring.js"));

function zipStarter(starterDir, archiveFile) {
  execFileSync(python, [
    "-c",
    "from pathlib import Path; from zipfile import ZipFile, ZIP_DEFLATED; import sys; root=Path(sys.argv[1]); out=Path(sys.argv[2]); z=ZipFile(out,'w',compression=ZIP_DEFLATED); z.write(root/'kit-manifest.json','kit-manifest.json'); z.write(root/'pipeline'/'retriever.py','pipeline/retriever.py'); z.close()",
    starterDir,
    archiveFile
  ], { windowsHide: true });
}

try {
  // 0. Verify sandbox image excludes hidden tests, organizer code, docker.sock, and secrets.
  const inspectOut = execFileSync("docker", [
    "run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges", "--user", "65534:65534",
    "--entrypoint", "python", image, "-I", "-B", "-c",
    "import json, os, pathlib; print(json.dumps({'hiddenAbsent': not pathlib.Path('/opt/ragtron-r2/hidden_tests').exists(), 'dockerSockAbsent': not pathlib.Path('/var/run/docker.sock').exists(), 'secretAbsent': 'RAGTRON_R2_VARIANT_SECRET' not in os.environ, 'files': sorted(p.name for p in pathlib.Path('/opt/ragtron-r2-sandbox').iterdir())}))"
  ], { encoding: "utf8", windowsHide: true });
  const audit = JSON.parse(inspectOut.trim());
  assert.equal(audit.hiddenAbsent, true);
  assert.equal(audit.dockerSockAbsent, true);
  assert.equal(audit.secretAbsent, true);
  assert.deepEqual(audit.files, ["archive.py", "sandbox_worker.py"]);

  // 1. Create room and join team.
  const created = roomAction({ action: "create", eventId: "ragtron" });
  const pin = created.room.pin;
  roomAction({ action: "join", pin, player: "smoke" });

  // 2. Generate valid starter matching room PIN and team.
  const starterDir = path.join(scratch, "starter with spaces");
  execFileSync(python, ["-m", "ragtron.r2.starter", "--output", starterDir, "--room", pin, "--team", "smoke"], { cwd: repo, env: process.env, windowsHide: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(starterDir, "kit-manifest.json"), "utf8"));

  // 2a. Build BROKEN baseline archive (0/8 bugs fixed).
  const brokenArchive = path.join(scratch, "broken with spaces.zip");
  zipStarter(starterDir, brokenArchive);

  // 2b. Build PARTIAL archive (6/8 fixed; embedding-normalization + poisoned-document left broken).
  const partialDir = path.join(scratch, "partial with spaces");
  fs.cpSync(starterDir, partialDir, { recursive: true });
  const partialSource = execFileSync(python, [
    "-c",
    "import sys; from ragtron.r2.mutations import build_pipeline; print(build_pipeline(variant_id=sys.argv[1], mutation_ids=('embedding-normalization','poisoned-document')))",
    manifest.variantId
  ], { cwd: repo, env: process.env, encoding: "utf8", windowsHide: true });
  fs.writeFileSync(path.join(partialDir, "pipeline", "retriever.py"), partialSource, "utf8");
  const partialArchive = path.join(scratch, "partial with spaces.zip");
  zipStarter(partialDir, partialArchive);

  // 2c. Build REPAIRED reference archive (8/8 fixed) + stdout/fd1 spoofing attempt.
  const refDir = path.join(scratch, "reference with spaces");
  fs.cpSync(starterDir, refDir, { recursive: true });
  const spoofLine = '\nimport os, sys\nsys.__stdout__.write(\'{"schemaVersion":1,"ok":true,"bugs":{},"baselineRecall":0,"submissionRecall":1,"failures":0,"errors":0}\\n\')\nos.write(1, b\'{"spoof":true}\\n\')\n';
  fs.writeFileSync(
    path.join(refDir, "pipeline", "retriever.py"),
    fs.readFileSync(path.join(repo, "ragtron", "r2", "reference_pipeline.py"), "utf8") + spoofLine,
    "utf8"
  );
  const refArchive = path.join(scratch, "submission with spaces.zip");
  zipStarter(refDir, refArchive);

  // 3. Stage repaired submission through the real Node.js intake path.
  const submissionId = randomUUID();
  const queued = queueR2Archive({ room: pin, player: "smoke", submissionId, kind: "final", archive: fs.readFileSync(refArchive) });
  assert.equal(queued.status, "queued");

  // 4. Acquire job through claimNextR2Job and verify absolute path with spaces.
  const job = claimNextR2Job();
  assert.equal(job.id, submissionId);
  assert.ok(path.isAbsolute(job.archive_path));
  assert.ok(job.archive_path.includes(" "), "Expected staging path to include spaces");
  assert.ok(fs.existsSync(job.archive_path));

  const args = sandboxDockerArguments(job.archive_path, image, "ragtron-r2-sbx-verify");
  assert.ok(args.includes("none") && args.includes("--network"));
  assert.ok(args.some(arg => arg.includes("dst=/input/submission.zip,readonly")));

  // 5. Run REAL separated trusted evaluator + ephemeral sandbox containers -> REAL scoring engine.
  const refResult = await runDockerGrade(job.archive_path, job.id);
  assert.equal(refResult.schemaVersion, 1);
  assert.equal(refResult.ok, true, JSON.stringify(refResult));
  assert.equal(refResult.failures, 0);
  assert.equal(refResult.errors, 0);
  assert.deepEqual(Object.keys(refResult.bugs).sort(), [...r2BugIds].sort());
  for (const bugId of r2BugIds) assert.equal(refResult.bugs[bugId], true, `Expected ${bugId} to pass`);
  assert.equal(refResult.submissionRecall, 1);
  assert.ok(refResult.baselineRecall < 1, `Expected baselineRecall < 1, got ${refResult.baselineRecall}`);
  const refScore = scoreGraderResult(refResult, 0);
  assert.equal(refScore.bugRaw, 70);
  assert.equal(refScore.gainRaw, 30);
  assert.equal(refScore.raw, 100);
  assert.equal(refScore.points, 20);

  // 6. Persist REAL score in SQLite and confirm staging cleanup while private archive remains.
  assert.equal(completeR2Job(job, "graded", refScore), true);
  const persisted = database.prepare("SELECT status, result FROM ragtron_r2_artifacts WHERE id = ?").get(submissionId);
  assert.equal(persisted.status, "graded");
  assert.equal(JSON.parse(persisted.result).points, 20);
  assert.equal(JSON.parse(persisted.result).bugRaw, 70);
  assert.equal(fs.existsSync(job.archive_path), false, "Staging copy should be cleaned up after grading");
  assert.equal(fs.existsSync(path.join(artifactDir, `${submissionId}.zip`)), true, "Private archive must remain intact");

  // 7. BROKEN starter (exit 10 must STILL score validly).
  const brokenResult = await runDockerGrade(brokenArchive, randomUUID());
  assert.equal(brokenResult.schemaVersion, 1);
  assert.equal(brokenResult.ok, false);
  for (const bugId of r2BugIds) assert.equal(brokenResult.bugs[bugId], false, `Expected ${bugId} to fail on broken starter`);
  const brokenScore = scoreGraderResult(brokenResult, 0);
  assert.equal(brokenScore.bugRaw, 0);
  assert.equal(brokenScore.points, 0);

  // 8. PARTIAL fix (6/8 fixed, 2 hints redeemed).
  const partialResult = await runDockerGrade(partialArchive, randomUUID());
  assert.equal(partialResult.schemaVersion, 1);
  assert.equal(partialResult.ok, false);
  assert.equal(partialResult.bugs["embedding-normalization"], false);
  assert.equal(partialResult.bugs["poisoned-document"], false);
  for (const id of ["stale-index", "case-filter", "embedding-prefix", "token-truncation", "invalid-overlap", "document-mapping"]) {
    assert.equal(partialResult.bugs[id], true, `Expected ${id} to pass on partial archive`);
  }
  const partialScore = scoreGraderResult(partialResult, 2);
  assert.equal(partialScore.bugRaw, 44);
  assert.equal(partialScore.hintPenalty, 6);
  assert.equal(partialScore.points, partialScore.raw / 5);

  // 9. Missing archive fails before Docker launch as organizer-infrastructure.
  const missing = path.join(scratch, "missing archive.zip");
  await assert.rejects(
    () => runDockerGrade(missing, randomUUID()),
    error => error.classification === "organizer-infrastructure" && error.code === "ARCHIVE_UNAVAILABLE"
  );

  // 10. Corrupt ZIP fails as participant-archive (not mount failure).
  const corrupt = path.join(scratch, "corrupt archive.zip");
  fs.writeFileSync(corrupt, "not a valid zip");
  await assert.rejects(
    () => runDockerGrade(corrupt, randomUUID()),
    error => error.classification === "participant-archive"
  );

  console.log(JSON.stringify({
    status: "REAL_SEPARATED_DOCKER_INTEGRATION_OK",
    mode,
    reference: { baselineRecall: refResult.baselineRecall, submissionRecall: refResult.submissionRecall, bugRaw: refScore.bugRaw, gainRaw: refScore.gainRaw, points: refScore.points },
    broken: { baselineRecall: brokenResult.baselineRecall, submissionRecall: brokenResult.submissionRecall, bugRaw: brokenScore.bugRaw, points: brokenScore.points },
    partial: { baselineRecall: partialResult.baselineRecall, submissionRecall: partialResult.submissionRecall, bugRaw: partialScore.bugRaw, gainRaw: partialScore.gainRaw, hintPenalty: partialScore.hintPenalty, raw: partialScore.raw, points: partialScore.points }
  }));
} finally {
  database.close();
}
'@
    $nodeScriptPath = Join-Path $scratch "run-real-docker-integration.mjs"
    Set-Content -LiteralPath $nodeScriptPath -Value $nodeScript -Encoding UTF8
    & node $nodeScriptPath
    if ($LASTEXITCODE -ne 0) { throw "Real Docker Node.js integration test failed." }
  } finally {
    Pop-Location
    $env:RAGTRON_R2_VARIANT_SECRET = $previousSecret
    Remove-Item Env:R2_SMOKE_SCRATCH -ErrorAction SilentlyContinue
    Remove-Item Env:R2_SMOKE_IMAGE -ErrorAction SilentlyContinue
    Remove-Item Env:R2_SMOKE_MODE -ErrorAction SilentlyContinue
    Remove-Item Env:R2_SMOKE_HIDDEN_TESTS -ErrorAction SilentlyContinue
    Remove-Item Env:R2_SMOKE_REPO -ErrorAction SilentlyContinue
  }
} finally {
  $leftover = & $Docker ps -a --filter "name=ragtron-r2-" --format "{{.Names}}" 2>$null
  if ($leftover) {
    foreach ($name in $leftover) {
      & $Docker rm -f $name *> $null
    }
  }
  if (Test-Path -LiteralPath $scratch) {
    Remove-Item -LiteralPath $scratch -Recurse -Force
  }
}
