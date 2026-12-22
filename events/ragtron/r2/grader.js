import { execFile, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { database, logActivity, transaction } from "../../../db/sqlite.js";
import { scoreGraderResult } from "./scoring.js";
import { verifyStarterOverlay } from "./overlay.js";

const leaseDurationMs = 60_000;
const readinessCacheMs = 5_000;
let readinessProbe = defaultReadinessProbe;
let readinessCache = null;

function configuredGraderImage() { return process.env.RAGTRON_R2_GRADER_IMAGE || "ragtron-r2-grader:1.0.0"; }
function defaultReadinessProbe() {
  try {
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
  const args = [
    "run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--user", "65534:65534", "--cpus", "1", "--memory", "768m", "--pids-limit", "64",
    "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m,mode=1777", "--tmpfs", "/workspace:rw,noexec,nosuid,size=16m,uid=65534,gid=65534,mode=700",
  ];
  if (containerName) args.push("--name", containerName);
  args.push("--mount", `type=bind,src=${archivePath},dst=/input/submission.zip,readonly`, graderImage);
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

export function cleanupStaleR2Containers() {
  try {
    const output = execFileSync("docker", ["ps", "-a", "--filter", "name=ragtron-r2-", "--format", "{{.Names}}"], { timeout: 5_000, encoding: "utf8", windowsHide: true });
    const names = output.trim().split(/\r?\n/).filter(Boolean);
    for (const name of names) killContainer(name);
    return names.length;
  } catch {
    return 0;
  }
}

export function runDockerGrade(archivePath, jobId = null) {
  const containerName = jobId ? containerNameForJob(jobId) : null;
  return new Promise((resolve, reject) => {
    execFile("docker", dockerArguments(archivePath, configuredGraderImage(), jobId, containerName), { timeout: 45_000, maxBuffer: 64 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (containerName) killContainer(containerName);
      const finalLine = stdout.trim().split(/\r?\n/).filter(Boolean).at(-1);
      try {
        const result = JSON.parse(finalLine || "{}");
        if (!error && typeof result.ok === "boolean") return resolve(result);
      } catch {}
      reject(Object.assign(new Error("Round 2 grader failed."), { cause: error, detail: String(stderr || stdout).slice(0, 1024) }));
    });
  });
}

export function claimNextR2Job(now = Date.now()) {
  return transaction(() => {
    const job = database.prepare(`SELECT id, archive_path, room_pin, player_name FROM ragtron_r2_artifacts WHERE status = 'queued' OR (status = 'grading' AND (lease_expires_at IS NULL OR lease_expires_at <= ?)) ORDER BY CASE status WHEN 'queued' THEN 0 ELSE 1 END, created_at, id LIMIT 1`).get(now);
    if (!job) return null;
    const leaseToken = crypto.randomUUID();
    const claim = database.prepare(`UPDATE ragtron_r2_artifacts SET status = 'grading', lease_token = ?, lease_expires_at = ?, attempt_count = attempt_count + 1, updated_at = ? WHERE id = ? AND (status = 'queued' OR (status = 'grading' AND (lease_expires_at IS NULL OR lease_expires_at <= ?)))`).run(leaseToken, now + leaseDurationMs, now, job.id, now);
    return claim.changes === 1 ? { ...job, leaseToken } : null;
  });
}

function resumeBlockedR2Jobs(now = Date.now()) {
  return transaction(() => {
    const jobs = database.prepare("SELECT id, room_pin, player_name FROM ragtron_r2_artifacts WHERE status='blocked' AND failure_classification='organizer-infrastructure'").all();
    for (const job of jobs) {
      database.prepare("UPDATE ragtron_r2_artifacts SET status='queued', failure_classification=NULL, updated_at=? WHERE id=? AND status='blocked'").run(now, job.id);
      logActivity(job.room_pin, job.player_name, "r2_grading_resumed", { submissionId: job.id });
    }
    return jobs.length;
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

export function completeR2Job(job, status, result, now = Date.now(), failureClassification = null) {
  const update = database.prepare("UPDATE ragtron_r2_artifacts SET status = ?, result = ?, lease_token = NULL, lease_expires_at = NULL, failure_classification = ?, updated_at = ? WHERE id = ? AND status = 'grading' AND lease_token = ?").run(status, JSON.stringify(result), failureClassification, now, job.id, job.leaseToken);
  if (update.changes === 1 && status === 'graded') {
    try {
      const stagingDir = job.archive_path.replace('/submission.zip', '');
      fs.rmSync(stagingDir, { recursive: true, force: true });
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
  try {
    const result = await grade(job.archive_path, job.id);
    const hints = database.prepare("SELECT COUNT(*) AS count FROM ragtron_r2_hints WHERE room_pin=(SELECT room_pin FROM ragtron_r2_artifacts WHERE id=?) AND player_name=(SELECT player_name FROM ragtron_r2_artifacts WHERE id=?)").get(job.id, job.id).count;
    const scored = scoreGraderResult(result, hints);
    if (!completeR2Job(job, "graded", scored)) return { id: job.id, status: "lease-lost" };
    return { id: job.id, status: "graded", result: scored };
  } catch (error) {
    console.error(`RAGtron Round 2 grader failed on ${job.id}: ${error.cause?.code || error.name}`);
    const infrastructureUnavailable = !isR2GraderReady();
    const status = infrastructureUnavailable ? "blocked" : "failed";
    const classification = infrastructureUnavailable ? "organizer-infrastructure" : "participant-runtime";
    if (!completeR2Job(job, status, { error: infrastructureUnavailable ? "grader-unavailable" : "grading-failed" }, Date.now(), classification)) return { id: job.id, status: "lease-lost" };
    const artifact = database.prepare("SELECT room_pin, player_name FROM ragtron_r2_artifacts WHERE id=?").get(job.id);
    logActivity(artifact.room_pin, artifact.player_name, infrastructureUnavailable ? "r2_grading_blocked" : "r2_grading_failed", { submissionId: job.id, ...(infrastructureUnavailable ? { reason: "grader-unavailable" } : {}) });
    return { id: job.id, status };
  }
}
export function startR2Worker() {
  cleanupStaleR2Containers();
  let running = false;
  const tick = async () => {
    if (running) return; running = true;
    try { await processNextR2Job(); } finally { running = false; }
  };
  const timer = setInterval(() => void tick(), 1_000);
  timer.unref();
}
