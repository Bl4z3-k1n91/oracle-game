import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const directory = mkdtempSync(join(tmpdir(), "ragtron-r2-schema-"));
const databasePath = join(directory, "legacy.sqlite");
const root = new URL("..", import.meta.url).pathname.slice(1).replaceAll("/", "\\");

after(() => rmSync(directory, { recursive: true, force: true }));

test("Round 2 lease columns migrate an existing artifact table", () => {
  const setup = [
    'import { DatabaseSync } from "node:sqlite";',
    'const db = new DatabaseSync(process.argv[1]);',
    `db.exec("CREATE TABLE ragtron_r2_artifacts (id TEXT PRIMARY KEY, room_pin TEXT NOT NULL, player_name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('check', 'final')), archive_path TEXT NOT NULL, archive_sha256 TEXT NOT NULL, archive_bytes INTEGER NOT NULL, manifest_sha256 TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('queued', 'grading', 'graded', 'failed')), result TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)");`,
    'db.close();',
  ].join("\n");
  execFileSync(process.execPath, ["--input-type=module", "--eval", setup, databasePath], { cwd: root });

  const verify = [
    'import { database } from "./core/persistence/sqlite.js";',
    'console.log(JSON.stringify(database.prepare("PRAGMA table_info(ragtron_r2_artifacts)").all().map(column => column.name)));',
    'database.close();',
  ].join("\n");
  const columns = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "--eval", verify], {
    cwd: root,
    env: { ...process.env, COMPETITION_DB_PATH: databasePath },
    encoding: "utf8",
  }));
  assert.deepEqual(columns.filter(column => ["lease_token", "lease_expires_at", "attempt_count", "failure_classification"].includes(column)), ["lease_token", "lease_expires_at", "attempt_count", "failure_classification"]);

  const schema = execFileSync(process.execPath, ["--input-type=module", "--eval", 'import { database } from "./core/persistence/sqlite.js"; console.log(database.prepare("SELECT sql FROM sqlite_master WHERE type=\\\'table\\\' AND name=\\\'ragtron_r2_artifacts\\\'").get().sql); database.close();'], {
    cwd: root,
    env: { ...process.env, COMPETITION_DB_PATH: databasePath },
    encoding: "utf8",
  });
  assert.match(schema, /'blocked'/);
});
