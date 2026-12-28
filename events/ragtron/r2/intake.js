import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { database, logActivity, transaction } from "../../../db/sqlite.js";
import { fail } from "../../../core/rooms/access.js";
import { storeArchive } from "./artifacts.js";

const projectRoot = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const uuidV4Pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function getStagingRoot() {
  return path.resolve(process.env.RAGTRON_R2_STAGING_DIR || path.join(projectRoot, "temp", "artifacts", "staging"));
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function manifestSignature(manifest) {
  const secret = process.env.RAGTRON_R2_VARIANT_SECRET;
  if (!secret || Buffer.byteLength(secret) < 16) fail(503, "Round 2 organizer signing secret is not configured.");
  const payload = { ...manifest };
  delete payload.signature;
  return createHmac("sha256", secret).update(canonicalJson(payload)).digest("hex");
}

function verifyManifest(manifest, room, player) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
      manifest.room !== room || manifest.team !== player || typeof manifest.signature !== "string") {
    fail(409, "Kit manifest identity mismatch.");
  }
  const expected = manifestSignature(manifest);
  if (!/^[a-f0-9]{64}$/i.test(manifest.signature) || !timingSafeEqual(Buffer.from(manifest.signature, "hex"), Buffer.from(expected, "hex"))) {
    fail(409, "Kit manifest signature is invalid.");
  }
}

function stagingPath(submissionId) {
  if (typeof submissionId !== "string" || !uuidV4Pattern.test(submissionId)) {
    fail(400, "A UUID submission ID is required.");
  }
  const root = getStagingRoot();
  const dir = path.resolve(root, submissionId);
  const rel = path.relative(root, dir);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    fail(400, "Invalid staging path.");
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function stageArchiveForDocker(submissionId, privatePath) {
  const stagingDir = stagingPath(submissionId);
  const stagingFile = path.resolve(stagingDir, "submission.zip");
  fs.copyFileSync(privatePath, stagingFile);
  // Make the read-only staged copy readable by the unprivileged grader container UID (65534).
  try { fs.chmodSync(stagingFile, 0o644); } catch {}
  const stats = fs.statSync(stagingFile);
  if (!path.isAbsolute(stagingFile) || !stats.isFile()) {
    fail(500, "Failed to stage submission archive for grading.");
  }
  return stagingFile;
}

export function queueR2Archive({ room, player, submissionId, kind, archive }) {
  if (!["check", "final"].includes(kind)) fail(400, "Round 2 upload kind must be check or final.");
  const stored = storeArchive(submissionId, archive);
  let dockerStagingDir = null;
  try {
    return transaction(() => {
      const existing = database.prepare("SELECT room_pin, player_name, kind, archive_sha256, status FROM ragtron_r2_artifacts WHERE id = ?").get(submissionId);
      if (existing) {
        if (existing.room_pin !== room || existing.player_name !== player || existing.kind !== kind || existing.archive_sha256 !== stored.sha256) {
          fail(409, "Submission ID is already in use.");
        }
        return { id: submissionId, status: existing.status, idempotent: true };
      }
      verifyManifest(stored.manifest, room, player);
      // Bounded capacity sized for 33 teams x (8 checks + 1 final) = 297 submissions
      // plus headroom for synchronized 60s check waves and bounded retries.
      const maxQueueDepth = Math.max(1, Number.parseInt(process.env.RAGTRON_R2_MAX_QUEUE_DEPTH || "330", 10) || 330);
      const pending = database.prepare("SELECT COUNT(*) AS count FROM ragtron_r2_artifacts WHERE status IN ('queued','grading','retryable','blocked')").get().count;
      if (pending >= maxQueueDepth) {
        fail(503, "Round 2 grading queue is currently full. Please retry shortly.");
      }
      const now = Date.now();
      const dockerStagingPath = path.resolve(stageArchiveForDocker(submissionId, stored.path));
      dockerStagingDir = path.dirname(dockerStagingPath);
      const variantId = typeof stored.manifest.variantId === "string" ? stored.manifest.variantId : null;
      database.prepare(`
        INSERT INTO ragtron_r2_artifacts (id, room_pin, player_name, kind, archive_path, archive_sha256, archive_bytes,
          manifest_sha256, variant_id, grader_version, scorer_version, eval_config_version, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '1.0.0', '1.0.0', 'r2-eval-v1', 'queued', ?, ?)
      `).run(submissionId, room, player, kind, dockerStagingPath, stored.sha256, stored.bytes,
        createHash("sha256").update(canonicalJson(stored.manifest)).digest("hex"), variantId, now, now);
      logActivity(room, player, kind === "check" ? "r2_check_queued" : "r2_final_queued", { submissionId });
      return { id: submissionId, status: "queued", idempotent: false };
    });
  } catch (error) {
    if (dockerStagingDir) {
      try { fs.rmSync(dockerStagingDir, { recursive: true, force: true }); } catch {}
    }
    if (!stored.existing) {
      // Only remove the newly written private archive because its database metadata rolled back.
      try { fs.rmSync(stored.path, { force: true }); } catch {}
    }
    throw error;
  }
}
