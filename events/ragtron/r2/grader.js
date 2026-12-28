import { execFile, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { database, logActivity, transaction } from "../../../db/sqlite.js";
import { getStagingRoot } from "./intake.js";
import { scoreGraderResult, validateGraderResult } from "./scoring.js";
import { verifyStarterOverlay } from "./overlay.js";

const leaseDurationMs = 150_000;
const readinessCacheMs = 5_000;
const evalConfigVersion = "r2-eval-v1";
const windowsDrivePattern = /^[A-Za-z]:[\\/]/;
const uncPattern = /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+/;
const dockerInfrastructurePattern = /invalid mount config|bind source path does not exist|mounts denied|error response from daemon|cannot connect to the docker daemon|permission denied while trying to connect|file sharing|overall grading deadline exceeded|failed to become ready within startup timeout|sandbox image unavailable locally/i;
let readinessProbe = defaultReadinessProbe;
let readinessCache = null;
let workerTimer = null;
let workerStopping = false;

function positiveIntEnv(name, fallback) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number.parseInt(raw, 10);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

export function maxConcurrentGradingJobs() {
  return positiveIntEnv("RAGTRON_R2_MAX_CONCURRENT_GRADING_JOBS", 2);
}

export function maxRetryAttempts() {
  return positiveIntEnv("RAGTRON_R2_MAX_RETRIES", 3);
}

export function configuredTimeouts() {
  return {
    sandboxStartTimeoutMs: positiveIntEnv("RAGTRON_R2_SANDBOX_START_TIMEOUT_MS", 20_000),
    sandboxReadyTimeoutMs: positiveIntEnv("RAGTRON_R2_SANDBOX_READY_TIMEOUT_MS", 15_000),
    rpcWallTimeoutMs: positiveIntEnv("RAGTRON_R2_RPC_WALL_TIMEOUT_MS", 8_000),
    rpcCpuSeconds: positiveIntEnv("RAGTRON_R2_RPC_CPU_SECONDS", 4),
    jobTimeoutMs: positiveIntEnv("RAGTRON_R2_JOB_TIMEOUT_MS", 120_000),
  };
}

export function isProductionR2Mode() {
  return process.env.NODE_ENV === "production" || process.env.RAGTRON_R2_PRODUCTION === "1";
}

export function validateR2ProductionConfig({ checkDocker = true } = {}) {
  const errors = [];
  const warnings = [];
  const production = isProductionR2Mode();
  const mode = process.env.RAGTRON_R2_GRADER_MODE || (process.env.RAGTRON_R2_HIDDEN_TESTS_DIR ? "separated" : "legacy");
  const sandboxMode = process.env.RAGTRON_R2_SANDBOX_MODE || "per-check";
  const hiddenTestsDir = process.env.RAGTRON_R2_HIDDEN_TESTS_DIR || "";
  const sandboxImage = configuredSandboxImage();
  const secret = process.env.RAGTRON_R2_VARIANT_SECRET || "";

  if (production && mode !== "separated") {
    errors.push("RAGTRON_R2_GRADER_MODE must be 'separated' in production (legacy fallback is forbidden).");
  }
  if (production && sandboxMode !== "per-check") {
    errors.push("RAGTRON_R2_SANDBOX_MODE must be 'per-check' in production (per-job mode is forbidden).");
  }
  if (sandboxMode !== "per-check" && sandboxMode !== "per-job") {
    errors.push(`Unsupported RAGTRON_R2_SANDBOX_MODE: ${sandboxMode}`);
  }
  if (production || mode === "separated") {
    if (!hiddenTestsDir || !fs.existsSync(hiddenTestsDir) || !fs.statSync(hiddenTestsDir).isDirectory()) {
      errors.push("RAGTRON_R2_HIDDEN_TESTS_DIR must point to an existing trusted hidden-tests directory.");
    }
    if (production && Buffer.byteLength(secret) < 16) {
      errors.push("RAGTRON_R2_VARIANT_SECRET must be configured with at least 16 bytes in production.");
    }
    if (checkDocker) {
      try {
        execFileSync("docker", ["image", "inspect", sandboxImage], { timeout: 5_000, stdio: "ignore", windowsHide: true });
      } catch {
        errors.push(`Sandbox image is not available locally: ${sandboxImage}`);
      }
    }
  } else {
    warnings.push("Running in legacy non-production grader mode; set RAGTRON_R2_GRADER_MODE=separated for production.");
  }

  return {
    ok: errors.length === 0,
    production,
    mode,
    sandboxMode,
    sandboxImage,
    hiddenTestsDir,
    maxConcurrent: maxConcurrentGradingJobs(),
    errors,
    warnings,
  };
}

function infrastructureError(message, code = "ARCHIVE_UNAVAILABLE", cause = undefined) {
  return Object.assign(new Error(message), { code, classification: "organizer-infrastructure", cause });
}

export function isAbsoluteArchivePath(archivePath) {
  if (typeof archivePath !== "string" || !archivePath || /[\0\r\n]/.test(archivePath)) return false;
  return archivePath.startsWith("/") || windowsDrivePattern.test(archivePath) || uncPattern.test(archivePath);
}

export function normalizeDockerMountSource(archivePath) {
  if (typeof archivePath !== "string" || !archivePath.trim() || /[\0\r\n]/.test(archivePath)) {
    throw infrastructureError("Round 2 archive path is invalid.", "ARCHIVE_PATH_INVALID");
  }
  if (!isAbsoluteArchivePath(archivePath)) {
    throw infrastructureError(`Round 2 archive path must be absolute: ${archivePath}`, "ARCHIVE_PATH_NOT_ABSOLUTE");
  }
  let normalized;
  if (windowsDrivePattern.test(archivePath)) {
    const converted = archivePath.replaceAll("\\", "/");
    const drive = converted.slice(0, 2);
    const rest = path.posix.normalize("/" + converted.slice(2));
    normalized = `${drive}${rest}`;
  } else if (uncPattern.test(archivePath)) {
    const converted = archivePath.replaceAll("\\", "/").replace(/^\/+/, "");
    normalized = `//${converted.replace(/\/{2,}/g, "/")}`;
  } else {
    normalized = path.posix.normalize(archivePath.replaceAll("\\", "/"));
  }
  if (!normalized || normalized.endsWith("/")) {
    throw infrastructureError(`Round 2 archive path must point to a file: ${archivePath}`, "ARCHIVE_PATH_INVALID");
  }
  return normalized;
}

export function validateArchivePathForMount(archivePath) {
  const normalized = normalizeDockerMountSource(archivePath);
  const resolved = path.resolve(archivePath);
  let stats;
  try {
    stats = fs.statSync(resolved);
  } catch (error) {
    throw infrastructureError(`Round 2 submission archive is missing or inaccessible: ${resolved}`, "ARCHIVE_UNAVAILABLE", error);
  }
  if (!stats.isFile()) {
    throw infrastructureError(`Round 2 submission archive is not a regular file: ${resolved}`, "ARCHIVE_NOT_REGULAR_FILE");
  }
  try {
    fs.accessSync(resolved, fs.constants.R_OK);
  } catch (error) {
    throw infrastructureError(`Round 2 submission archive is not readable: ${resolved}`, "ARCHIVE_UNREADABLE", error);
  }
  return normalized;
}

function formatMountSource(source) {
  if (source.includes(",")) return `src="${source.replaceAll('"', '""')}"`;
  return `src=${source}`;
}

export function cleanupStagingDirectory(archivePath, stagingRoot = getStagingRoot()) {
  if (typeof archivePath !== "string" || !archivePath || !isAbsoluteArchivePath(archivePath)) return false;
  if (path.basename(archivePath) !== "submission.zip") return false;
  const resolvedRoot = path.resolve(stagingRoot);
  const resolvedArchive = path.resolve(archivePath);
  const stagingDir = path.dirname(resolvedArchive);
  const relative = path.relative(resolvedRoot, stagingDir);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return false;
  fs.rmSync(stagingDir, { recursive: true, force: true });
  return true;
}

export function classifyGraderFailure(error, stdout = "", stderr = "") {
  if (error?.classification) return error.classification;
  const finalLine = String(stdout || "").trim().split(/\r?\n/).filter(Boolean).at(-1);
  if (finalLine) {
    try {
      const parsed = JSON.parse(finalLine);
      if (parsed.errorKind === "mount-unavailable" || parsed.errorKind === "grader-misconfigured" || parsed.archiveError === "archive is unavailable") {
        return "organizer-infrastructure";
      }
      if (parsed.errorKind === "invalid-archive" || typeof parsed.archiveError === "string") {
        return "participant-archive";
      }
    } catch {}
  }
  if (error?.code === "ENOENT" || error?.code === "EACCES") return "organizer-infrastructure";
  if (dockerInfrastructurePattern.test(String(stderr || ""))) return "organizer-infrastructure";
  return "participant-runtime";
}

function configuredGraderImage() { return process.env.RAGTRON_R2_GRADER_IMAGE || "ragtron-r2-grader:1.0.0"; }
export function configuredSandboxImage() { return process.env.RAGTRON_R2_SANDBOX_IMAGE || "ragtron-r2-sandbox:1.0.0"; }
function configuredHiddenTestsDir() { return process.env.RAGTRON_R2_HIDDEN_TESTS_DIR || ""; }
function configuredSandboxMode() { return process.env.RAGTRON_R2_SANDBOX_MODE === "per-job" ? "per-job" : "per-check"; }
function isSeparatedMode() { return process.env.RAGTRON_R2_GRADER_MODE === "separated" || Boolean(configuredHiddenTestsDir()); }
function pythonCommand() { return process.env.RAGTRON_PYTHON || (process.platform === "win32" ? "python" : "python3"); }

function defaultReadinessProbe() {
  try {
    if (isProductionR2Mode()) {
      return validateR2ProductionConfig({ checkDocker: true }).ok;
    }
    if (isSeparatedMode()) {
      const hiddenDir = configuredHiddenTestsDir();
      if (!hiddenDir || !fs.existsSync(hiddenDir) || !fs.statSync(hiddenDir).isDirectory()) return false;
      execFileSync("docker", ["image", "inspect", configuredSandboxImage()], { timeout: 5_000, stdio: "ignore", windowsHide: true });
      return true;
    }
    execFileSync("docker", ["image", "inspect", configuredGraderImage()], { timeout: 5_000, stdio: "ignore", windowsHide: true });
    return true;
  } catch {
    return false;
  }
}
export function isR2GraderReady(now = Date.now()) {
  if (readinessCache && readinessCache.expiresAt > now) return readinessCache.ready;
  const ready = readinessProbe();
  readinessCache = { ready, expiresAt: now + readinessCacheMs };
  return ready;
}
export function setR2GraderReadinessProbeForTests(probe) {
  readinessProbe = probe;
  readinessCache = null;
}

export function dockerArguments(archivePath, graderImage = configuredGraderImage(), jobId = null, containerName = null) {
  const source = normalizeDockerMountSource(archivePath);
  const args = [
    "run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--user", "65534:65534", "--cpus", "1", "--memory", "768m", "--pids-limit", "64",
    "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m,mode=1777", "--tmpfs", "/workspace:rw,noexec,nosuid,size=16m,uid=65534,gid=65534,mode=700",
  ];
  if (containerName) args.push("--name", containerName);
  args.push("--mount", `type=bind,${formatMountSource(source)},dst=/input/submission.zip,readonly`, graderImage);
  return args;
}

function containerNameForJob(jobId) {
  const short = crypto.randomUUID().slice(0, 8);
  return `ragtron-r2-${jobId}-${short}`;
}

function killContainer(containerName) {
  try {
    execFileSync("docker", ["rm", "-f", containerName], { timeout: 5_000, stdio: "ignore", windowsHide: true });
  } catch {}
}

export function isContainerProtectedByActiveLease(containerName, activeJobIds = []) {
  if (typeof containerName !== "string" || !containerName) return false;
  for (const jobId of activeJobIds) {
    const prefix = String(jobId).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24);
    if (!prefix) continue;
    if (containerName.startsWith(`ragtron-r2-sbx-${prefix}-`) || containerName.startsWith(`ragtron-r2-${prefix}-`)) {
      return true;
    }
  }
  return false;
}

export function cleanupStaleR2Containers({
  now = Date.now(),
  listContainers = () => {
    const output = execFileSync("docker", ["ps", "-a", "--filter", "name=ragtron-r2-", "--format", "{{.Names}}"], { timeout: 5_000, encoding: "utf8", windowsHide: true });
    return output.trim().split(/\r?\n/).filter(Boolean);
  },
  removeContainer = killContainer
} = {}) {
  try {
    const names = listContainers();
    if (!names.length) return 0;
    const activeIds = database.prepare(
      "SELECT id FROM ragtron_r2_artifacts WHERE status = 'grading' AND lease_expires_at > ?"
    ).all(now).map(row => row.id);
    let removed = 0;
    for (const name of names) {
      if (isContainerProtectedByActiveLease(name, activeIds)) continue;
      removeContainer(name);
      removed += 1;
    }
    return removed;
  } catch {
    return 0;
  }
}

export function sandboxDockerArguments(archivePath, sandboxImage = configuredSandboxImage(), containerName = null) {
  const source = normalizeDockerMountSource(archivePath);
  const args = [
    "run", "--rm", "-i", "--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--user", "65534:65534", "--cpus", "1", "--memory", "768m", "--pids-limit", "64",
    "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m,mode=1777", "--tmpfs", "/workspace:rw,noexec,nosuid,size=16m,uid=65534,gid=65534,mode=700",
  ];
  if (containerName) args.push("--name", containerName);
  args.push("--mount", `type=bind,${formatMountSource(source)},dst=/input/submission.zip,readonly`, sandboxImage);
  return args;
}

export function runSeparatedGrade(archivePath, jobId = null, options = {}) {
  const timeouts = configuredTimeouts();
  const hiddenTestsDir = options.hiddenTestsDir ?? configuredHiddenTestsDir();
  const sandboxImage = options.sandboxImage ?? configuredSandboxImage();
  const mode = options.mode ?? configuredSandboxMode();
  const startTimeout = options.startTimeout ?? Math.max(1, timeouts.sandboxStartTimeoutMs / 1000);
  const readyTimeout = options.readyTimeout ?? Math.max(1, timeouts.sandboxReadyTimeoutMs / 1000);
  const callTimeout = options.callTimeout ?? Math.max(1, timeouts.rpcWallTimeoutMs / 1000);
  const cpuLimit = options.cpuLimit ?? timeouts.rpcCpuSeconds;
  const jobTimeout = options.jobTimeout ?? Math.max(1, timeouts.jobTimeoutMs / 1000);
  if (isProductionR2Mode() && mode !== "per-check") {
    return Promise.reject(infrastructureError("per-job sandbox mode is forbidden in production; use per-check.", "PER_JOB_FORBIDDEN_IN_PRODUCTION"));
  }
  try {
    validateArchivePathForMount(archivePath);
  } catch (error) {
    return Promise.reject(error);
  }
  if (!hiddenTestsDir || !fs.existsSync(hiddenTestsDir) || !fs.statSync(hiddenTestsDir).isDirectory()) {
    return Promise.reject(infrastructureError("Round 2 hidden tests directory is not configured or unavailable.", "HIDDEN_TESTS_UNAVAILABLE"));
  }
  const args = [
    "-m", "ragtron.r2.trusted_evaluator",
    "--archive", path.resolve(archivePath),
    "--hidden-tests", path.resolve(hiddenTestsDir),
    "--sandbox-image", sandboxImage,
    "--mode", mode,
    "--job-id", String(jobId || "job"),
    "--start-timeout", String(startTimeout),
    "--ready-timeout", String(readyTimeout),
    "--call-timeout", String(callTimeout),
    "--cpu-limit", String(cpuLimit),
    "--job-timeout", String(jobTimeout),
  ];
  const cwd = options.cwd ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  return new Promise((resolve, reject) => {
    execFile(pythonCommand(), args, { cwd, timeout: Math.ceil((jobTimeout + 20) * 1000), maxBuffer: 64 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      const finalLine = String(stdout || "").trim().split(/\r?\n/).filter(Boolean).at(-1);
      let parsed = null;
      try {
        parsed = JSON.parse(finalLine || "{}");
      } catch {}
      const exitCode = error ? error.code : 0;
      if (exitCode === 0 || exitCode === 10) {
        try {
          const validated = validateGraderResult(parsed, { requireSchemaVersion: true, requireRunMetadata: true });
          return resolve(validated);
        } catch (schemaError) {
          return reject(Object.assign(new Error("Round 2 trusted evaluator returned invalid result schema."), {
            cause: schemaError,
            code: "GRADER_INVALID_OUTPUT",
            classification: "organizer-infrastructure",
            exitCode,
            archiveError: null,
            detail: String(stderr || stdout).slice(0, 1024)
          }));
        }
      }
      const classification = classifyGraderFailure(error, stdout, stderr);
      const message = classification === "organizer-infrastructure"
        ? (parsed?.archiveError || "Round 2 sandbox or trusted evaluator infrastructure failed.")
        : classification === "participant-archive"
          ? (parsed?.archiveError || "Round 2 submission archive failed validation inside the evaluator.")
          : "Round 2 trusted evaluator failed.";
      reject(Object.assign(new Error(message), {
        cause: error,
        classification,
        exitCode: exitCode ?? null,
        archiveError: parsed?.archiveError || null,
        detail: String(stderr || stdout).slice(0, 1024)
      }));
    });
  });
}

export function runDockerGrade(archivePath, jobId = null, graderImage = configuredGraderImage()) {
  if (isProductionR2Mode()) {
    if (!isSeparatedMode()) {
      return Promise.reject(infrastructureError("Production grading requires RAGTRON_R2_GRADER_MODE=separated.", "LEGACY_MODE_FORBIDDEN_IN_PRODUCTION"));
    }
    if (graderImage !== undefined && graderImage !== configuredGraderImage() && graderImage !== configuredSandboxImage()) {
      return Promise.reject(infrastructureError("Legacy or custom grader images are forbidden in production separated mode.", "LEGACY_MODE_FORBIDDEN_IN_PRODUCTION"));
    }
    return runSeparatedGrade(archivePath, jobId);
  }
  if (isSeparatedMode() && graderImage === configuredGraderImage()) {
    return runSeparatedGrade(archivePath, jobId);
  }
  let args;
  try {
    validateArchivePathForMount(archivePath);
    const containerName = jobId ? containerNameForJob(jobId) : null;
    args = dockerArguments(archivePath, graderImage, jobId, containerName);
  } catch (error) {
    return Promise.reject(error);
  }
  const nameIdx = args.indexOf("--name");
  const containerName = nameIdx >= 0 ? args[nameIdx + 1] : null;
  return new Promise((resolve, reject) => {
    execFile("docker", args, { timeout: 45_000, maxBuffer: 64 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (containerName) killContainer(containerName);
      const finalLine = stdout.trim().split(/\r?\n/).filter(Boolean).at(-1);
      let parsed = null;
      try {
        parsed = JSON.parse(finalLine || "{}");
      } catch {}
      const exitCode = error ? error.code : 0;
      // Exit code 0 = all hidden checks passed; exit code 10 = valid grading run with some checks failing.
      if (exitCode === 0 || exitCode === 10) {
        try {
          const validated = validateGraderResult(parsed, { requireSchemaVersion: true, requireRunMetadata: true });
          return resolve(validated);
        } catch (schemaError) {
          return reject(Object.assign(new Error("Round 2 grader returned invalid result schema."), {
            cause: schemaError,
            code: "GRADER_INVALID_OUTPUT",
            classification: "organizer-infrastructure",
            exitCode,
            archiveError: null,
            detail: String(stderr || stdout).slice(0, 1024)
          }));
        }
      }
      const classification = classifyGraderFailure(error, stdout, stderr);
      const message = classification === "organizer-infrastructure"
        ? (parsed?.archiveError || "Round 2 grading mount or Docker infrastructure failed.")
        : classification === "participant-archive"
          ? (parsed?.archiveError || "Round 2 submission archive failed validation inside the grader.")
          : "Round 2 grader failed.";
      reject(Object.assign(new Error(message), {
        cause: error,
        classification,
        exitCode: exitCode ?? null,
        archiveError: parsed?.archiveError || null,
        detail: String(stderr || stdout).slice(0, 1024)
      }));
    });
  });
}

export function claimNextR2Job(now = Date.now()) {
  return transaction(() => {
    const active = database.prepare("SELECT COUNT(*) AS count FROM ragtron_r2_artifacts WHERE status = 'grading' AND lease_expires_at > ?").get(now).count;
    if (active >= maxConcurrentGradingJobs()) return null;

    // Fair scheduling: prefer teams with fewer active grading jobs, then FIFO by created_at/id.
    const job = database.prepare(`
      SELECT a.id, a.archive_path, a.room_pin, a.player_name, a.attempt_count, a.created_at
      FROM ragtron_r2_artifacts AS a
      WHERE a.status = 'queued'
         OR (a.status = 'retryable' AND (a.next_retry_at IS NULL OR a.next_retry_at <= ?))
         OR (a.status = 'grading' AND (a.lease_expires_at IS NULL OR a.lease_expires_at <= ?))
      ORDER BY
        (SELECT COUNT(*) FROM ragtron_r2_artifacts AS b
          WHERE b.room_pin = a.room_pin AND b.player_name = a.player_name
            AND b.status = 'grading' AND b.lease_expires_at > ?) ASC,
        CASE a.status WHEN 'queued' THEN 0 WHEN 'retryable' THEN 1 ELSE 2 END ASC,
        a.created_at ASC,
        a.id ASC
      LIMIT 1
    `).get(now, now, now);
    if (!job) return null;
    const leaseToken = crypto.randomUUID();
    const claim = database.prepare(`
      UPDATE ragtron_r2_artifacts
      SET status = 'grading', lease_token = ?, lease_expires_at = ?, last_heartbeat_at = ?,
          attempt_count = attempt_count + 1, next_retry_at = NULL,
          grader_version = COALESCE(grader_version, '1.0.0'),
          scorer_version = COALESCE(scorer_version, '1.0.0'),
          eval_config_version = COALESCE(eval_config_version, ?),
          updated_at = ?
      WHERE id = ?
        AND (status = 'queued'
          OR (status = 'retryable' AND (next_retry_at IS NULL OR next_retry_at <= ?))
          OR (status = 'grading' AND (lease_expires_at IS NULL OR lease_expires_at <= ?)))
    `).run(leaseToken, now + leaseDurationMs, now, evalConfigVersion, now, job.id, now, now);
    return claim.changes === 1 ? { ...job, attempt_count: (job.attempt_count || 0) + 1, leaseToken, queueWaitMs: Math.max(0, now - (job.created_at || now)) } : null;
  });
}

export function heartbeatR2Job(job, now = Date.now()) {
  const res = database.prepare("UPDATE ragtron_r2_artifacts SET lease_expires_at = ?, last_heartbeat_at = ?, updated_at = ? WHERE id = ? AND status = 'grading' AND lease_token = ?")
    .run(now + leaseDurationMs, now, now, job.id, job.leaseToken);
  return res.changes === 1;
}

export function getR2QueueStats(now = Date.now()) {
  const rows = database.prepare("SELECT status, COUNT(*) AS count FROM ragtron_r2_artifacts GROUP BY status").all();
  const byStatus = Object.fromEntries(rows.map(row => [row.status, row.count]));
  const active = database.prepare("SELECT COUNT(*) AS count FROM ragtron_r2_artifacts WHERE status = 'grading' AND lease_expires_at > ?").get(now).count;
  return {
    active,
    maxConcurrent: maxConcurrentGradingJobs(),
    queued: byStatus.queued || 0,
    retryable: byStatus.retryable || 0,
    blocked: byStatus.blocked || 0,
    graded: byStatus.graded || 0,
    failed: byStatus.failed || 0,
  };
}

function resumeBlockedR2Jobs(now = Date.now()) {
  // Only auto-resume transient grader-unavailable blocks. Permanent missing-artifact,
  // config-error, and retry-exhausted jobs require explicit administrator requeue.
  return transaction(() => {
    const jobs = database.prepare("SELECT id, room_pin, player_name FROM ragtron_r2_artifacts WHERE status='blocked' AND failure_classification='organizer-infrastructure'").all();
    for (const job of jobs) {
      database.prepare("UPDATE ragtron_r2_artifacts SET status='queued', failure_classification=NULL, updated_at=? WHERE id=? AND status='blocked'").run(now, job.id);
      logActivity(job.room_pin, job.player_name, "r2_grading_resumed", { submissionId: job.id });
    }
    return jobs.length;
  });
}

export function requeueBlockedR2Job(submissionId, { actor = "host", now = Date.now() } = {}) {
  return transaction(() => {
    const job = database.prepare("SELECT id, room_pin, player_name, status, failure_classification FROM ragtron_r2_artifacts WHERE id=?").get(submissionId);
    if (!job || job.status !== "blocked") return false;
    const update = database.prepare(`
      UPDATE ragtron_r2_artifacts
      SET status='queued', failure_classification=NULL, attempt_count=0,
          next_retry_at=NULL, lease_token=NULL, lease_expires_at=NULL, updated_at=?
      WHERE id=? AND status='blocked'
    `).run(now, submissionId);
    if (update.changes === 1) {
      logActivity(job.room_pin, job.player_name, "r2_grading_admin_requeued", {
        submissionId,
        actor,
        previousClassification: job.failure_classification
      });
    }
    return update.changes === 1;
  });
}

function blockQueuedR2Job(now = Date.now()) {
  return transaction(() => {
    const job = database.prepare("SELECT id, room_pin, player_name FROM ragtron_r2_artifacts WHERE status='queued' ORDER BY created_at, id LIMIT 1").get();
    if (!job) return null;
    const update = database.prepare("UPDATE ragtron_r2_artifacts SET status='blocked', failure_classification='organizer-infrastructure', updated_at=? WHERE id=? AND status='queued'").run(now, job.id);
    if (update.changes) logActivity(job.room_pin, job.player_name, "r2_grading_blocked", { submissionId: job.id, reason: "grader-unavailable" });
    return update.changes ? job : null;
  });
}

export function completeR2Job(job, status, result, now = Date.now(), failureClassification = null, metadata = {}) {
  const metricsJson = metadata.metrics ? JSON.stringify(metadata.metrics) : null;
  const imageDigest = metadata.imageDigest || metadata.metrics?.image_digest || null;
  const nextRetryAt = metadata.nextRetryAt ?? null;
  const update = database.prepare(`
    UPDATE ragtron_r2_artifacts
    SET status = ?, result = ?, lease_token = NULL, lease_expires_at = NULL,
        failure_classification = ?, next_retry_at = ?,
        metrics = COALESCE(?, metrics),
        sandbox_image_digest = COALESCE(sandbox_image_digest, ?),
        updated_at = ?
    WHERE id = ? AND status = 'grading' AND lease_token = ?
  `).run(status, JSON.stringify(result), failureClassification, nextRetryAt, metricsJson, imageDigest, now, job.id, job.leaseToken);
  if (update.changes === 1 && (status === "graded" || status === "failed")) {
    try {
      cleanupStagingDirectory(job.archive_path);
    } catch {}
  }
  return update.changes === 1;
}

export async function processNextR2Job(grade = runDockerGrade) {
  if (!isR2GraderReady()) {
    const blocked = blockQueuedR2Job();
    return blocked ? { id: blocked.id, status: "blocked" } : null;
  }
  resumeBlockedR2Jobs();
  const job = claimNextR2Job();
  if (!job) return null;
  const hb = setInterval(() => { try { heartbeatR2Job(job); } catch {} }, 15_000);
  hb.unref?.();
  try {
    const result = await grade(job.archive_path, job.id);
    const hints = database.prepare("SELECT COUNT(*) AS count FROM ragtron_r2_hints WHERE room_pin=(SELECT room_pin FROM ragtron_r2_artifacts WHERE id=?) AND player_name=(SELECT player_name FROM ragtron_r2_artifacts WHERE id=?)").get(job.id, job.id).count;
    const scored = scoreGraderResult(result, hints);
    const metrics = result?.metrics ? { ...result.metrics, queue_wait_ms: job.queueWaitMs ?? 0, attempt_count: job.attempt_count ?? 1 } : null;
    if (!completeR2Job(job, "graded", scored, Date.now(), null, { metrics })) return { id: job.id, status: "lease-lost" };
    return { id: job.id, status: "graded", result: scored, metrics };
  } catch (error) {
    console.error(`RAGtron Round 2 grader failed on ${job.id}: ${error.cause?.code || error.code || error.name}`);
    const infrastructureUnavailable = error.classification === "organizer-infrastructure" || !isR2GraderReady();
    const attemptCount = job.attempt_count || 1;
    const isArtifactError = String(error.code || "").startsWith("ARCHIVE_");
    const isConfigError = ["HIDDEN_TESTS_UNAVAILABLE", "PER_JOB_FORBIDDEN_IN_PRODUCTION", "LEGACY_MODE_FORBIDDEN_IN_PRODUCTION"].includes(error.code);
    const permanentInfra = isArtifactError || isConfigError;
    const canRetry = infrastructureUnavailable
      && isR2GraderReady()
      && attemptCount < maxRetryAttempts()
      && !permanentInfra;
    const status = canRetry ? "retryable" : infrastructureUnavailable ? "blocked" : "failed";
    const classification = !infrastructureUnavailable
      ? (error.classification || "participant-runtime")
      : isArtifactError
        ? "organizer-artifact-missing"
        : isConfigError
          ? "organizer-config-error"
          : !canRetry && attemptCount >= maxRetryAttempts()
            ? "organizer-infrastructure-exhausted"
            : "organizer-infrastructure";
    const reason = infrastructureUnavailable
      ? (isArtifactError ? "archive-unavailable" : isConfigError ? "config-error" : "grader-unavailable")
      : classification === "participant-archive" ? "invalid-archive" : "grading-failed";
    const backoffMs = canRetry ? Math.min(30_000, 1_000 * (2 ** (attemptCount - 1))) : null;
    const nextRetryAt = backoffMs != null ? Date.now() + backoffMs : null;
    if (!completeR2Job(job, status, { error: reason }, Date.now(), classification, { nextRetryAt })) return { id: job.id, status: "lease-lost" };
    const artifact = database.prepare("SELECT room_pin, player_name FROM ragtron_r2_artifacts WHERE id=?").get(job.id);
    const event = canRetry ? "r2_grading_retry_scheduled" : infrastructureUnavailable ? "r2_grading_blocked" : "r2_grading_failed";
    logActivity(artifact.room_pin, artifact.player_name, event, { submissionId: job.id, reason, attemptCount });
    return { id: job.id, status };
  } finally {
    clearInterval(hb);
  }
}

export function stopR2Worker() {
  workerStopping = true;
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }
}

export function startR2Worker() {
  workerStopping = false;
  cleanupStaleR2Containers();
  const activeJobs = new Set();
  const tick = () => {
    if (workerStopping) return;
    const limit = maxConcurrentGradingJobs();
    while (activeJobs.size < limit) {
      const slot = Promise.resolve()
        .then(() => processNextR2Job())
        .catch(err => console.error("RAGtron Round 2 worker tick error:", err?.message || err));
      activeJobs.add(slot);
      slot.finally(() => activeJobs.delete(slot));
      // Break after spawning one per tick so SQLite claim serializes slots cleanly.
      break;
    }
  };
  workerTimer = setInterval(tick, 1_000);
  workerTimer.unref();
}
