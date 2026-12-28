#!/usr/bin/env node
/**
 * Staged HTTP/SQLite concurrency load test (10, 25, 50, 100 participants).
 * Measures ordinary API traffic separately from CPU/memory-intensive Docker grading.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const stages = [10, 25, 50, 100];

async function freePort() {
  const srv = createServer();
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  await new Promise(r => srv.close(r));
  return port;
}

function pct(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(2));
}

async function waitForHealth(base) {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return;
    } catch {}
    await delay(100);
  }
  throw new Error("Load-test server did not start");
}

const temp = mkdtempSync(join(tmpdir(), "ragtron-load-"));
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["dev-server.js"], {
  cwd: root,
  env: { ...process.env, PORT: String(port), COMPETITION_DB_PATH: join(temp, "load.sqlite") },
  stdio: "ignore",
  windowsHide: true,
});

try {
  await waitForHealth(base);
  const created = await (await fetch(`${base}/api/room`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "create", eventId: "ragtron" }),
  })).json();
  const pin = created.room.pin;

  const summary = [];
  for (const concurrency of stages) {
    const latencies = [];
    let errors = 0;
    const t0 = performance.now();

    // Realistic burst: join + fetch workspace HTML + get room + poll health
    await Promise.all(Array.from({ length: concurrency }, async (_, i) => {
      const team = `L${concurrency}T${i}`;
      const start = performance.now();
      try {
        const joinRes = await fetch(`${base}/api/room`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "join", pin, player: team }),
        });
        if (!joinRes.ok) { errors++; return; }
        const wsRes = await fetch(`${base}/ragtron-workspace.html`);
        if (!wsRes.ok) { errors++; return; }
        await wsRes.text();
        const getRes = await fetch(`${base}/api/room`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "get", pin }),
        });
        if (!getRes.ok) { errors++; return; }
        await getRes.json();
        latencies.push(performance.now() - start);
      } catch {
        errors++;
      }
    }));

    const wallMs = performance.now() - t0;
    latencies.sort((a, b) => a - b);
    summary.push({
      participants: concurrency,
      requests: concurrency * 3,
      errors,
      wallMs: Number(wallMs.toFixed(1)),
      throughputReqPerSec: Number(((concurrency * 3) / (wallMs / 1000)).toFixed(1)),
      p50FlowMs: pct(latencies, 50),
      p95FlowMs: pct(latencies, 95),
      p99FlowMs: pct(latencies, 99),
    });
  }
  console.log(JSON.stringify({
    note: "Measures ordinary HTTP/SQLite join+workspace+room-read traffic (excludes Docker grading).",
    nodeVersion: process.version,
    platform: process.platform,
    stages: summary,
  }, null, 2));
} finally {
  server.kill();
  await delay(300);
  try { rmSync(temp, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
