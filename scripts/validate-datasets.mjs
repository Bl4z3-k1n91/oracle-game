#!/usr/bin/env node
/**
 * Validate RAGtron Round 1 / Round 3 / Round 4 dataset directories and enforce
 * strict separation between synthetic fixtures and official competition datasets.
 *
 * Usage:
 *   node scripts/validate-datasets.mjs --mode=practice
 *   node scripts/validate-datasets.mjs --mode=competition
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const modeArg = process.argv.find(arg => arg.startsWith("--mode="));
const mode = (modeArg ? modeArg.slice(7) : (process.env.RAGTRON_DATASET_MODE || "practice")).toLowerCase();

if (!["development", "practice", "competition"].includes(mode)) {
  console.error(`Invalid --mode=${mode}. Expected development, practice, or competition.`);
  process.exit(1);
}

function sha256(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function zipContains(zipBuffer, needle) {
  return zipBuffer.includes(Buffer.from(needle, "utf8"));
}

const specs = [
  {
    round: "r1",
    dir: path.resolve(process.env.RAGTRON_DATA_DIR || path.join(root, "data/private/ragtron/r1")),
    required: ["manifest.json", "starter.zip", "hidden.jsonl"],
  },
  {
    round: "r3",
    dir: path.resolve(process.env.RAGTRON_R3_DATA_DIR || path.join(root, "data/private/ragtron/r3")),
    required: ["manifest.json", "starter.zip", "hidden.jsonl"],
  },
  {
    round: "r4",
    dir: path.resolve(process.env.RAGTRON_R4_DATA_DIR || path.join(root, "data/private/ragtron/r4")),
    required: ["manifest.json", "starter.zip", "hidden.jsonl", "evidence-archive.json"],
  },
];

const report = [];
const errors = [];

for (const spec of specs) {
  const entry = { round: spec.round, dir: spec.dir, exists: fs.existsSync(spec.dir), files: {}, isSyntheticFixture: false, ok: true };
  if (!entry.exists) {
    entry.ok = false;
    errors.push(`${spec.round}: dataset directory missing (${spec.dir})`);
    report.push(entry);
    continue;
  }
  for (const file of spec.required) {
    const filePath = path.join(spec.dir, file);
    if (!fs.existsSync(filePath)) {
      entry.ok = false;
      errors.push(`${spec.round}: missing required file ${file}`);
      continue;
    }
    const stat = fs.statSync(filePath);
    entry.files[file] = { bytes: stat.size, sha256: sha256(filePath) };
  }
  const manifestPath = path.join(spec.dir, "manifest.json");
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    entry.manifest = manifest;
    const ver = String(manifest.version || "").toLowerCase();
    if (ver.includes("fixture") || ver.includes("synthetic") || ver.includes("demo") || spec.round === "r4") {
      if (ver.includes("fixture") || ver.includes("synthetic") || ver.includes("demo") || manifest.approvedForCompetition !== true) {
        entry.isSyntheticFixture = true;
      }
    }
    if (mode === "competition" && entry.isSyntheticFixture) {
      entry.ok = false;
      errors.push(`${spec.round}: synthetic/unapproved fixture dataset cannot be used in competition mode (version=${manifest.version || "unknown"})`);
    }
  }
  const starterPath = path.join(spec.dir, "starter.zip");
  if (fs.existsSync(starterPath)) {
    const zipBytes = fs.readFileSync(starterPath);
    if (zipContains(zipBytes, "hidden.jsonl")) {
      entry.ok = false;
      errors.push(`${spec.round}: SECURITY VIOLATION — starter.zip references hidden.jsonl`);
    }
  }
  report.push(entry);
}

console.log(JSON.stringify({ mode, rounds: report, errors }, null, 2));
if (errors.length) process.exit(1);
