#!/usr/bin/env node
/**
 * WAL-safe online SQLite backup, integrity check, and restore utility.
 * Uses SQLite's `VACUUM INTO` so live WAL databases produce a consistent snapshot.
 *
 * Usage:
 *   node scripts/backup-db.mjs backup <target-file.sqlite>
 *   node scripts/backup-db.mjs verify <backup-file.sqlite>
 *   node scripts/backup-db.mjs restore <backup-file.sqlite> <dest-file.sqlite>
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const [, , cmd, arg1, arg2] = process.argv;
const defaultDb = path.resolve(process.env.COMPETITION_DB_PATH || "data/competition.sqlite");

function sha256(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function verifyDb(filePath) {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) throw new Error(`Backup file not found: ${resolved}`);
  const db = new DatabaseSync(resolved, { readOnly: true });
  try {
    const integrity = db.prepare("PRAGMA integrity_check").get();
    const status = Object.values(integrity)[0];
    if (status !== "ok") throw new Error(`PRAGMA integrity_check failed: ${status}`);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name);
    return { path: resolved, integrity: status, tables, bytes: fs.statSync(resolved).size, sha256: sha256(resolved) };
  } finally {
    db.close();
  }
}

try {
  if (cmd === "backup") {
    if (!arg1) throw new Error("Provide backup output path.");
    const outPath = path.resolve(arg1);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    if (fs.existsSync(outPath)) throw new Error(`Refusing to overwrite existing backup: ${outPath}`);
    const db = new DatabaseSync(defaultDb);
    try {
      db.exec(`VACUUM INTO '${outPath.replace(/'/g, "''")}'`);
    } finally {
      db.close();
    }
    const info = verifyDb(outPath);
    console.log(JSON.stringify({ action: "backup", source: defaultDb, ...info }, null, 2));
  } else if (cmd === "verify") {
    if (!arg1) throw new Error("Provide backup file path.");
    console.log(JSON.stringify({ action: "verify", ...verifyDb(arg1) }, null, 2));
  } else if (cmd === "restore") {
    if (!arg1 || !arg2) throw new Error("Provide <backup-file> <destination-file>.");
    const src = path.resolve(arg1);
    const dst = path.resolve(arg2);
    const info = verifyDb(src);
    if (fs.existsSync(dst)) throw new Error(`Refusing to overwrite existing destination: ${dst}. Move it aside first.`);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    console.log(JSON.stringify({ action: "restore", destination: dst, ...info }, null, 2));
  } else {
    throw new Error("Usage: backup-db.mjs <backup|verify|restore> ...");
  }
} catch (error) {
  console.error(`backup-db: ${error.message}`);
  process.exit(1);
}
