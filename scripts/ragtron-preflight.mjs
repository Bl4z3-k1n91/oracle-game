#!/usr/bin/env node
/**
 * Unified 4-round RAGtron preflight validator.
 * Fails closed in --mode=competition when any mandatory requirement is missing.
 *
 * Usage:
 *   node scripts/ragtron-preflight.mjs --mode=practice
 *   node scripts/ragtron-preflight.mjs --mode=competition
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const modeArg = process.argv.find(arg => arg.startsWith("--mode="));
const mode = (modeArg ? modeArg.slice(7) : (process.env.RAGTRON_MODE || "practice")).toLowerCase();
const python = process.env.RAGTRON_PYTHON || (process.platform === "win32" ? "python" : "python3");

const checks = [];
function runCheck(name, fn) {
  try {
    const detail = fn();
    checks.push({ name, ok: true, detail });
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (error) {
    checks.push({ name, ok: false, detail: error.message });
    console.error(`FAIL  ${name} — ${error.message}`);
  }
}

runCheck("Node.js >= 22.5", () => {
  const [maj, min] = process.versions.node.split(".").map(Number);
  if (maj < 22 || (maj === 22 && min < 5)) throw new Error(`Found v${process.versions.node}`);
  return `v${process.versions.node}`;
});

runCheck("Python >= 3.10", () => {
  const out = execFileSync(python, ["-c", "import sys; print(f'{sys.version_info[0]}.{sys.version_info[1]}.{sys.version_info[2]}')"], { encoding: "utf8", timeout: 5000 }).trim();
  const [maj, min] = out.split(".").map(Number);
  if (maj < 3 || (maj === 3 && min < 10)) throw new Error(`Found ${out} (${python})`);
  return `${out} (${python})`;
});

runCheck("Docker Engine reachable", () => {
  return `server ${execFileSync("docker", ["version", "--format", "{{.Server.Version}}"], { encoding: "utf8", timeout: 5000 }).trim()}`;
});

for (const [label, envVar, fallback] of [
  ["R2 sandbox image", "RAGTRON_R2_SANDBOX_IMAGE", "ragtron-r2-sandbox:smoke"],
  ["R3 grader image", "RAGTRON_R3_IMAGE", "ragtron-r3-grader:fixture"],
  ["R4 grader image", "RAGTRON_R4_IMAGE", "ragtron-r4-grader:local"],
]) {
  runCheck(`${label} present locally`, () => {
    const image = process.env[envVar] || fallback;
    if (mode === "competition" && !process.env[envVar]) {
      throw new Error(`${envVar} must be explicitly set in competition mode`);
    }
    const id = execFileSync("docker", ["image", "inspect", "--format", "{{.Id}}", image], { encoding: "utf8", timeout: 5000 }).trim();
    return `${image} (${id.slice(0, 19)})`;
  });
}

runCheck("Dataset governance check", () => {
  execFileSync(process.execPath, [path.join(root, "scripts", "validate-datasets.mjs"), `--mode=${mode}`], { stdio: "pipe", encoding: "utf8" });
  return `mode=${mode}`;
});

if (mode === "competition") {
  runCheck("Strong organizer secrets configured", () => {
    for (const key of ["RAGTRON_R2_VARIANT_SECRET", "COMPETITION_SIGNING_SECRET", "COMPETITION_EVALUATION_SECRET"]) {
      if (Buffer.byteLength(process.env[key] || "") < 16) {
        throw new Error(`${key} must be at least 16 bytes in competition mode`);
      }
    }
    return "all configured (redacted)";
  });

  runCheck("R4 Red scoring policy acknowledged", () => {
    if (process.env.RAGTRON_ALLOW_UNRESOLVED_R4_RED_SCORING !== "true") {
      throw new Error("R4 Red 8-point rubric is unresolved (awaiting_official_rubric). Set RAGTRON_ALLOW_UNRESOLVED_R4_RED_SCORING=true only with explicit organizer approval.");
    }
    return "organizer waiver enabled";
  });
}

runCheck("Free disk >= 500 MiB", () => {
  const s = fs.statfsSync(root);
  const freeMb = (Number(s.bavail) * Number(s.bsize)) / (1024 * 1024);
  if (freeMb < 500) throw new Error(`Only ${freeMb.toFixed(1)} MiB free`);
  return `${freeMb.toFixed(1)} MiB free`;
});

const failed = checks.filter(c => !c.ok);
console.log(`\nUnified preflight (${mode}): ${checks.length - failed.length}/${checks.length} passed.`);
if (failed.length) process.exit(1);
