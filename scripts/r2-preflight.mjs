#!/usr/bin/env node
/**
 * Production preflight checker for RAGtron Round 2.
 * Exits with code 0 only when all mandatory requirements pass.
 *
 * Usage:
 *   node scripts/r2-preflight.mjs
 *   node scripts/r2-preflight.mjs --smoke
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  configuredSandboxImage,
  maxConcurrentGradingJobs,
  validateR2ProductionConfig
} from "../events/ragtron/r2/grader.js";
import { artifactDirectory } from "../events/ragtron/r2/artifacts.js";
import { getStagingRoot } from "../events/ragtron/r2/intake.js";
import { databasePath } from "../db/sqlite.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runSmoke = process.argv.includes("--smoke");
const minFreeBytes = 500 * 1024 * 1024;
const results = [];

function check(name, fn) {
  try {
    const detail = fn();
    results.push({ name, ok: true, detail });
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (error) {
    results.push({ name, ok: false, detail: error.message });
    console.error(`FAIL  ${name} — ${error.message}`);
  }
}

function resolvePython() {
  const explicit = process.env.RAGTRON_PYTHON;
  if (explicit) return explicit;
  return process.platform === "win32" ? "python" : "python3";
}

function ensureWritableDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
  const probe = path.join(dirPath, `.preflight-${process.pid}-${Date.now()}`);
  fs.writeFileSync(probe, "ok");
  fs.unlinkSync(probe);
}

check("Node.js >= 22.5", () => {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 5)) {
    throw new Error(`Found Node ${process.versions.node}; require >= 22.5`);
  }
  return `v${process.versions.node}`;
});

check("Python >= 3.10", () => {
  const py = resolvePython();
  const out = execFileSync(py, ["-c", "import sys; print(f'{sys.version_info[0]}.{sys.version_info[1]}.{sys.version_info[2]}')"], {
    encoding: "utf8", timeout: 5_000, windowsHide: true
  }).trim();
  const [major, minor] = out.split(".").map(Number);
  if (major < 3 || (major === 3 && minor < 10)) {
    throw new Error(`Found Python ${out} (${py}); require >= 3.10`);
  }
  return `${out} (${py})`;
});

check("Docker daemon", () => {
  const version = execFileSync("docker", ["version", "--format", "{{.Server.Version}}"], {
    encoding: "utf8", timeout: 5_000, windowsHide: true
  }).trim();
  return `server ${version}`;
});

check("Sandbox image present locally", () => {
  const image = configuredSandboxImage();
  const id = execFileSync("docker", ["image", "inspect", "--format", "{{.Id}}", image], {
    encoding: "utf8", timeout: 5_000, windowsHide: true
  }).trim();
  return `${image} (${id})`;
});

check("Production R2 configuration", () => {
  const cfg = validateR2ProductionConfig({ checkDocker: true });
  if (!cfg.ok) throw new Error(cfg.errors.join("; "));
  const warns = cfg.warnings.length ? ` [warn: ${cfg.warnings.join("; ")}]` : "";
  return `mode=${cfg.mode} sandboxMode=${cfg.sandboxMode} maxConcurrent=${cfg.maxConcurrent}${warns}`;
});

check("Hidden-test directory configured", () => {
  const dir = process.env.RAGTRON_R2_HIDDEN_TESTS_DIR || "";
  if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new Error("RAGTRON_R2_HIDDEN_TESTS_DIR is missing or not a directory");
  }
  return path.resolve(dir);
});

check("Variant signing secret configured", () => {
  const secret = process.env.RAGTRON_R2_VARIANT_SECRET || "";
  if (Buffer.byteLength(secret) < 16) {
    throw new Error("RAGTRON_R2_VARIANT_SECRET must be at least 16 bytes");
  }
  return `${Buffer.byteLength(secret)} bytes (value redacted)`;
});

check("SQLite DB directory writable", () => {
  const dir = path.dirname(path.resolve(databasePath));
  ensureWritableDir(dir);
  return dir;
});

check("Artifact & staging directories writable", () => {
  const art = artifactDirectory();
  const stg = getStagingRoot();
  ensureWritableDir(art);
  ensureWritableDir(stg);
  return `artifacts=${art}, staging=${stg}`;
});

check("Minimum free disk space (>= 500 MiB)", () => {
  const stats = fs.statfsSync(repoRoot);
  const freeBytes = Number(stats.bavail) * Number(stats.bsize);
  if (freeBytes < minFreeBytes) {
    throw new Error(`Only ${(freeBytes / (1024 * 1024)).toFixed(1)} MiB free`);
  }
  return `${(freeBytes / (1024 * 1024)).toFixed(1)} MiB free`;
});

if (runSmoke) {
  check("Separated smoke grade & cleanup", () => {
    const ps1 = path.join(repoRoot, "scripts", "test-r2-grader.ps1");
    execFileSync("powershell", ["-ExecutionPolicy", "Bypass", "-File", ps1], {
      cwd: repoRoot, stdio: "inherit", timeout: 180_000, windowsHide: true
    });
    const leftover = execFileSync("docker", ["ps", "-a", "--filter", "name=ragtron-r2-sbx-", "--format", "{{.Names}}"], {
      encoding: "utf8", timeout: 5_000, windowsHide: true
    }).trim();
    if (leftover) throw new Error(`Leftover sandbox containers: ${leftover}`);
    return `ok (maxConcurrent=${maxConcurrentGradingJobs()})`;
  });
}

const failed = results.filter(item => !item.ok);
console.log(`\nPreflight summary: ${results.length - failed.length}/${results.length} passed.`);
if (failed.length > 0) process.exit(1);
