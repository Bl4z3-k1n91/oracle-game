import { execFile } from "node:child_process";
import { database, transaction } from "../../db/sqlite.js";
import { completeR3Submission, r3DataDirectory } from "./round-three.js";

function pythonCommand() {
  return process.env.RAGTRON_PYTHON || (process.platform === "win32" ? "python" : "python3");
}

function claim() {
  return transaction(() => {
    const job = database.prepare("SELECT id,artifact_path FROM ragtron_r3_submissions WHERE status='queued' ORDER BY created_at,id LIMIT 1").get();
    if (job) database.prepare("UPDATE ragtron_r3_submissions SET status='grading',updated_at=? WHERE id=?").run(Date.now(), job.id);
    return job;
  });
}

export function gradeR3(path) {
  const args = ["-m", "ragtron.grade_r3", "--data", r3DataDirectory(), "--submission", path];
  if (process.env.RAGTRON_R3_IMAGE) args.push("--image", process.env.RAGTRON_R3_IMAGE);
  return new Promise((resolve, reject) => execFile(pythonCommand(), args, { timeout: 50000, maxBuffer: 64 * 1024, windowsHide: true }, (error, stdout) => {
    try {
      const result = JSON.parse(stdout.trim());
      if (!error) return resolve(result);
    } catch {}
    reject(error || new Error("R3 grader failed"));
  }));
}

export async function processNextR3Job(grade = gradeR3) {
  const job = claim();
  if (!job) return null;
  try {
    const result = await grade(job.artifact_path);
    return completeR3Submission(job.id, { score: result.f1, payload: { precision: result.precision, recall: result.recall, f1: result.f1, totalClaims: result.totalClaims } });
  } catch {
    return completeR3Submission(job.id, { failed: true });
  }
}

export function startR3Worker() {
  // Recover interrupted jobs from an unexpected server restart.
  database.prepare("UPDATE ragtron_r3_submissions SET status='queued', updated_at=? WHERE status='grading'").run(Date.now());
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try { await processNextR3Job(); } finally { busy = false; }
  };
  const timer = setInterval(() => void tick(), 1000);
  timer.unref();
}
